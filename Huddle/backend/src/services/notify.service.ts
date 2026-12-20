import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { notifications, users } from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { istAt, istDate, addDays } from '../domain/time';
import { PlatformClient } from '../integration/platform';

export interface NotifyInput {
  userId?: string | null;
  toPhone?: string | null;
  runId?: string | null;
  orderId?: string | null;
  channel?: 'push' | 'whatsapp' | 'sms';
  kind: 'run_open' | 'ready' | 'reminder' | 'late_kitchen' | 'credit' | 'order_confirmed' | 'run_sheet' | 'general';
  body: string;
}

/** SYS-071: at most 1 promotional push per run and 2 per day per person. */
export const PROMO_PER_DAY = 2;

@Injectable()
export class NotifyService {
  private log = new Logger('Notify');
  /** Seed replays history without printing thousands of messages. */
  silent = false;

  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock, private platform: PlatformClient) {}

  /** Order updates (ready, late, credit...). Not capped. Written in the caller's transaction. */
  async enqueue(tx: Tx, n: NotifyInput | NotifyInput[]) {
    const list = Array.isArray(n) ? n : [n];
    if (!list.length) return;
    const now = this.clock.now();
    await tx.insert(notifications).values(list.map((x) => ({
      userId: x.userId ?? null, toPhone: x.toPhone ?? null, runId: x.runId ?? null, orderId: x.orderId ?? null,
      channel: x.channel ?? 'push', kind: x.kind, body: x.body, promotional: false, createdAt: now,
    })));
  }

  /**
   * Run-open triggers. Skips anyone who already got one for this run or two today.
   * Returns how many were queued.
   */
  async enqueuePromo(tx: Tx, runId: string, userIds: string[], body: string): Promise<number> {
    if (!userIds.length) return 0;
    const now = this.clock.now();
    const today = istDate(now);
    const dayStart = istAt(today, '00:00');
    const dayEnd = istAt(addDays(today, 1), '00:00');
    const counts = await tx.select({ userId: notifications.userId, n: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.promotional, true), inArray(notifications.userId, userIds),
        gte(notifications.createdAt, dayStart), lt(notifications.createdAt, dayEnd)))
      .groupBy(notifications.userId);
    const used = new Map(counts.map((c) => [c.userId, c.n]));
    const eligible = userIds.filter((u) => (used.get(u) ?? 0) < PROMO_PER_DAY);
    if (!eligible.length) return 0;
    const rows = await tx.insert(notifications).values(eligible.map((userId) => ({
      userId, runId, channel: 'push' as const, kind: 'run_open' as const, promotional: true, body, createdAt: now,
    }))).onConflictDoNothing().returning({ id: notifications.id });
    return rows.length;
  }

  /** Sends queued messages. Without provider keys, messages are logged instead. */
  async dispatch(limit = 200): Promise<number> {
    const queued = await this.db.select({ n: notifications, phone: users.phone, pushToken: users.pushToken, swiggyUserId: users.swiggyUserId })
      .from(notifications).leftJoin(users, eq(users.id, notifications.userId))
      .where(eq(notifications.status, 'queued')).orderBy(notifications.createdAt).limit(limit);
    for (const { n, phone, pushToken, swiggyUserId } of queued) {
      let status: 'sent' | 'failed' = 'sent';
      let error: string | null = null;
      try {
        if (this.silent) { /* seed replay */ }
        // A Swiggy customer hears from Bell the way they hear from Swiggy: a Swiggy app push
        // that opens the Bell tab. Bell keeps no push tokens or WhatsApp consent of its own for them.
        else if (swiggyUserId && n.channel === 'push') await this.platform.post('/bell/v1/notifications', {
          swiggyUserId, kind: n.kind, body: n.body, promotional: n.promotional, deepLink: n.orderId ? `/orders/${n.orderId}` : n.runId ? `/run/${n.runId}` : '/',
        });
        else await this.send(n.channel, n.toPhone ?? phone, pushToken, n.body);
      } catch (e) {
        status = 'failed';
        error = (e as Error).message;
      }
      await this.db.update(notifications).set({ status, error, sentAt: this.clock.now() }).where(eq(notifications.id, n.id));
    }
    return queued.length;
  }

  private async send(channel: string, phone: string | null, pushToken: string | null, body: string) {
    if (channel === 'whatsapp' && process.env.WHATSAPP_TOKEN && phone) {
      const res = await fetch(`https://graph.facebook.com/v21.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: `91${phone}`, type: 'text', text: { body } }),
      });
      if (!res.ok) throw new Error(`WhatsApp send failed: ${res.status}`);
      return;
    }
    if (channel === 'push' && process.env.FCM_SERVER_KEY && pushToken) {
      // Wire Firebase Admin SDK here for production; the legacy HTTP API is shown for brevity.
      const res = await fetch('https://fcm.googleapis.com/fcm/send', {
        method: 'POST',
        headers: { Authorization: `key=${process.env.FCM_SERVER_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: pushToken, notification: { title: 'Huddle', body } }),
      });
      if (!res.ok) throw new Error(`Push failed: ${res.status}`);
      return;
    }
    this.log.log(`[${channel} -> ${phone ?? 'unknown'}] ${body}`);
  }
}
