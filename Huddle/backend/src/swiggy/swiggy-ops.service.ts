/**
 * Swiggy for Bell ops (doc.txt 11 and 12), on the ops person's linked Swiggy account, which acts
 * as Bell's own Swiggy account:
 *
 *  - scout: restaurants near a college (search_restaurants at the college's location), to choose
 *    which to invite as run kitchens. The invitation itself happens outside the app.
 *  - linkKitchen: record a Bell kitchen's public Swiggy restaurant id, so students see its live
 *    Swiggy prices next to the run.
 *
 * A run's batch does NOT travel as a Swiggy order placed through MCP. It rides Swiggy's fleet as
 * dispatch jobs over Bell's signed platform API (integration/dispatch.service.ts): MCP stays out
 * of the operational loop.
 */
import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { auditLogs, campuses, handoverPoints, kitchens, runs } from '../db/schema';
import { DB } from '../common/tokens';
import { bad, notFound } from '../common/errors';
import { SwiggyService } from './swiggy.service';

@Injectable()
export class SwiggyOpsService {
  constructor(@Inject(DB) private db: Db, private swiggy: SwiggyService) {}

  async scout(userId: string, b: { campusId?: string; latitude?: number; longitude?: number; query: string }) {
    const loc = b.campusId ? await this.swiggy.campusLocation(b.campusId) : b.latitude != null && b.longitude != null ? { latitude: b.latitude, longitude: b.longitude } : null;
    if (!loc) throw bad('no_location', 'Pick a college or give a location.');
    const { restaurants } = await this.swiggy.nearby(userId, loc, b.query, 12);
    const linked = b.campusId
      ? await this.db.select({ id: kitchens.id, name: kitchens.name, swiggyRestaurantId: kitchens.swiggyRestaurantId }).from(kitchens).where(and(eq(kitchens.campusId, b.campusId), eq(kitchens.active, true)))
      : [];
    return {
      location: loc,
      restaurants: restaurants.map((r) => ({ ...r, kitchenId: linked.find((k) => k.swiggyRestaurantId === r.id)?.id ?? null })),
      kitchens: linked,
    };
  }

  async linkKitchen(userId: string, kitchenId: string, swiggyRestaurantId: string | null) {
    const k = await this.db.query.kitchens.findFirst({ where: eq(kitchens.id, kitchenId) });
    if (!k) throw notFound('Kitchen');
    if (k.type === 'instamart') throw bad('not_a_restaurant', 'Instamart is not a Swiggy restaurant.');
    await this.db.transaction(async (tx) => {
      await tx.update(kitchens).set({ swiggyRestaurantId }).where(eq(kitchens.id, kitchenId));
      await tx.insert(auditLogs).values({ actorUserId: userId, action: 'kitchen_swiggy_link', entityType: 'kitchen', entityId: kitchenId, before: { swiggyRestaurantId: k.swiggyRestaurantId }, after: { swiggyRestaurantId } });
    });
    return { kitchenId, swiggyRestaurantId };
  }

  /** The run's desks, to save one as an address in Bell's Swiggy account. */
  async desks(runId: string) {
    const run = await this.db.query.runs.findFirst({ where: eq(runs.id, runId) });
    if (!run) throw notFound('Run');
    const [c] = await this.db.select({ name: campuses.name }).from(campuses).where(eq(campuses.id, run.campusId));
    const points = await this.db.select({ id: handoverPoints.id, name: handoverPoints.name }).from(handoverPoints).where(and(eq(handoverPoints.campusId, run.campusId), eq(handoverPoints.active, true)));
    return { campus: c?.name ?? null, points };
  }
}
