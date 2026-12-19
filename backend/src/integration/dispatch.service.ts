/**
 * Bell's batches on Swiggy's existing delivery fleet (lean build: no Bell riders, no Bell kit).
 *
 * At lock (T-75) the scheduler splits each kitchen's bags into bike jobs of at most 8. This
 * service asks Swiggy's dispatch for each job once, the same signed way as every other platform
 * call, and turns Swiggy's job events back into Ledger scans:
 *
 *   Bell -> Swiggy   POST {SWIGGY_PLATFORM_URL}/bell/v1/dispatch-jobs     one pickup, one drop, N sealed bags
 *   Swiggy -> Bell   POST /integration/v1/dispatch-events                 assigned | picked_up | delivered | cancelled
 *
 * Swiggy's delivery app already does pickup confirmation and photo proof of drop, so nothing new
 * is needed on the rider's side. Without SWIGGY_PLATFORM_URL (development) the request is logged
 * and the seeded riders in the partner console play the fleet.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client';
import { batchKitchens, deliveryBatches, handoverPoints, kitchens, paymentWebhookEvents, runs, vehicleAssignments } from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { bad, notFound } from '../common/errors';
import { recordScan } from '../common/ledger';
import { addMin } from '../domain/time';
import { FulfilmentService } from '../services/fulfilment.service';
import { PlatformClient } from './platform';

export interface DispatchEvent {
  eventId: string;
  type: 'job.assigned' | 'job.picked_up' | 'job.location' | 'job.delivered' | 'job.cancelled';
  /** Bell's id for the job (vehicle_assignments.id), sent with the request. */
  bellJobId: string;
  dispatchRef?: string;
  /** Delivery partner's first name, shown to students ("Murugan picked up your bag"). */
  riderName?: string;
  /** Photo proof of drop from Swiggy's delivery app. */
  photoUrl?: string;
  /** job.location: the partner's live position while riding to the desk. */
  lat?: number;
  lng?: number;
}

