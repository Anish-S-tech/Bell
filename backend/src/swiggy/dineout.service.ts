/**
 * Weekend outings (Swiggy use 9, backend/README.md): friends find a restaurant near the college on Swiggy Dineout,
 * see free table slots, and book in the student's own Swiggy account. Bell books free slots
 * only: a slot with a prepaid deal is shown, but the booking happens in Swiggy.
 */
import { Inject, Injectable } from '@nestjs/common';
import type { Db } from '../db/client';
import { auditLogs } from '../db/schema';
import { DB } from '../common/tokens';
import { bad } from '../common/errors';
import { SwiggyService } from './swiggy.service';

@Injectable()
export class DineoutService {
  constructor(@Inject(DB) private db: Db, private swiggy: SwiggyService) {}

  private async where(userId: string) { return this.swiggy.campusLocation(await this.swiggy.userCampus(userId)); }

  async search(userId: string, query: string) {
    const loc = await this.where(userId);
    this.swiggy.limit(userId);
    const d = await this.swiggy.call<any>(userId, 'dineout', 'search_restaurants_dineout', { query, ...loc });
    return {
      restaurants: ((d.restaurants ?? []) as any[]).slice(0, 10).map((r) => ({
        id: String(r.id), name: String(r.name ?? ''), cuisines: (r.cuisines ?? []).slice(0, 3), rating: typeof r.avgRating === 'number' ? r.avgRating : null,
        costForTwo: r.costForTwo ?? null, area: r.areaName ?? r.locality ?? null, distanceKm: typeof r.distanceKm === 'number' ? r.distanceKm : null,
      })),
    };
  }

  async slots(userId: string, restaurantId: string, date: string) {
    const loc = await this.where(userId);
    this.swiggy.limit(userId);
    const d = await this.swiggy.call<any>(userId, 'dineout', 'get_available_slots', { restaurantId, date, ...loc });
    // Today, only times at least 15 minutes away (IST), so nobody books a table in the past.
    const istNow = new Date(Date.now() + 330 * 60_000);
    const isToday = date === istNow.toISOString().slice(0, 10);
    const cutoff = istNow.getUTCHours() * 60 + istNow.getUTCMinutes() + 15;
    const later = (t: string) => {
      const m = /^(\d{1,2}):(\d{2})$/.exec(t);
      return !isToday || !m || Number(m[1]) * 60 + Number(m[2]) >= cutoff;
    };
    return {
      restaurantId, date,
      slots: ((d.slots ?? []) as any[]).filter((s) => s.available !== false).map((s) => ({
        slotId: String(s.slotId ?? s.id), time: String(s.time ?? s.slotTime ?? ''), free: s.isFree !== false && !s.dealPrice, deal: s.dealDescription ?? null,
      })).filter((s) => later(s.time)),
    };
  }

  async book(userId: string, b: { restaurantId: string; date: string; slotId: string; guests: number }) {
    this.swiggy.assertOrdering();
    // Check the slot again right before booking: free only.
    const { slots } = await this.slots(userId, b.restaurantId, b.date);
    const slot = slots.find((s) => s.slotId === b.slotId);
    if (!slot) throw bad('slot_gone', 'That time is no longer available. Pick another.');
    if (!slot.free) throw bad('slot_not_free', 'This time needs a prepaid deal. Book it in the Swiggy app.');
    const loc = await this.where(userId);
    this.swiggy.limit(userId);
    const d = await this.swiggy.call<any>(userId, 'dineout', 'book_table', { restaurantId: b.restaurantId, slotId: b.slotId, guests: b.guests, ...loc });
    const booking = { bookingId: String(d.bookingId ?? d.id ?? ''), restaurantName: d.restaurantName ?? null, date: d.date ?? b.date, time: d.time ?? slot.time, guests: Number(d.guests ?? b.guests), status: String(d.status ?? 'CONFIRMED') };
    await this.db.insert(auditLogs).values({ actorUserId: userId, action: 'swiggy_table_booked', entityType: 'user', entityId: userId, after: { swiggyBookingId: booking.bookingId, guests: booking.guests } });
    return booking;
  }
}
