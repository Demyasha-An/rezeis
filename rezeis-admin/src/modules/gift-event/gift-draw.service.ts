import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { PrismaService } from '../../common/prisma/prisma.service';
import { readPlanSecondPart } from '../plans/utils/plan-second-part.util';
import {
  buildActionPayload,
  resolvePromocodeActions,
} from '../promocodes/utils/promocode-action-input.util';
import { isUnmintableSnapshotTrafficLimit } from '../promocodes/utils/promocode-mappers.util';
import rules from './content.json';
import type { Benefit, Content } from './core/types';
import { GiftAccessService } from './gift-access.service';

const key = 'gift-2027';
const closesAt = Date.parse('2027-01-12T20:00:00+03:00');
const prizes = (rules as Content).prizes;
type Tx = Prisma.TransactionClient;
type Gate = { liveAt: Date | null; drawnAt: Date | null };

function ranking(db: Tx, take?: number) {
  return db.giftLivePlayer.findMany({
    where: {
      score: { gte: 0 },
      scoredAt: { not: null },
      user: { isBlocked: false, anonymizedAt: null, telegramId: { gt: 0n } },
    },
    orderBy: [{ score: 'desc' }, { scoredAt: 'asc' }, { id: 'asc' }],
    select: { id: true, userId: true, user: { select: { telegramId: true } } },
    take,
  });
}

async function rewardFor(tx: Tx, place: number, benefit: Benefit) {
  if (benefit.type === 'days') return { rewardType: 'DURATION', reward: benefit.value } as const;
  if (benefit.type === 'discount') {
    return { rewardType: 'PURCHASE_DISCOUNT', reward: benefit.percent } as const;
  }
  const plans = await tx.plan.findMany({
    where: {
      name: {
        in: place === 1 ? ['Супер подписка'] : ['Расширеная подписка', 'Расширенная подписка'],
      },
      isActive: true,
      isArchived: false,
      deletedAt: null,
      availability: { not: 'TRIAL' },
    },
    select: {
      id: true,
      name: true,
      type: true,
      tag: true,
      icon: true,
      description: true,
      trafficLimit: true,
      deviceLimit: true,
      trafficLimitStrategy: true,
      internalSquads: true,
      externalSquad: true,
      secondPart: true,
    },
  });
  const [plan] = plans;
  if (plans.length !== 1 || isUnmintableSnapshotTrafficLimit(plan.trafficLimit)) {
    throw new ConflictException('prize_plan_unavailable');
  }
  const part = readPlanSecondPart(plan.secondPart);
  if (plan.secondPart !== null && !part) throw new ConflictException('invalid_prize_plan');
  return {
    rewardType: 'SUBSCRIPTION',
    reward: null,
    plan: {
      ...plan,
      secondPart: part && { ...part, internalSquads: [...part.internalSquads] },
      duration: benefit.months * 30,
    },
  } as const;
}

@Injectable()
export class GiftDrawService {
  constructor(
    private readonly db: PrismaService,
    private readonly access: GiftAccessService,
  ) {}

  async draw(adminId: string): Promise<void> {
    if (Date.now() < closesAt) throw new BadRequestException('draw_too_early');
    const event = await this.db.giftEvent.findUnique({ where: { key } });
    if (!event?.liveAt) throw new BadRequestException('event_not_live');
    if (event.drawnAt) return;

    const rows = await ranking(this.db);
    const winners: { userId: string; telegramId: bigint; expiresAt: number }[] = [];
    let checked = 0;
    for (const { userId, user } of rows) {
      const verdict = await this.access.check(userId, true);
      checked++;
      if (!verdict.ok) {
        if (verdict.reason === 'unavailable') throw new ServiceUnavailableException('unavailable');
        continue;
      }
      if (!user.telegramId) throw new ConflictException('ranking_changed');
      winners.push({
        userId,
        telegramId: user.telegramId,
        expiresAt: Date.parse(verdict.expiresAt),
      });
      if (winners.length === 20) break;
    }

    await this.db.$transaction(async (tx) => {
      const [gate] = await tx.$queryRaw<Gate[]>`
        SELECT live_at AS "liveAt", drawn_at AS "drawnAt" FROM gift_events WHERE key = ${key} FOR UPDATE`;
      if (gate?.drawnAt) return;
      if (gate?.liveAt?.getTime() !== event.liveAt?.getTime())
        throw new ConflictException('event_changed');

      // Include the first unchecked row if we ran out of candidates before place 20.
      const current = await ranking(tx, checked + Number(winners.length < 20));
      if (!isDeepStrictEqual(current, rows.slice(0, checked)))
        throw new ConflictException('ranking_changed');
      const drawnAt = new Date();
      if (winners.some(({ expiresAt }) => !(expiresAt > drawnAt.getTime()))) {
        throw new ConflictException('subscription_changed');
      }
      for (const [index, { userId, telegramId }] of winners.entries()) {
        const place = index + 1;
        const prize = prizes.find(({ places: [from, to] }) => place >= from && place <= to);
        if (!prize) throw new ConflictException('prize_missing');
        const reward = await rewardFor(tx, place, prize.benefit);
        const [action] = resolvePromocodeActions(reward);
        const code = `GIFT27-${randomBytes(12).toString('hex').toUpperCase()}`;
        await tx.promocode.create({
          data: {
            code,
            availability: 'ALLOWED',
            allowedTelegramIds: [telegramId],
            maxActivations: 1,
            ...reward,
            actions: {
              create: {
                type: action.type,
                value: action.value,
                payload: buildActionPayload(action),
              },
            },
          },
        });
        await tx.giftPrize.create({ data: { userId, place, prizeId: prize.id, code } });
      }
      await tx.giftEvent.update({ where: { key }, data: { drawnAt } });
      await tx.adminAuditLog.create({
        data: {
          action: 'gift_event.draw',
          adminUserId: adminId,
          metadata: { key, checked, winners: winners.length },
        },
      });
    });
  }
}
