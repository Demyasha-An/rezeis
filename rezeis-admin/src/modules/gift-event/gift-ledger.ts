import type { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

export async function pendingClaims(db: Tx, after = 0) {
  const [pendingCount, approvedCount, claims] = await Promise.all([
    db.giftDayClaim.count({ where: { status: 'pending' } }),
    db.giftDayClaim.count({ where: { status: 'approved' } }),
    db.giftDayClaim.findMany({
      where: { status: 'pending', ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: 'asc' },
      take: 101,
      select: {
        id: true,
        userId: true,
        date: true,
        days: true,
        subscriptionId: true,
        status: true,
      },
    }),
  ]);
  const page = claims.slice(0, 100);
  const waiting = page.filter((c) => c.subscriptionId === '').map((c) => c.userId);
  const now = new Date();
  const paid = waiting.length
    ? await db.subscription.findMany({
        where: {
          userId: { in: waiting },
          status: 'ACTIVE',
          isTrial: false,
          expiresAt: { gt: now },
          OR: [{ startedAt: null }, { startedAt: { lte: now } }],
        },
        select: { id: true, userId: true },
        orderBy: [{ expiresAt: 'desc' }, { id: 'asc' }],
        distinct: ['userId'],
      })
    : [];
  const targets = new Map(paid.map((s) => [s.userId, s.id]));
  return {
    pendingCount,
    approvedCount,
    claims: page.map((claim) => {
      if (claim.subscriptionId !== '') return claim;
      const subscriptionId = targets.get(claim.userId) ?? '';
      return { ...claim, subscriptionId, waitingForPaid: !subscriptionId };
    }),
    hasMoreClaims: claims.length > 100,
  };
}

export async function dayTotals(db: Tx, userId: string) {
  const claims = await db.giftDayClaim.findMany({
    where: { userId, status: { in: ['pending', 'approved'] } },
    select: { days: true, status: true },
  });
  let earnedDays = 0;
  let pendingDays = 0;
  for (const claim of claims) {
    earnedDays += claim.days;
    if (claim.status === 'pending') pendingDays += claim.days;
  }
  return { earnedDays, pendingDays };
}
