import { BadRequestException, ConflictException } from '@nestjs/common';
import assert from 'node:assert/strict';
import test from 'node:test';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { SubscriptionTermService } from '../src/modules/add-on-entitlements/services/subscription-term.service';
import { GiftAccessService } from '../src/modules/gift-event/gift-access.service';
import { GiftApprovalService } from '../src/modules/gift-event/gift-approval.service';
import { GiftAdminController } from '../src/modules/gift-event/gift-event.controller';
import { pendingClaims } from '../src/modules/gift-event/gift-ledger';
import { TelegramDirectClient } from '../src/modules/notifications/services/telegram-direct.client';
import { REQUIRE_PERMISSION_KEY } from '../src/modules/rbac/decorators/require-permission.decorator';

test('a blocked first page does not hide later pending claims', async () => {
  const rows = Array.from({ length: 101 }, (_, index) => ({ id: index + 1 }));
  const db = {
    giftDayClaim: {
      count: () => rows.length,
      findMany: ({ where, take }: { where: { id?: { gt: number } }; take: number }) =>
        rows.filter((row) => row.id > (where.id?.gt ?? 0)).slice(0, take),
    },
  } as unknown as PrismaService;
  const first = await pendingClaims(db);
  assert.equal(first.hasMoreClaims, true);
  assert.equal(first.claims.length, 100);
  const next = await pendingClaims(db, first.claims[99].id);
  assert.equal(next.hasMoreClaims, false);
  assert.deepEqual(next.claims, [{ id: 101 }]);
});

test('gift mutations require both event administration and the relevant economic permission', () => {
  for (const [method, resource, action] of [
    ['approve', 'subscriptions', 'edit'],
    ['draw', 'promocodes', 'create'],
  ] as const) {
    assert.deepEqual(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, GiftAdminController.prototype[method]),
      [
        { resource: 'settings', action: 'edit' },
        { resource, action },
      ],
    );
  }
});

test('membership must match the linked Telegram identity and fresh approval bypasses cache', async (t) => {
  let status = 'member';
  let id = 42;
  let hasTrial = false;
  const db = {
    user: { findFirst: () => ({ telegramId: 42n }) },
    subscription: {
      findFirst: ({ where }: { where: { isTrial: boolean; status: string } }) => {
        assert.equal(where.isTrial, undefined);
        assert.equal(where.status, 'ACTIVE');
        return hasTrial
          ? { id: 'sub', isTrial: true, expiresAt: new Date(Date.now() + 86400000) }
          : null;
      },
    },
  };
  const service = new GiftAccessService(
    db as unknown as PrismaService,
    { resolveToken: async () => 'test' } as unknown as TelegramDirectClient,
  );
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, result: { status, user: { id } } }),
  );
  const member = await service.check('alice');
  assert.ok(member.ok && member.subscriptionId === null);
  status = 'left';
  assert.deepEqual(await service.check('alice', true), { ok: false, reason: 'channel' });
  status = 'member';
  hasTrial = true;
  const trial = await service.check('alice', true);
  assert.ok(trial.ok && trial.trial);
  status = 'left';
  assert.deepEqual(await service.check('alice', true), { ok: false, reason: 'channel' });
  id = 43;
  status = 'member';
  assert.deepEqual(await service.check('alice', true), { ok: false, reason: 'unavailable' });
});

test('unbound claims require a current paid target matching the administrator confirmation', async () => {
  const db = {
    giftDayClaim: {
      findUnique: () => ({ userId: 'alice', days: 3, status: 'pending', subscriptionId: '' }),
    },
    $transaction: () => assert.fail('must not extend a trial or change the confirmed target'),
  };
  for (const [subscriptionId, trial] of [
    [null, false],
    ['trial', true],
    ['other', false],
  ] as const) {
    const service = new GiftApprovalService(
      db as unknown as PrismaService,
      { check: async () => ({ ok: true, subscriptionId, trial }) } as unknown as GiftAccessService,
      new SubscriptionTermService(),
    );
    await assert.rejects(
      service.approve({ id: 1, subscriptionId: 'trial' }, 'admin'),
      ConflictException,
    );
  }
});

test('approval is bound to the saved claim and cannot accept caller-supplied amounts', async () => {
  const db = {
    giftDayClaim: { findUnique: () => ({ userId: 'alice', days: 3, status: 'pending' }) },
    $transaction: () => assert.fail('denied claim must not mutate a subscription'),
  };
  const service = new GiftApprovalService(
    db as unknown as PrismaService,
    { check: async () => ({ ok: false, reason: 'channel' }) } as unknown as GiftAccessService,
    new SubscriptionTermService(),
  );
  await assert.rejects(service.approve({ id: 1, days: 30 }, 'admin'), BadRequestException);
  await assert.rejects(service.approve({ id: 1 }, 'admin'), ConflictException);
});
