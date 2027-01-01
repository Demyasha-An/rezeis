import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { TelegramDirectClient } from '../notifications/services/telegram-direct.client';

type Access =
  | { ok: true; subscriptionId: string | null; expiresAt: string | null; trial: boolean }
  | { ok: false; reason: 'channel' | 'unavailable' };

@Injectable()
export class GiftAccessService {
  private readonly cache = new Map<string, { until: number; access: Access }>();

  constructor(
    private readonly db: PrismaService,
    private readonly telegram: TelegramDirectClient,
  ) {}

  async check(userId: string, fresh = false): Promise<Access> {
    const cached = this.cache.get(userId);
    if (!fresh && cached && cached.until > Date.now()) return cached.access;
    this.cache.delete(userId);
    const access = await this.lookup(userId);
    if (this.cache.size >= 10000) this.cache.clear();
    const until = access.ok
      ? Math.min(Date.now() + 30000, access.expiresAt ? Date.parse(access.expiresAt) : Infinity)
      : Date.now() + 2000;
    this.cache.set(userId, { access, until });
    return access;
  }

  private async lookup(userId: string): Promise<Access> {
    const unavailable = { ok: false, reason: 'unavailable' } as const;
    const user = await this.db.user.findFirst({
      where: { id: userId, isBlocked: false, anonymizedAt: null },
      select: { telegramId: true },
    });
    if (!user) return unavailable;
    if (!user.telegramId) return { ok: false, reason: 'channel' };
    const now = new Date();
    const sub = await this.db.subscription.findFirst({
      where: {
        userId,
        status: 'ACTIVE',
        expiresAt: { gt: now },
        OR: [{ startedAt: null }, { startedAt: { lte: now } }],
      },
      orderBy: [{ isTrial: 'asc' }, { expiresAt: 'desc' }, { id: 'asc' }],
      select: { id: true, expiresAt: true, isTrial: true },
    });
    try {
      const token = await this.telegram.resolveToken();
      if (!token) return unavailable;
      const response = await fetch(`https://api.telegram.org/bot${token}/getChatMember`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: '@d3mvpn', user_id: Number(user.telegramId) }),
        signal: AbortSignal.timeout(4500),
      });
      if (!response.ok) return unavailable;
      const body = (await response.json()) as {
        ok: boolean;
        result?: { user: { id: number }; status: string; is_member?: boolean };
      };
      const m = body.result;
      if (!body.ok || !m || String(m.user.id) !== String(user.telegramId)) return unavailable;
      if (['left', 'kicked'].includes(m.status) || (m.status === 'restricted' && !m.is_member))
        return { ok: false, reason: 'channel' };
      if (!['creator', 'administrator', 'member', 'restricted'].includes(m.status))
        return unavailable;
      return {
        ok: true,
        subscriptionId: sub?.id ?? null,
        expiresAt: sub?.expiresAt?.toISOString() ?? null,
        trial: sub?.isTrial ?? false,
      };
    } catch {
      // Never log a Bot API exception: its URL contains a credential.
      return unavailable;
    }
  }
}
