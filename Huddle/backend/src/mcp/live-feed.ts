/**
 * Live updates for MCP resource subscriptions (resources/subscribe).
 *
 * A client subscribed to bell://runs/{id} or bell://orders/{id} gets notifications/resources/updated
 * whenever that run or order changes: opened, locked, sold-out dishes, rider left, desk arrival,
 * "Ready", collected, refunded. The feed watches the database rather than hooking each service,
 * so every change is caught, whichever process or step made it (scheduler, desk scan, payment).
 */
import { Inject, Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { DB } from '../common/tokens';

type Notify = (uri: string) => Promise<void>;
const RUN = /^bell:\/\/runs\/([0-9a-f-]{36})$/i;
const ORDER = /^bell:\/\/orders\/([0-9a-f-]{36})$/i;

/** Bound parameters, one per id. */
const ids = (list: string[]) => sql.join(list.map((id) => sql`${id}::uuid`), sql`, `);

export const isLiveUri = (uri: string) => RUN.test(uri) || ORDER.test(uri);

@Injectable()
export class McpLiveFeed implements OnApplicationShutdown {
  private log = new Logger('McpLiveFeed');
  /** uri -> sessionId -> notify */
  private subs = new Map<string, Map<string, Notify>>();
  /** uri -> last fingerprint seen */
  private last = new Map<string, string>();
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(@Inject(DB) private db: Db) {}

  async subscribe(sessionId: string, uri: string, notify: Notify) {
    if (!isLiveUri(uri)) throw new Error(`Only bell://runs/{id} and bell://orders/{id} can be subscribed to`);
    let m = this.subs.get(uri);
    if (!m) { m = new Map(); this.subs.set(uri, m); }
    m.set(sessionId, notify);
    // Baseline now, so the first poll reports changes only.
    if (!this.last.has(uri)) {
      const fp = await this.fingerprints([uri]);
      this.last.set(uri, fp.get(uri) ?? 'missing');
    }
    this.ensureTimer();
  }

  unsubscribe(sessionId: string, uri: string) {
    const m = this.subs.get(uri);
    m?.delete(sessionId);
    if (m && !m.size) { this.subs.delete(uri); this.last.delete(uri); }
  }

  dropSession(sessionId: string) {
    for (const uri of [...this.subs.keys()]) this.unsubscribe(sessionId, uri);
  }

  subscriptionCount() { return [...this.subs.values()].reduce((a, m) => a + m.size, 0); }

  /** One pass: compare every subscribed resource with its last fingerprint and notify on change. */
  async poll() {
    if (this.busy || !this.subs.size) return;
    this.busy = true;
    try {
      const uris = [...this.subs.keys()];
      const now = await this.fingerprints(uris);
      for (const uri of uris) {
        const fp = now.get(uri) ?? 'missing';
        if (fp === this.last.get(uri)) continue;
        this.last.set(uri, fp);
        for (const [sid, notify] of this.subs.get(uri) ?? []) {
          notify(uri).catch(() => this.unsubscribe(sid, uri)); // closed session: forget it
        }
      }
    } catch (e) {
      this.log.warn(`poll failed: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  private ensureTimer() {
    if (this.timer) return;
    const sec = Number(process.env.MCP_FEED_SECONDS ?? 3);
    this.timer = setInterval(() => void this.poll(), Math.max(1, sec) * 1000);
    this.timer.unref?.();
  }

  onApplicationShutdown() { if (this.timer) clearInterval(this.timer); }

  private async fingerprints(uris: string[]): Promise<Map<string, string>> {
    const runIds = uris.map((u) => RUN.exec(u)?.[1]).filter(Boolean) as string[];
    const orderIds = uris.map((u) => ORDER.exec(u)?.[1]).filter(Boolean) as string[];
    const out = new Map<string, string>();
    if (runIds.length) {
      const r = await this.db.execute(sql`
        select r.id, r.status,
               (select count(*) from run_menu_items m where m.run_id = r.id and m.sold_out)::int as sold_out,
               (select count(*) from orders o where o.run_id = r.id
                  and o.status in ('pending_payment','open','locked','packed','in_transit','at_handover','collected','last_bite'))::int as taken
        from runs r where r.id in (${ids(runIds)})`);
      for (const x of r.rows as any[]) out.set(`bell://runs/${x.id}`, `${x.status}|${x.sold_out}|${x.taken}`);
    }
    if (orderIds.length) {
      const r = await this.db.execute(sql`
        select o.id, o.status, b.arrived_at, b.ready_sent_at, o.collected_at, o.paid_at,
               (select max(va.departed_at) from vehicle_assignments va where va.batch_kitchen_id = o.batch_kitchen_id) as departed
        from orders o join delivery_batches b on b.id = o.batch_id
        where o.id in (${ids(orderIds)})`);
      for (const x of r.rows as any[]) {
        out.set(`bell://orders/${x.id}`, [x.status, x.paid_at, x.departed, x.arrived_at, x.ready_sent_at, x.collected_at].map((v) => (v instanceof Date ? v.toISOString() : v ?? '')).join('|'));
      }
    }
    return out;
  }
}
