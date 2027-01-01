import type { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

export async function pendingClaims(db: Tx) {
  const [pendingCount, approvedCount, claims] = await Promise.all([
    db.giftDayClaim.count({ where: { status: 'pending' } }),
    db.giftDayClaim.count({ where: { status: 'approved' } }),
    db.giftDayClaim.findMany({
      where: { status: 'pending' },
      orderBy: { id: 'asc' },
      take: 100,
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
  return { pendingCount, approvedCount, claims };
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
