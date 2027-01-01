import { BadRequestException } from '@nestjs/common';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { PrismaService } from '../src/common/prisma/prisma.service';
import type { GiftAccessService } from '../src/modules/gift-event/gift-access.service';
import { GiftEventService } from '../src/modules/gift-event/gift-event.service';
import type { GameState } from '../src/modules/gift-event/core/types';

const start = Date.parse('2026-12-31T21:00:00Z');
const end = Date.parse('2027-01-12T17:00:00Z');
type Player = {
  id: number;
  userId: string;
  state: GameState;
  refCode: string;
  inviterId: number | null;
  referredAt?: Date;
  score?: number;
  scoredAt?: Date;
};
type Claim = { userId: string; date: string; days: number; subscriptionId: string; status: string };

function fixture() {
  const gate = { enabled: true, liveAt: new Date(start), drawnAt: null as Date | null };
  const players = new Map<string, Player>();
  const byId = (id: number | null) => [...players.values()].find((p) => p.id === id);
  const denied = new Set<string>();
  const claims: Claim[] = [];
  let inTransaction = false;
  const checks: string[] = [];
  const access = {
    async check(id: string) {
      assert.equal(inTransaction, false);
      checks.push(id);
      return denied.has(id)
        ? { ok: false, reason: 'channel' }
        : { ok: true, trial: false, subscriptionId: `sub-${id}`, expiresAt: '2027-02-01T00:00:00Z' };
    },
  };
  const tx = {
    giftEvent: { findUnique: async () => ({ ...gate }) },
    user: { findFirst: ({ where }: { where: { id: string } }) => ({ id: where.id }) },
    giftLivePlayer: {
      aggregate: () => ({ _count: players.size, _sum: { attempts: null } }),
      findMany: () => [...players.values()].filter((p) => p.score != null),
      count: () => [...players.values()].filter((p) => p.score != null).length,
      findUnique: ({ where }: { where: { userId: string } }) => {
        const row = players.get(where.userId);
        return row ? { ...row, inviter: byId(row.inviterId) } : null;
      },
      findFirst: ({ where }: { where: { refCode: string; userId: { not: string } } }) =>
        [...players.values()].find(
          (p) => p.refCode === where.refCode && p.userId !== where.userId.not,
        ),
      createMany: ({ data }: { data: Player[] }) => {
        const [row] = data;
        if (!players.has(row.userId)) players.set(row.userId, { ...row, id: players.size + 1 });
      },
      update: ({
        where,
        data,
      }: {
        where: { userId?: string; id?: number };
        data: Partial<Player>;
      }) => Object.assign(where.userId ? players.get(where.userId)! : byId(where.id!)!, data),
    },
    giftPrize: {
      findUnique: ({ where }: { where: { userId: string } }) =>
        where.userId === 'alice' ? { place: 1, prizeId: 'place-1', code: 'winner' } : null,
    },
    giftDayClaim: {
      create: ({ data }: { data: Claim }) => {
        assert.ok(!claims.some((c) => c.userId === data.userId && c.date === data.date));
        claims.push({ ...data, status: 'pending' });
      },
      count: ({ where }: { where: { status: string } }) =>
        claims.filter((c) => c.status === where.status).length,
      findMany: ({ where }: { where: { userId?: string } }) =>
        claims.filter((c) => (where.userId ? c.userId === where.userId : c.status === 'pending')),
    },
    $queryRaw: (sql: TemplateStringsArray, value: string | number) => {
      const query = sql.join('');
      if (query.includes('gift_events')) {
        assert.match(query, /FOR SHARE/);
        return [gate];
      }
      assert.match(query, /gift_live_players\s+.*FOR UPDATE/s);
      return [typeof value === 'string' ? players.get(value) : byId(value)];
    },
  };
  const db = {
    ...tx,
    async $transaction(fn: (client: typeof tx) => Promise<unknown>) {
      inTransaction = true;
      try {
        return await fn(tx);
      } finally {
        inTransaction = false;
      }
    },
  } as unknown as PrismaService;
  const game = new GiftEventService(db, access as unknown as GiftAccessService);
  const boot = (accountId: string, ref?: string) =>
    game.play({ accountId, action: 'bootstrap', ref });
  const move = (accountId: string, event: unknown = { type: 'tap' }) =>
    game.play({ accountId, action: 'event', event, live: true });
  return { db, access, gate, game, players, denied, checks, claims, boot, move };
}

test('live starts only on manual activation, rejects stale moves and fails closed on access errors', async (t) => {
  let now = start - 1;
  t.mock.method(Date, 'now', () => now);
  const { db, gate, game, access, checks, denied, boot, players } = fixture();
  const status = () => game.play({ accountId: 'alice', action: 'status' });
  assert.deepEqual(await status(), { enabled: false });
  now++;
  gate.liveAt = new Date(start - 1);
  assert.deepEqual(await status(), { enabled: false });
  gate.liveAt = new Date(start);
  assert.deepEqual(await status(), { enabled: true });
  assert.deepEqual(checks, []);
  await assert.rejects(boot('alice', 'bad ref'), BadRequestException);
  assert.deepEqual(
    await game.play({ accountId: 'alice', action: 'event', event: { type: 'tap' } }),
    { error: 'bootstrap_required' },
  );
  assert.deepEqual(
    await new GiftEventService(db).play({ accountId: 'alice', action: 'bootstrap' }),
    { error: 'not_eligible', reason: 'unavailable' },
  );
  denied.add('alice');
  assert.deepEqual(await boot('alice'), { error: 'not_eligible', reason: 'channel' });
  denied.clear();
  const check = access.check;
  access.check = async (id) => {
    gate.liveAt = new Date(start + 1);
    return check(id);
  };
  assert.deepEqual(await boot('alice'), { error: 'bootstrap_required' });
  assert.equal(players.size, 0);
});

