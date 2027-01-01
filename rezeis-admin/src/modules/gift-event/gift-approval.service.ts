import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma/prisma.service';
import { SubscriptionTermService } from '../add-on-entitlements/services/subscription-term.service';
import { GiftAccessService } from './gift-access.service';

@Injectable()
export class GiftApprovalService {
  constructor(
    private readonly db: PrismaService,
    private readonly access: GiftAccessService,
    private readonly terms: SubscriptionTermService,
  ) {}

  async approve(input: unknown, adminId: string) {
    const parsed = z
      .strictObject({
        id: z.int().positive(),
        subscriptionId: z.string().min(1).max(128).optional(),
      })
      .safeParse(input);
    if (!parsed.success || !adminId) throw new BadRequestException('invalid_claim');
    const { id } = parsed.data;
    const claim = await this.db.giftDayClaim.findUnique({ where: { id } });
    if (!claim) throw new NotFoundException();
    if (claim.status === 'approved') return;
    const access = await this.access.check(claim.userId, true);
    if (!access.ok || !access.subscriptionId || access.trial !== false || claim.days !== 3)
      throw new ConflictException('claim_not_eligible');
    const { userId } = claim;
    const subscriptionId = claim.subscriptionId || access.subscriptionId;
    if (
      (!claim.subscriptionId || parsed.data.subscriptionId !== undefined) &&
      parsed.data.subscriptionId !== subscriptionId
    )
      throw new ConflictException('subscription_changed');
    await this.db.$transaction(async (tx) => {
      const changed = await tx.giftDayClaim.updateMany({
        where: {
          id,
          userId,
          subscriptionId: claim.subscriptionId,
          days: 3,
          status: 'pending',
          approvedAt: null,
        },
        data: { subscriptionId, status: 'approved', approvedAt: new Date(), approvedBy: adminId },
      });
      if (!changed.count) return;
      await tx.$queryRaw`SELECT id FROM subscriptions WHERE id = ${subscriptionId} FOR UPDATE`;
      const now = new Date();
      const sub = await tx.subscription.findFirst({
        where: {
          id: subscriptionId,
          userId,
          status: 'ACTIVE',
          isTrial: false,
          expiresAt: { gt: now },
          user: { isBlocked: false, anonymizedAt: null },
          OR: [{ startedAt: null }, { startedAt: { lte: now } }],
        },
        select: { expiresAt: true, remnawaveId: true },
      });
      if (!sub?.expiresAt || !sub.remnawaveId)
        throw new ConflictException('subscription_unavailable');
      const expiresAt = new Date(sub.expiresAt.getTime() + 3 * 86400000);
      await tx.subscription.update({ where: { id: subscriptionId }, data: { expiresAt } });
      const aligned = await this.terms.alignTailToExpiryInTransaction(tx, subscriptionId, {
        actorType: 'SYSTEM',
        correlationId: `gift-2027:${id}`,
      });
      if (
        aligned.outcome === 'SCHEDULED_SUCCESSOR_BLOCKS' ||
        aligned.outcome === 'SUBSCRIPTION_DELETED'
      )
        throw new ConflictException('subscription_term_conflict');
      await tx.profileSyncJob.create({
        data: {
          subscriptionId,
          action: 'UPDATE',
          status: 'PENDING',
          payload: {
            source: 'GIFT_EVENT',
            claimId: id,
            previousExpiry: sub.expiresAt.toISOString(),
            expiresAt: expiresAt.toISOString(),
          },
        },
      });
    });
  }
}
