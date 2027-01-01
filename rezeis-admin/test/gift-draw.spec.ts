import { strict as assert } from 'node:assert';
import { test, type TestContext } from 'node:test';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../src/common/prisma/prisma.service';
import type { GiftAccessService } from '../src/modules/gift-event/gift-access.service';
import { GiftDrawService } from '../src/modules/gift-event/gift-draw.service';
import { isValidCode } from '../src/modules/promocodes/utils/code-normalizer.util';

const deadline = Date.parse('2027-01-12T17:00:00Z');

function fixture(t: TestContext, count = 23, now = deadline) {
  t.mock.timers.enable({ apis: ['Date'], now });
  const gate = { liveAt: new Date('2027-01-02') as Date | null, drawnAt: null as Date | null };
  const rows = Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    userId: `u${i + 1}`,
    user: { telegramId: BigInt(i + 100) },
  }));
  const checked: string[] = [];
  const denied = new Map<string, 'channel' | 'subscription' | 'unavailable'>();
  const promos: Prisma.PromocodeCreateInput[] = [];
  const awards: Prisma.GiftPrizeUncheckedCreateInput[] = [];
  const audit: Prisma.AdminAuditLogUncheckedCreateInput[] = [];
  const plans = ['Супер подписка', 'Расширеная подписка'];
  let inTransaction = false;
  let locked = false;
  const giftLivePlayer = {
    findMany: async ({ orderBy, take }: Prisma.GiftLivePlayerFindManyArgs) => {
      assert.deepEqual(orderBy, [{ score: 'desc' }, { scoredAt: 'asc' }, { id: 'asc' }]);
      if (inTransaction) assert.ok(locked);
      return structuredClone(rows.slice(0, take));
    },
  };
  const tx = {
    async $queryRaw(sql: TemplateStringsArray, key: string) {
      assert.match(sql.join('?'), /FROM gift_events WHERE key = \? FOR UPDATE/i);
      assert.equal(key, 'gift-2027');
      locked = true;
      return [gate];
    },
    giftLivePlayer,
    giftEvent: {
      update: async ({ data }: { data: { drawnAt: Date } }) => {
        assert.ok(locked);
        gate.drawnAt = data.drawnAt;
      },
    },
    plan: {
      findMany: async ({ where }: { where: { name: { in: string[] } } }) =>
        plans
          .filter((name) => where.name.in.includes(name))
          .map((name) => ({
            id: `test-${name}`,
            name,
            type: 'BOTH',
            deviceLimit: 5,
            trafficLimit: null,
            internalSquads: ['a'],
            externalSquad: null,
            trafficLimitStrategy: 'NO_RESET',
            secondPart: null,
          })),
    },
    promocode: { create: async ({ data }: Prisma.PromocodeCreateArgs) => promos.push(data) },
    giftPrize: {
      create: async ({ data }: { data: Prisma.GiftPrizeUncheckedCreateInput }) => awards.push(data),
    },
    adminAuditLog: {
      create: async ({ data }: { data: Prisma.AdminAuditLogUncheckedCreateInput }) =>
        audit.push(data),
    },
  };
  const db = {
    giftEvent: { findUnique: async () => ({ ...gate }) },
    giftLivePlayer,
    $transaction: async (run: (client: typeof tx) => Promise<void>) => {
      inTransaction = true;
      try {
        await run(tx);
      } finally {
        inTransaction = false;
      }
    },
  };
  const access = {
    async check(id: string, fresh?: boolean) {
      assert.equal(inTransaction, false);
      assert.equal(fresh, true);
      checked.push(id);
      const reason = denied.get(id);
      return reason
        ? { ok: false, reason }
        : { ok: true, subscriptionId: id, expiresAt: '2027-02-01' };
    },
  };
  const service = new GiftDrawService(
    db as unknown as PrismaService,
    access as unknown as GiftAccessService,
  );
  return {
    draw: () => service.draw('admin'),
    checked,
    denied,
    gate,
    rows,
    promos,
    awards,
    audit,
    plans,
    tx,
  };
}