test('live progress starts empty; days are pending only once per Moscow date', async (t) => {
  let now = start + 86_400_000 - 100;
  t.mock.method(Date, 'now', () => now);
  const { game, gate, players, claims, boot, move } = fixture();
  const initial = await boot('alice');
  assert.ok('config' in initial && initial.config && !initial.config.trainingOnly);
  assert.equal(initial.config.startDate, '2027-01-01');
  assert.equal(initial.config.day, 1);
  assert.equal(initial.state?.game.total, null);
  const alice = players.get('alice')!;
  assert.equal(
    initial.config.inviteUrl,
    `https://reiwa.d3mshop.site/gift-event?ref=${alice.refCode}`,
  );
  alice.state.tapper.count = 999;
  const first = await move('alice');
  assert.ok('result' in first && first.result?.daysGained === 3);
  now += 60;
  assert.deepEqual(await move('alice'), { error: 'already_claimed' });
  assert.deepEqual(claims, [
    {
      userId: 'alice',
      date: '2027-01-01',
      subscriptionId: 'sub-alice',
      days: 3,
      status: 'pending',
    },
  ]);
  now += 40;
  alice.state.tapper.count = 999;
  await move('alice');
  assert.equal(claims[1].date, '2027-01-02');
  claims[0].status = 'approved';
  const summary = await game.summary();
  assert.equal(summary.pendingCount, 1);
  assert.equal(summary.approvedCount, 1);
  assert.deepEqual(summary.claims, [claims[1]]);
  const profile = await boot('alice');
  assert.ok('earnedDays' in profile && profile.earnedDays === 6 && profile.pendingDays === 3);
  gate.enabled = false;
  assert.deepEqual(await move('alice'), { error: 'event_disabled' });
});

test('live referral credits both eligible players once at 200 real taps and respects sender cap', async (t) => {
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const { game, denied, players, boot, move } = fixture();
  await boot('alice');
  const alice = players.get('alice')!;
  await boot('bob', alice.refCode);
  const bob = players.get('bob')!;
  await boot('alice', bob.refCode);
  assert.equal(alice.inviterId, null);
  bob.state.tapper.realTaps = 198;
  bob.state.tapper.count = 230;
  await move('bob');
  assert.equal(bob.score, undefined);
  now += 60;
  denied.add('alice');
  await move('bob');
  assert.equal(bob.state.tapper.realTaps, 200);
  assert.equal(alice.score, undefined);
  assert.equal(bob.score, undefined);
  denied.clear();
  await boot('bob');
  assert.equal(alice.score, 50);
  assert.equal(bob.score, 20);
  assert.equal(alice.state.referrals, 1);
  now += 60;
  await move('bob');
  assert.equal(alice.state.referrals, 1);
  const board = await game.play({ accountId: 'bob', action: 'leaderboard' });
  assert.ok('top' in board && board.me?.place === 2);
  assert.equal(board.me.catches, 20);
  alice.state.referrals = 10;
  await boot('eve', alice.refCode);
  players.get('eve')!.state.tapper.realTaps = 199;
  await move('eve');
  assert.equal(players.get('eve')!.score, undefined);
  assert.equal(alice.score, 50);
});

test('live round scores only once on finish and zero does not reset tie time', async (t) => {
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const { players, boot, move } = fixture();
  await boot('alice');
  const alice = players.get('alice')!;
  const begin = () => move('alice', { type: 'roundStart' });
  await begin();
  assert.deepEqual(await begin(), { error: 'round_active' });
  const first = alice.state.game.round!;
  first.catches = 3;
  assert.equal(alice.score, undefined);
  now += 30_000;
  const finish = { type: 'roundFinish', seed: first.seed };
  await move('alice', finish);
  assert.equal(alice.score, 3);
  assert.deepEqual(await move('alice', finish), { error: 'no_round' });
  const reached = now;
  await begin();
  now += 30_000;
  await move('alice', { type: 'roundFinish', seed: alice.state.game.round!.seed });
  assert.equal(alice.score, 3);
  assert.deepEqual(alice.scoredAt, new Date(reached));
});

test('closed live permits only existing players to read results without external checks', async (t) => {
  let now = end - 1;
  t.mock.method(Date, 'now', () => now);
  const { game, gate, players, checks, boot, move } = fixture();
  await boot('alice');
  await boot('bob');
  const before = structuredClone(players);
  checks.length = 0;
  gate.enabled = false;
  const status = (accountId: string) => game.play({ accountId, action: 'status' });
  assert.deepEqual(await status('alice'), { enabled: false });
  assert.deepEqual(await boot('alice'), { error: 'event_disabled' });
  now = end;
  assert.deepEqual(await status('alice'), { enabled: true });
  assert.deepEqual(await status('eve'), { enabled: false });
  await assert.rejects(game.configure({ enabled: true }), BadRequestException);
  assert.deepEqual(await move('alice'), { error: 'draw_closed' });
  assert.deepEqual(await boot('eve'), { error: 'draw_closed' });
  const after = await boot('alice');
  assert.ok('config' in after && after.config && !after.config.campaignActive);
  assert.deepEqual(players, before);
  gate.drawnAt = new Date(now);
  const prizes = (accountId: string) => game.play({ accountId, action: 'prizes' });
  const winner = await prizes('alice');
  assert.ok('drawn' in winner && winner.drawn && winner.mine?.code === 'winner');
  const other = await prizes('bob');
  assert.ok('mine' in other && other.mine === null);
  assert.deepEqual(checks, []);
});
