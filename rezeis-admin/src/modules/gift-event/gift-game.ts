import type { Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { applyEvent } from './core/engine';
import { createInitialState, migrateState } from './core/state';
import type { Content, GameState } from './core/types';
import rules from './content.json';

type Tx = Prisma.TransactionClient;
export const content = rules as Content;
export const stored = (state: GameState) => state as unknown as Prisma.InputJsonValue;
export const participant = { isBlocked: false, anonymizedAt: null };
export const moscowDate = (now: number) => new Date(now + 3 * 3600000).toISOString().slice(0, 10);
export const firstLive = Date.parse('2027-01-01T00:00:00+03:00');
export const drawAt = '2027-01-12T20:00:00+03:00';
export const closesAt = Date.parse(drawAt);

export async function registerLive(tx: Tx, userId: string, ref?: string) {
  const inviter = ref
    ? await tx.giftLivePlayer.findFirst({
        where: { refCode: ref, userId: { not: userId }, user: participant },
        select: { id: true },
      })
    : null;
  // Only the first successful registration can bind an invite, never a later link.
  await tx.giftLivePlayer.createMany({
    data: [
      {
        userId,
        state: stored(createInitialState(content)),
        refCode: randomBytes(18).toString('base64url'),
        inviterId: inviter?.id ?? null,
      },
    ],
    skipDuplicates: true,
  });
}

export type LockedPlayer = {
  id: number;
  state: unknown;
  refCode?: string;
  inviterId?: number | null;
  referredAt?: Date | null;
};

export async function lockPlayer(tx: Tx, userId: string, live: boolean) {
  const [player] = live
    ? await tx.$queryRaw<LockedPlayer[]>`
        SELECT id, state, ref_code AS "refCode", inviter_id AS "inviterId", referred_at AS "referredAt"
        FROM gift_live_players WHERE user_id = ${userId} FOR UPDATE`
    : await tx.$queryRaw<LockedPlayer[]>`
        SELECT id, state FROM gift_training_players WHERE user_id = ${userId} FOR UPDATE`;
  return player;
}

export async function pendingInviter(db: Tx, userId: string) {
  const row = await db.giftLivePlayer.findUnique({
    where: { userId },
    select: {
      state: true,
      referredAt: true,
      inviter: { select: { id: true, userId: true } },
    },
  });
  if (!row?.inviter || row.referredAt || row.inviter.userId === userId) return null;
  const { realTaps } = migrateState(content, row.state).tapper;
  const threshold = content.referral.minTaps - 1;
  if (realTaps < threshold) return null;
  // Retry declined invites using the access cache, not two Telegram calls per tap.
  return { ...row.inviter, fresh: realTaps === threshold };
}

export type Inviter = { id: number; userId: string };

// The invitee is already locked. Edges only point to previously registered players.
export async function lockInviter(tx: Tx, player: LockedPlayer, checked?: Inviter) {
  if (!checked || checked.id !== player.inviterId || player.referredAt) return null;
  const [inviter] = await tx.$queryRaw<LockedPlayer[]>`
    SELECT id, state FROM gift_live_players
    WHERE id = ${checked.id} AND user_id = ${checked.userId} FOR UPDATE`;
  if (!inviter || inviter.id === player.id) return null;
  const valid = await tx.user.findFirst({
    where: { id: checked.userId, ...participant },
    select: { id: true },
  });
  return valid ? inviter : null;
}

export function scoreData(state: GameState) {
  const total = state.game.total;
  return total ? { score: total.catches, scoredAt: new Date(total.at) } : {};
}

export async function creditReferral(
  tx: Tx,
  inviter: LockedPlayer | null,
  state: GameState,
  now: number,
) {
  if (!inviter || state.tapper.realTaps < content.referral.minTaps) return null;
  const sender = applyEvent(content, migrateState(content, inviter.state), {
    type: 'referral',
    now,
  });
  const friend = applyEvent(content, state, { type: 'invited', now });
  if (!sender.ok || !friend.ok) return null;
  await tx.giftLivePlayer.update({
    where: { id: inviter.id },
    data: { state: stored(sender.state), ...scoreData(sender.state) },
  });
  return friend;
}
