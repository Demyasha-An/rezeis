import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma/prisma.service';
import { applyEvent, visit } from './core/engine';
import { createInitialState, migrateState } from './core/state';
import { GiftAccessService } from './gift-access.service';
import {
  verifiedTelegramUsername,
  type VerifiedTelegramUsernameSource,
} from '../users/utils/verified-telegram-username.util';
import {
  closesAt,
  content,
  creditReferral,
  drawAt,
  firstLive,
  lockInviter,
  lockPlayer,
  moscowDate,
  participant,
  pendingInviter,
  registerLive,
  scoreData,
  stored,
  type Inviter,
} from './gift-game';
import { dayTotals, pendingClaims } from './gift-ledger';

const key = 'gift-2027';
const startDate = '2027-01-02';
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
    action: z.enum(['status', 'leaderboard', 'prizes', 'subscription']),
  }),
  z.strictObject({
    accountId,
    action: z.literal('bootstrap'),
    ref: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .optional(),
  }),
  z.strictObject({
    accountId,
    action: z.literal('event'),
    live: z.literal(true).optional(),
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
const nicknameFields = {
  telegramId: true,
  telegramUsername: true,
  telegramUsernameTgId: true,
} as const;
function alias(id: number, user?: VerifiedTelegramUsernameSource) {
  const nick = user && verifiedTelegramUsername(user)?.trim().replace(/^@/, '');
  return nick && /^[A-Za-z0-9_]{1,32}$/.test(nick) ? `@${nick}` : `Игрок №${id}`;
}
type Tx = Prisma.TransactionClient;
type Gate = { enabled: boolean; liveAt: Date | null; drawnAt: Date | null };
type Eligible = Extract<Awaited<ReturnType<GiftAccessService['check']>>, { ok: true }>;
const available = (gate: Gate) =>
  !gate.liveAt ||
  (gate.liveAt.getTime() >= firstLive &&
    gate.liveAt.getTime() < closesAt &&
    gate.liveAt.getTime() <= Date.now());
// A pause stops play, not collection of final results by registered live players.
const readable = (gate: Gate) => gate.enabled || (!!gate.liveAt && Date.now() >= closesAt);

@Injectable()
export class GiftEventService {
  constructor(
    private readonly db: PrismaService,
    @Optional() private readonly access?: GiftAccessService,
  ) {}

  async configure(input: unknown) {
    const change = z.strictObject({ enabled: z.boolean() }).safeParse(input);
    if (!change.success) throw new BadRequestException('invalid_settings');
    if (Date.now() >= closesAt) throw new BadRequestException('draw_closed');
    await this.db.giftEvent.upsert({
      where: { key },
      create: { key, ...change.data },
      update: change.data,
    });
    return this.summary();
  }

  private async check(userId: string, fresh = false) {
    const unavailable = { ok: false, reason: 'unavailable' } as const;
    try {
      return (await this.access?.check(userId, fresh)) ?? unavailable;
    } catch {
      return unavailable;
    }
  }

  private participant(db: Tx, id: string) {
    return db.user.findFirst({
      where: { id, ...participant },
      select: { id: true, ...nicknameFields },
    });
  }

  async summary(after = 0) {
    const gate = await this.db.giftEvent.findUnique({ where: { key } });
    const live = !!gate?.liveAt;
    const aggregate = {
      where: { user: participant },
      _count: true,
      _sum: { attempts: true },
    } as const;
    const [stats, board, ledger] = await Promise.all([
      live
        ? this.db.giftLivePlayer.aggregate(aggregate)
        : this.db.giftTrainingPlayer.aggregate(aggregate),
      this.board(this.db, live),
      live ? pendingClaims(this.db, after) : null,
    ]);
    return {
      enabled: gate?.enabled ?? false,
      trainingOnly: !live,
      campaignActive: Date.now() < closesAt && (!gate || (available(gate) && !gate.drawnAt)),
      startDate: gate?.liveAt?.toISOString() ?? `${startDate}T00:00:00+03:00`,
      ...(ledger ? { ...ledger, drawn: !!gate?.drawnAt } : {}),
      drawAt,
      players: stats._count,
      attempts: stats._sum.attempts ?? 0,
      top: board.top,
    };
  }

  private async board(db: Tx, live: boolean, userId?: string) {
    const where = { user: participant, score: { not: null } };
    const query = {
      where,
      take: 20,
      orderBy: [{ score: 'desc' }, { scoredAt: 'asc' }, { id: 'asc' }],
      select: { id: true, userId: true, score: true, user: { select: nicknameFields } },
    } satisfies Prisma.GiftTrainingPlayerFindManyArgs;
    const rows = live
      ? await db.giftLivePlayer.findMany(query)
      : await db.giftTrainingPlayer.findMany(query);
    const count = (where: Prisma.GiftTrainingPlayerWhereInput & Prisma.GiftLivePlayerWhereInput) =>
      live ? db.giftLivePlayer.count({ where }) : db.giftTrainingPlayer.count({ where });
    const top = rows.map((r, i) => ({
      place: i + 1,
      name: alias(r.id, r.user),
      catches: r.score!,
    }));
    let me = top[rows.findIndex((r) => r.userId === userId)] ?? null;
    if (userId && !me) {
      const personal = {
        where: { userId },
        select: { id: true, score: true, scoredAt: true, user: { select: nicknameFields } },
      } as const;
      const mine = live
        ? await db.giftLivePlayer.findUnique(personal)
        : await db.giftTrainingPlayer.findUnique(personal);
      if (mine?.scoredAt && mine.score !== null) {
        const ahead = await count({
          ...where,
          OR: [
            { score: { gt: mine.score } },
            { score: mine.score, scoredAt: { lt: mine.scoredAt } },
            { score: mine.score, scoredAt: mine.scoredAt, id: { lt: mine.id } },
          ],
        });
        me = { place: ahead + 1, name: alias(mine.id, mine.user), catches: mine.score };
      }
    }
    return { top, me, total: await count(where) };
  }

  async play(input: unknown) {
    const parsed = command.safeParse(input);
    if (!parsed.success) throw new BadRequestException('invalid_game_request');
    const cmd = parsed.data;
    const userId = cmd.accountId;
    const snapshot = await this.db.giftEvent.findUnique({ where: { key } });
    const live = !!snapshot?.liveAt;
    const enabled = snapshot && readable(snapshot) && available(snapshot);
    if (cmd.action === 'status') {
      if (!enabled || !(await this.participant(this.db, userId))) return { enabled: false };
      if (Date.now() < closesAt && !snapshot.drawnAt) return { enabled: true };
      const query = { where: { userId }, select: { id: true } };
      const player = live
        ? await this.db.giftLivePlayer.findUnique(query)
        : await this.db.giftTrainingPlayer.findUnique(query);
      return { enabled: !!player };
    }
    if (!enabled) return { error: 'event_disabled' };
    if (cmd.action === 'event' && !!cmd.live !== live) return { error: 'bootstrap_required' };
    let eligible: Eligible | undefined;
    let checked: Inviter | undefined;
    if (live && Date.now() < closesAt && !snapshot.drawnAt) {
      const candidate =
        cmd.action === 'bootstrap' || (cmd.action === 'event' && cmd.event.type === 'tap')
          ? await pendingInviter(this.db, userId)
          : null;
      const access = await this.check(
        userId,
        cmd.action === 'bootstrap' ||
          (cmd.action === 'event' && cmd.event.type === 'roundStart') ||
          !!candidate?.fresh,
      );
      if (!access.ok) return { error: 'not_eligible', reason: access.reason };
      eligible = access;
      if (candidate) {
        const sender = await this.check(candidate.userId, candidate.fresh);
        if (sender.ok) checked = candidate;
      }
    }
    return this.db.$transaction(async (tx) => {
      // External checks finish before taking any locks. Activation and pause wait for accepted moves.
      const [gate] = await tx.$queryRaw<Gate[]>`
        SELECT enabled, live_at AS "liveAt", drawn_at AS "drawnAt" FROM gift_events WHERE key = ${key} FOR SHARE`;
      if (!gate || !readable(gate)) return { error: 'event_disabled' };
      if (gate.liveAt?.getTime() !== snapshot.liveAt?.getTime() || !available(gate))
        return { error: 'bootstrap_required' };
      const user = await this.participant(tx, userId);
      if (!user) throw new NotFoundException();
      const closed = Date.now() >= closesAt || !!gate.drawnAt;
      if (live && closed) {
        if (cmd.action === 'event') return { error: 'draw_closed' };
        const registered = await tx.giftLivePlayer.findUnique({
          where: { userId },
          select: { id: true },
        });
        if (!registered) return { error: 'draw_closed' };
      }
      if (live && !closed && !eligible) return { error: 'bootstrap_required' };
      const subscription =
        eligible?.expiresAt && Date.parse(eligible.expiresAt) > Date.now()
          ? { status: 'active', expiresAt: eligible.expiresAt, trial: eligible.trial }
          : { status: eligible ? 'missing' : 'disabled' };
      if (cmd.action === 'leaderboard') return this.board(tx, live, userId);
      if (cmd.action === 'prizes') {
        const drawn = live && !!gate.drawnAt;
        const mine = drawn
          ? await tx.giftPrize.findUnique({
              where: { userId },
              select: { place: true, prizeId: true, code: true },
            })
          : null;
        return { list: content.prizes, drawAt, drawn, mine };
      }
      if (cmd.action === 'subscription') return subscription;
      if (cmd.action === 'bootstrap' && !closed) {
        if (live) await registerLive(tx, userId, cmd.ref);
        else
          await tx.giftTrainingPlayer.createMany({
            data: [{ userId, state: stored(createInitialState(content)) }],
            skipDuplicates: true,
          });
      }
      const player = await lockPlayer(tx, userId, live);
      const inviter = player && checked ? await lockInviter(tx, player, checked) : null;
      const now = Date.now();
      const active = !closed && now < closesAt;
      if (!active && (!player || cmd.action === 'event')) return { error: 'draw_closed' };
      if (!player) return { error: 'bootstrap_required' };
      const date = moscowDate(now);
      const previous = migrateState(content, player.state);
      if (cmd.action !== 'event') {
        const visited = active ? visit(previous, date) : previous;
        const referral = active ? await creditReferral(tx, inviter, visited, now) : null;
        const state = referral?.state ?? visited;
        if (live && state !== previous)
          await tx.giftLivePlayer.update({
            where: { userId },
            data: {
              state: stored(state),
              ...(referral ? { referredAt: new Date(now), ...scoreData(state) } : {}),
            },
          });
        else if (state !== previous)
          await tx.giftTrainingPlayer.update({ where: { userId }, data: { state: stored(state) } });
        const start = gate.liveAt ? moscowDate(gate.liveAt.getTime()) : startDate;
        return {
          player: { id: String(player.id), name: alias(player.id, user) },
          state,
          content,
          ...(live ? { subscription, ...(await dayTotals(tx, userId)) } : {}),
          config: {
            today: date,
            day: live ? 1 + (Date.parse(date) - Date.parse(start)) / 86_400_000 : 0,
            startDate: start,
            drawAt,
            trainingOnly: !live,
            campaignActive: active,
            openAccess: !live,
            cabinetUrl: live ? 'https://reiwa.d3mshop.site/' : '',
            channelUrl: live ? 'https://t.me/d3mvpn' : '',
            inviteUrl: live ? `https://reiwa.d3mshop.site/gift-event?ref=${player.refCode}` : '',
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
      const { result } = applied;
      const referral = await creditReferral(tx, inviter, applied.state, now);
      const state = referral?.state ?? applied.state;
      const data = {
        state: stored(state),
        ...(event.type === 'roundStart' ? { attempts: { increment: 1 } } : {}),
        ...(result.game?.finished || referral ? scoreData(state) : {}),
      };
      if (!live) {
        await tx.giftTrainingPlayer.update({ where: { userId }, data });
        return { state, result: { ...result, daysGained: 0 } };
      }
      await tx.giftLivePlayer.update({
        where: { userId },
        data: { ...data, ...(referral ? { referredAt: new Date(now) } : {}) },
      });
      if (result.tapperDone && eligible) {
        await tx.giftDayClaim.create({
          // An unbound claim waits for a paid plan and explicit admin confirmation.
          data: {
            userId,
            date,
            days: result.daysGained,
            subscriptionId:
              !eligible.trial && eligible.expiresAt && Date.parse(eligible.expiresAt) > now
                ? (eligible.subscriptionId ?? '')
                : '',
          },
        });
      }
      return {
        state,
        result: {
          ...result,
          ratingGained: result.ratingGained + (referral?.result.ratingGained ?? 0),
        },
      };
    });
  }
}
