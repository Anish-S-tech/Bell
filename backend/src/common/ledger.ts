import type { Tx } from '../db/client';
import { scanEvents } from '../db/schema';

export type ScanType =
  | 'order_paid' | 'order_locked' | 'host_perk_refund' | 'sheet_sent' | 'package_packed' | 'container_sealed'
  | 'kitchen_late' | 'picked_up' | 'desk_arrival' | 'probe' | 'container_opened' | 'ready_sent'
  | 'collected' | 'last_bite_listed' | 'last_bite_sold' | 'leaving_now' | 'run_cancelled' | 'rider_left_desk'
  | 'order_cancelled' | 'item_sold_out';

export interface ScanInput {
  type: ScanType;
  at: Date;
  actorUserId?: string | null;
  runId?: string | null;
  orderId?: string | null;
  packageId?: string | null;
  batchKitchenId?: string | null;
  containerLoadId?: string | null;
  handoverPointId?: string | null;
  meta?: Record<string, unknown>;
}

/** Writes one Ledger record (SS-8). Every custody change goes through here. */
export async function recordScan(tx: Tx, s: ScanInput) {
  await tx.insert(scanEvents).values({
    type: s.type, occurredAt: s.at, actorUserId: s.actorUserId ?? null, runId: s.runId ?? null,
    orderId: s.orderId ?? null, packageId: s.packageId ?? null, batchKitchenId: s.batchKitchenId ?? null,
    containerLoadId: s.containerLoadId ?? null, handoverPointId: s.handoverPointId ?? null, meta: s.meta ?? null,
  });
}

export async function recordScans(tx: Tx, list: ScanInput[]) {
  if (!list.length) return;
  for (let i = 0; i < list.length; i += 500) {
    await tx.insert(scanEvents).values(list.slice(i, i + 500).map((s) => ({
      type: s.type, occurredAt: s.at, actorUserId: s.actorUserId ?? null, runId: s.runId ?? null,
      orderId: s.orderId ?? null, packageId: s.packageId ?? null, batchKitchenId: s.batchKitchenId ?? null,
      containerLoadId: s.containerLoadId ?? null, handoverPointId: s.handoverPointId ?? null, meta: s.meta ?? null,
    })));
  }
}
