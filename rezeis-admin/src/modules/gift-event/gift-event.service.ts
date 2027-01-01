import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma/prisma.service';
import { applyEvent, visit } from './core/engine';
import { createInitialState, migrateState } from './core/state';
import type { Content, GameState } from './core/types';
import rules from './content.json';

const content = rules as Content;
const key = 'gift-2027';
const startDate = '2027-01-02';
const drawAt = '2027-01-12T20:00:00+03:00';
const closesAt = Date.parse(drawAt);
const seed = z.int().min(1).max(0xffffffff);
const coordinate = z.number().min(0).max(1);
const accountId = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[^\s\p{Cc}]+$/u);
const command = z.union([
  z.strictObject({
    accountId,
    action: z.enum(['status', 'bootstrap', 'leaderboard', 'prizes', 'subscription']),
  }),
  z.strictObject({
    accountId,
    action: z.literal('event'),
    event: z.discriminatedUnion('type', [
      z.strictObject({ type: z.literal('tap') }),
      z.strictObject({ type: z.literal('roundStart') }),
      z.strictObject({ type: z.literal('roundFinish'), seed }),
      z.strictObject({
        type: z.literal('throw'),
        seed,
        time: z.number().min(0).max(content.game.duration),
        x: coordinate,
        y: coordinate,
      }),
    ]),
  }),
]);
const participant = { isBlocked: false, anonymizedAt: null };
const alias = (id: number) => `Игрок №${id}`;
const stored = (state: GameState) => state as unknown as Prisma.InputJsonValue;
type Tx = Prisma.TransactionClient;

@Injectable()
export class GiftEventService {
  constructor(private readonly db: PrismaService) {}

  async configure(input: unknown) {
    const change = z.strictObject({ enabled: z.boolean() }).safeParse(input);
    if (!change.success) throw new BadRequestException('invalid_settings');
    if (change.data.enabled && Date.now() >= closesAt) throw new BadRequestException('draw_closed');
    await this.db.giftEvent.upsert({
      where: { key },
      create: { key, ...change.data },
      update: change.data,
    });
    return this.summary();
  }

  private enabled(db: Tx) {
    return db.giftEvent.findUnique({ where: { key } }).then((row) => row?.enabled ?? false);
  }

  private participant(db: Tx, id: string) {
    return db.user.findFirst({ where: { id, ...participant }, select: { id: true } });
  }

  async summary() {
    const [enabled, stats, board] = await Promise.all([
      this.enabled(this.db),
      this.db.giftTrainingPlayer.aggregate({
        where: { user: participant },
        _count: true,
        _sum: { attempts: true },
      }),
      this.board(this.db),
    ]);
    return {
      enabled,
      trainingOnly: true,
      campaignActive: Date.now() < closesAt,
      startDate: `${startDate}T00:00:00+03:00`,
      drawAt,
      players: stats._count,
      attempts: stats._sum.attempts ?? 0,
      top: board.top,
    };
  }

  private async board(db: Tx, userId?: string) {
    const where = { user: participant, score: { not: null } };
    const rows = await db.giftTrainingPlayer.findMany({
      where,
      take: 20,
      orderBy: [{ score: 'desc' }, { scoredAt: 'asc' }, { id: 'asc' }],
      select: { id: true, userId: true, score: true },
    });
    const top = rows.map((r, i) => ({ place: i + 1, name: alias(r.id), catches: r.score! }));
    let me = top[rows.findIndex((r) => r.userId === userId)] ?? null;
    if (userId && !me) {
      const mine = await db.giftTrainingPlayer.findUnique({ where: { userId } });
      if (mine?.scoredAt && mine.score !== null) {
        const ahead = await db.giftTrainingPlayer.count({
          where: {
            ...where,
            OR: [
              { score: { gt: mine.score } },
              { score: mine.score, scoredAt: { lt: mine.scoredAt } },
              { score: mine.score, scoredAt: mine.scoredAt, id: { lt: mine.id } },
            ],
          },
        });
        me = { place: ahead + 1, name: alias(mine.id), catches: mine.score };
      }
    }
    return { top, me, total: await db.giftTrainingPlayer.count({ where }) };
  }