test('training and pre-deadline draws do not check candidates or issue codes', async (t) => {
  const f = fixture(t, 1, deadline - 1);
  await assert.rejects(f.draw(), /draw_too_early/);
  t.mock.timers.tick(1);
  f.gate.liveAt = null;
  await assert.rejects(f.draw(), /event_not_live/);
  assert.deepEqual(f.checked, []);
  assert.equal(f.promos.length, 0);
});

test('fresh checks fill 20 eligible places; single-use codes mirror the actual actions', async (t) => {
  const f = fixture(t);
  f.denied.set('u1', 'channel');
  f.denied.set('u4', 'subscription');
  f.denied.set('u23', 'unavailable');
  await f.draw();
  await f.draw();
  assert.deepEqual(
    f.checked,
    f.rows.slice(0, 22).map((r) => r.userId),
  );
  assert.equal(f.gate.drawnAt?.getTime(), deadline);
  assert.equal(f.audit.length, 1);
  assert.equal(f.audit[0].adminUserId, 'admin');
  assert.equal(f.awards.length, 20);
  assert.equal(f.promos.length, 20);
  assert.equal(new Set(f.promos.map((p) => p.code)).size, 20);
  const winners = f.rows.filter((r) => !f.denied.has(r.userId));
  for (const [i, promo] of f.promos.entries()) {
    const place = i + 1;
    const prizeId =
      place <= 3
        ? `place-${place}`
        : place <= 6
          ? 'places-4-6'
          : place <= 10
            ? 'places-7-10'
            : 'places-11-20';
    assert.deepEqual(f.awards[i], { place, prizeId, code: promo.code, userId: winners[i].userId });
    assert.ok(isValidCode(promo.code));
    assert.equal(promo.availability, 'ALLOWED');
    assert.equal(promo.ownerUserId, undefined);
    assert.deepEqual(promo.allowedTelegramIds, [winners[i].user.telegramId]);
    assert.equal(promo.maxActivations, 1);
    assert.equal(
      promo.rewardType,
      place <= 3 ? 'SUBSCRIPTION' : place <= 10 ? 'DURATION' : 'PURCHASE_DISCOUNT',
    );
    assert.equal(promo.reward, place <= 3 ? null : place <= 6 ? 15 : place <= 10 ? 7 : 40);
    assert.deepEqual(promo.actions?.create, {
      type: promo.rewardType,
      value: promo.reward,
      payload: place <= 3 ? { plan: promo.plan } : undefined,
    });
    if (place <= 3) {
      const plan = promo.plan as Prisma.InputJsonObject;
      assert.equal(plan.id, `test-${f.plans[i === 0 ? 0 : 1]}`);
      assert.equal(plan.duration, [180, 90, 30][i]);
      assert.deepEqual(plan.internalSquads, ['a']);
    }
  }
});

test('an unavailable check aborts the whole draw before writes', async (t) => {
  const f = fixture(t);
  f.denied.set('u20', 'unavailable');
  await assert.rejects(f.draw(), /unavailable/);
  assert.equal(f.gate.drawnAt, null);
  assert.equal(f.promos.length, 0);
  assert.equal(f.awards.length, 0);
});

test('a concurrent draw observed under lock wins without duplicate issuance', async (t) => {
  const f = fixture(t);
  t.mock.method(f.tx, '$queryRaw', async () => [{ ...f.gate, drawnAt: new Date() }]);
  await f.draw();
  assert.equal(f.promos.length, 0);
  assert.equal(f.audit.length, 0);
});

test('refuse changed Telegram identity under lock', async (t) => {
  const f = fixture(t, 1);
  const lock = f.tx.$queryRaw;
  f.tx.$queryRaw = (...args) => {
    f.rows[0].user.telegramId++;
    return lock(...args);
  };
  await assert.rejects(f.draw(), /ranking_changed/);
  assert.equal(f.promos.length, 0);
});

test('the correctly spelled extended plan is accepted too', async (t) => {
  const f = fixture(t, 2);
  f.plans[1] = 'Расширенная подписка';
  await f.draw();
  assert.equal(f.awards.length, 2);
});

test('a missing prize plan leaves the draw open', async (t) => {
  const f = fixture(t, 1);
  f.plans.length = 0;
  await assert.rejects(f.draw(), /prize_plan_unavailable/);
  assert.equal(f.gate.drawnAt, null);
  assert.equal(f.promos.length, 0);
});