@Injectable()
export class DispatchService {
  private log = new Logger('SwiggyDispatch');

  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    private platform: PlatformClient,
    private fulfilment: FulfilmentService,
  ) {}

  /** Jobs booked at lock that Swiggy has not been asked for yet. */
  async requestJobs(limit = 50): Promise<number> {
    const rows = await this.db.select({ va: vehicleAssignments, run: runs, kitchen: kitchens, point: handoverPoints, bk: batchKitchens })
      .from(vehicleAssignments)
      .innerJoin(batchKitchens, eq(batchKitchens.id, vehicleAssignments.batchKitchenId))
      .innerJoin(deliveryBatches, eq(deliveryBatches.id, batchKitchens.batchId))
      .innerJoin(runs, eq(runs.id, deliveryBatches.runId))
      .innerJoin(kitchens, eq(kitchens.id, batchKitchens.kitchenId))
      .innerJoin(handoverPoints, eq(handoverPoints.id, deliveryBatches.handoverPointId))
      .where(and(isNull(vehicleAssignments.dispatchSentAt), isNull(vehicleAssignments.departedAt)))
      .limit(limit);
    if (!rows.length) return 0;
    const res = await this.platform.post<{ jobs?: { bellJobId: string; dispatchRef: string }[] }>('/bell/v1/dispatch-jobs', {
      jobs: rows.map((r) => ({
        bellJobId: r.va.id,
        vehicle: 'bike',
        // Pickup at T-25 from one kitchen; drop by T-10 at one desk the college listed.
        pickup: { name: r.kitchen.name, swiggyRestaurantId: r.kitchen.swiggyRestaurantId, lat: r.kitchen.lat ? Number(r.kitchen.lat) : null, lng: r.kitchen.lng ? Number(r.kitchen.lng) : null, readyAt: r.run.packBy },
        drop: {
          name: r.point.name, lat: r.point.lat ? Number(r.point.lat) : null, lng: r.point.lng ? Number(r.point.lng) : null,
          by: addMin(r.run.readyAt, -10), instructions: 'Hand all bags to the desk. Do not go beyond the desk. Take a photo of the bags at the desk.',
        },
        bags: r.va.bagCodes.length ? r.va.bagCodes : undefined,
        bagCount: r.va.orderCount,
        run: r.run.name,
      })),
    });
    const now = this.clock.now();
    const refs = new Map((res?.jobs ?? []).map((j) => [j.bellJobId, j.dispatchRef]));
    for (const r of rows) {
      await this.db.update(vehicleAssignments).set({ dispatchSentAt: now, dispatchRef: refs.get(r.va.id) ?? r.va.dispatchRef })
        .where(eq(vehicleAssignments.id, r.va.id));
      await this.db.transaction((tx) => recordScan(tx, { type: 'dispatch_requested', at: now, runId: r.run.id, batchKitchenId: r.bk.id, meta: { assignmentId: r.va.id, bags: r.va.orderCount, dispatchRef: refs.get(r.va.id) ?? null } }));
    }
    return rows.length;
  }

  /** Scheduler step: a Swiggy outage never stops the rest of the tick; jobs are retried next tick. */
  async tick(): Promise<number> {
    try { return await this.requestJobs(); } catch (e) { this.log.warn(`Dispatch request failed, retrying next tick: ${(e as Error).message}`); return 0; }
  }

  /** Swiggy's job events. Idempotent per eventId. */
  async event(e: DispatchEvent) {
    const [fresh] = await this.db.insert(paymentWebhookEvents)
      .values({ provider: 'swiggy_dispatch', eventId: e.eventId, eventType: e.type, payload: e as unknown as Record<string, unknown> })
      .onConflictDoNothing().returning();
    if (!fresh) return { duplicate: true };
    const va = await this.db.query.vehicleAssignments.findFirst({ where: eq(vehicleAssignments.id, e.bellJobId) });
    if (!va) throw notFound('Dispatch job');
    const now = this.clock.now();
    const bk = await this.db.query.batchKitchens.findFirst({ where: eq(batchKitchens.id, va.batchKitchenId) });
    const batch = await this.db.query.deliveryBatches.findFirst({ where: eq(deliveryBatches.id, bk!.batchId) });
    let result: unknown;
    switch (e.type) {
      case 'job.assigned':
        await this.db.update(vehicleAssignments).set({ riderName: e.riderName ?? va.riderName, dispatchRef: e.dispatchRef ?? va.dispatchRef }).where(eq(vehicleAssignments.id, va.id));
        await this.db.transaction((tx) => recordScan(tx, { type: 'dispatch_assigned', at: now, runId: batch!.runId, batchKitchenId: va.batchKitchenId, meta: { assignmentId: va.id, riderName: e.riderName ?? null } }));
        result = { assigned: true };
        break;
      case 'job.picked_up':
        result = await this.fulfilment.markPickedUp({ id: null }, va.id, e.riderName);
        break;
      case 'job.location':
        // Live position while the partner rides; ignored once the bags are at the desk.
        if (e.lat === undefined || e.lng === undefined) throw bad('bad_location', 'job.location needs lat and lng');
        if (!va.arrivedAt) await this.db.update(vehicleAssignments).set({ riderLat: String(e.lat), riderLng: String(e.lng), riderLocatedAt: now }).where(eq(vehicleAssignments.id, va.id));
        result = { located: !va.arrivedAt };
        break;
      case 'job.delivered':
        result = await this.fulfilment.markDelivered({ id: null }, va.id, e.photoUrl);
        break;
      case 'job.cancelled':
        // Swiggy could not find a partner: ask again on the next tick. The late-kitchen rule and
        // the T+30 refund still protect the student if no one comes.
        if (!va.departedAt) {
          await this.db.update(vehicleAssignments).set({ dispatchSentAt: null, dispatchRef: null, riderName: null }).where(eq(vehicleAssignments.id, va.id));
        }
        await this.db.transaction((tx) => recordScan(tx, { type: 'dispatch_cancelled', at: now, runId: batch!.runId, batchKitchenId: va.batchKitchenId, meta: { assignmentId: va.id } }));
        result = { requeued: !va.departedAt };
        break;
    }
    await this.db.update(paymentWebhookEvents).set({ processedAt: now, status: 'processed' }).where(eq(paymentWebhookEvents.id, fresh.id));
    return { duplicate: false, ...(result as object) };
  }
}