  async play(input: unknown) {
    const parsed = command.safeParse(input);
    if (!parsed.success) throw new BadRequestException('invalid_game_request');
    const cmd = parsed.data;
    const userId = cmd.accountId;
    if (cmd.action === 'status') {
      if (!(await this.enabled(this.db)) || !(await this.participant(this.db, userId)))
        return { enabled: false };
      if (Date.now() < closesAt) return { enabled: true };
      const player = await this.db.giftTrainingPlayer.findUnique({
        where: { userId },
        select: { id: true },
      });
      return { enabled: !!player };
    }
    return this.db.$transaction(async (tx) => {
      // Disabling the event waits for accepted moves, but players never lock one another.
      const [gate] = await tx.$queryRaw<{ enabled: boolean }[]>`
        SELECT enabled FROM gift_events WHERE key = ${key} FOR SHARE`;
      if (!gate?.enabled) return { error: 'event_disabled' };
      const user = await this.participant(tx, userId);
      if (!user) throw new NotFoundException();
      if (cmd.action === 'leaderboard') return this.board(tx, userId);
      if (cmd.action === 'prizes')
        return { list: content.prizes, drawAt, drawn: false, mine: null };
      if (cmd.action === 'subscription') return { status: 'disabled' };
      if (cmd.action === 'bootstrap' && Date.now() < closesAt) {
        await tx.giftTrainingPlayer.createMany({
          data: [{ userId, state: stored(createInitialState(content)) }],
          skipDuplicates: true,
        });
      }
      const [player] = await tx.$queryRaw<{ id: number; state: unknown }[]>`
        SELECT id, state FROM gift_training_players WHERE user_id = ${userId} FOR UPDATE`;
      const now = Date.now();
      const active = now < closesAt;
      if (!active && (!player || cmd.action === 'event')) return { error: 'draw_closed' };
      if (!player) return { error: 'bootstrap_required' };
      const date = new Date(now + 3 * 3600000).toISOString().slice(0, 10);
      const previous = migrateState(content, player.state);
      if (cmd.action !== 'event') {
        const state = active ? visit(previous, date) : previous;
        if (state !== previous)
          await tx.giftTrainingPlayer.update({ where: { userId }, data: { state: stored(state) } });
        return {
          player: { id: String(player.id), name: alias(player.id) },
          state,
          content,
          config: {
            today: date,
            day: 0,
            startDate,
            drawAt,
            trainingOnly: true,
            campaignActive: active,
            openAccess: true,
            cabinetUrl: '',
            channelUrl: '',
            inviteUrl: '',
          },
        };
      }
      // Check under the player lock so concurrent tabs cannot spend two attempts.
      const round = previous.game.round;
      if (
        cmd.event.type === 'roundStart' &&
        round?.date === date &&
        now - round.started < content.game.duration * 1000
      )
        return { error: 'round_active' };
      const event =
        cmd.event.type === 'roundStart'
          ? { ...cmd.event, now, date, seed: randomInt(1, 0x100000000) }
          : { ...cmd.event, now, date };
      const applied = applyEvent(content, previous, event);
      if (!applied.ok) return { error: applied.error };
      const { state, result } = applied;
      const total = state.game.total;
      await tx.giftTrainingPlayer.update({
        where: { userId },
        data: {
          state: stored(state),
          ...(event.type === 'roundStart' ? { attempts: { increment: 1 } } : {}),
          ...(result.game?.finished && total
            ? { score: total.catches, scoredAt: new Date(total.at) }
            : {}),
        },
      });
      return { state, result: { ...result, daysGained: 0 } };
    });
  }
}
