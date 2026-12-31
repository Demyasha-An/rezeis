import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AdminJwtAuthGuard } from '../src/modules/auth/guards/admin-jwt-auth.guard';
import { InternalAdminAuthGuard } from '../src/modules/auth/guards/internal-admin-auth.guard';
import { RbacGuard } from '../src/modules/rbac/guards/rbac.guard';
import { REQUIRE_PERMISSION_KEY } from '../src/modules/rbac/decorators/require-permission.decorator';
import {
  GiftAdminController,
  GiftInternalController,
} from '../src/modules/gift-event/gift-event.controller';
import type { PrismaService } from '../src/common/prisma/prisma.service';
import { GiftEventService } from '../src/modules/gift-event/gift-event.service';
import { targetsFor } from '../src/modules/gift-event/core/targets';
import type { GameState } from '../src/modules/gift-event/core/types';

test('gift management requires settings.edit; internal moves require transport auth', () => {
  assert.deepEqual(Reflect.getMetadata(GUARDS_METADATA, GiftAdminController), [
    AdminJwtAuthGuard,
    RbacGuard,
  ]);
  assert.deepEqual(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, GiftAdminController), [
    { resource: 'settings', action: 'edit' },
  ]);
  assert.deepEqual(Reflect.getMetadata(GUARDS_METADATA, GiftInternalController), [
    InternalAdminAuthGuard,
  ]);
});

function fixture() {
  const rows = new Map<string, { id: number; state: GameState }>();
  let enabled = false;
  const tx = {
    giftEvent: {
      findUnique: async () => ({ enabled }),
      upsert: async ({ update }: { update: { enabled: boolean } }) => {
        enabled = update.enabled;
      },
    },
    user: {
      findFirst: ({ where }: { where: { id: string } }) =>
        where.id === 'blocked' ? null : { id: where.id },
    },
    giftTrainingPlayer: {
      aggregate: () => ({ _count: rows.size, _sum: { attempts: null } }),
      count: () => 0,
      findMany: () => [],
      findUnique: ({ where }: { where: { userId: string } }) => rows.get(where.userId) ?? null,
      createMany: ({ data }: { data: { userId: string; state: GameState }[] }) => {
        const row = data[0];
        if (!rows.has(row.userId)) rows.set(row.userId, { id: rows.size + 1, state: row.state });
      },
      update: ({ where, data }: { where: { userId: string }; data: { state: GameState } }) => {
        rows.get(where.userId)!.state = data.state;
      },
    },
    $queryRaw: (sql: TemplateStringsArray, value: string) =>
      sql.join('').includes('gift_events') ? [{ enabled }] : [rows.get(value)],
  };
  const game = new GiftEventService({
    ...tx,
    $transaction: (fn: (db: typeof tx) => unknown) => fn(tx),
  } as unknown as PrismaService);
  const play = (event: unknown) => game.play({ accountId: 'alice', action: 'event', event });
  return { game, rows, play };
}

test('gift training closes at 20:00 Moscow without switching to real prizes', async (t) => {
  const end = Date.parse('2027-01-12T17:00:00Z');
  let now = end - 1;
  t.mock.method(Date, 'now', () => now);
  const { game, play } = fixture();
  await game.configure({ enabled: true });
  const read = (action: string) => game.play({ accountId: 'alice', action });
  const before = await read('bootstrap');
  assert.ok('config' in before && before.config?.trainingOnly && before.config.campaignActive);
  now = end;
  assert.equal((await game.summary()).campaignActive, false);
  await assert.rejects(game.configure({ enabled: true }), BadRequestException);
  assert.deepEqual(await play({ type: 'roundStart' }), { error: 'draw_closed' });
  assert.deepEqual(await play({ type: 'tap' }), { error: 'draw_closed' });
  assert.deepEqual(await game.play({ accountId: 'new-player', action: 'bootstrap' }), {
    error: 'draw_closed',
  });
  assert.deepEqual(await game.play({ accountId: 'alice', action: 'status' }), { enabled: true });
  assert.deepEqual(await game.play({ accountId: 'new-player', action: 'status' }), {
    enabled: false,
  });
  const after = await read('bootstrap');
  assert.ok('config' in after && after.config?.trainingOnly && !after.config.campaignActive);
  const prizes = await read('prizes');
  assert.ok('drawn' in prizes && prizes.drawn === false && prizes.mine === null);
  assert.deepEqual(await read('subscription'), { status: 'disabled' });
  assert.equal((await game.configure({ enabled: false })).enabled, false);
});

test('gift training starts disabled, rejects fabricated rewards and user-supplied time', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2027-01-04T10:00:00Z'));
  const { game, play, rows } = fixture();
  assert.deepEqual(await game.play({ accountId: 'alice', action: 'status' }), { enabled: false });
  assert.deepEqual(await play({ type: 'tap' }), { error: 'event_disabled' });
  await assert.rejects(
    game.play({ accountId: 'bad account', action: 'status' }),
    BadRequestException,
  );
  await assert.rejects(game.configure({ enabled: true, trainingOnly: false }), BadRequestException);
  await game.configure({ enabled: true });
  await assert.rejects(game.play({ accountId: 'blocked', action: 'bootstrap' }), NotFoundException);
  for (const bad of [
    { type: 'referral' },
    { type: 'tap', now: 1 },
    { type: 'roundStart', seed: 42 },
    { type: 'invited' },
  ]) {
    await assert.rejects(play(bad), BadRequestException);
  }
  assert.equal(rows.size, 0);
});

test('gift training persists per account, counts completed attempts only and never credits days', async (t) => {
  let now = Date.parse('2027-01-03T10:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const { game, play, rows } = fixture();
  await game.configure({ enabled: true });
  for (const accountId of ['alice', 'bob']) await game.play({ accountId, action: 'bootstrap' });
  const alice = rows.get('alice')!;
  alice.state.tapper.count = 999;
  const tap = await play({ type: 'tap' });
  assert.ok('result' in tap && tap.result?.tapperDone);
  assert.equal(tap.result.daysGained, 0);
  assert.equal(rows.get('bob')!.state.tapper.count, 0);
  await play({ type: 'roundStart' });
  const { seed } = alice.state.game.round!;
  let time = 0;
  while (
    time < 29 &&
    !(targetsFor(seed, time, 30)[0].open && targetsFor(seed, time + 0.35, 30)[0].open)
  )
    time += 0.25;
  const { x, y } = targetsFor(seed, time, 30)[0];
  now += time * 1000;
  await play({ type: 'throw', seed, time, x, y });
  assert.equal(alice.state.game.total, null);
  now += 30000 - time * 1000;
  const finish = await play({ type: 'roundFinish', seed });
  assert.ok('result' in finish && finish.result?.ratingGained === 1);
  assert.deepEqual(await play({ type: 'roundFinish', seed }), { error: 'no_round' });
  await game.configure({ enabled: false });
  assert.deepEqual(await play({ type: 'tap' }), { error: 'event_disabled' });
});

test('gift training uses Moscow midnight for the daily attempt window', async (t) => {
  let now = Date.parse('2027-01-03T20:59:59.999Z');
  t.mock.method(Date, 'now', () => now);
  const { game, play } = fixture();
  await game.configure({ enabled: true });
  await game.play({ accountId: 'alice', action: 'bootstrap' });
  const first = await play({ type: 'roundStart' });
  assert.ok('state' in first && first.state?.game.date === '2027-01-03');
  now = Date.parse('2027-01-03T21:00:00Z');
  const next = await play({ type: 'roundStart' });
  assert.ok('state' in next && next.state?.game.date === '2027-01-04');
});
