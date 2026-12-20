/**
 * Weekend outings (doc.txt 9): friends find a restaurant near the college on Swiggy Dineout,
 * see free table slots, and book in the student's own Swiggy account. Bell books free slots
 * only: a slot with a prepaid deal is shown, but the booking happens in Swiggy.
 */
import { Inject, Injectable } from '@nestjs/common';
import type { Db } from '../db/client';
import { auditLogs } from '../db/schema';
import { DB } from '../common/tokens';
import { bad, conflict } from '../common/errors';
import { SwiggyService } from './swiggy.service';
import { SwiggyNoAnswer } from './swiggy-mcp';
import { dineoutRestaurant, dineoutSlots } from './views';

@Injectable()
export class DineoutService {
  /** People with a booking on its way. Swiggy does not de-duplicate bookings. */
  private booking = new Set<string>();

  constructor(@Inject(DB) private db: Db, private swiggy: SwiggyService) {}

  private async where(userId: string) { return this.swiggy.campusLocation(await this.swiggy.userCampus(userId)); }

  async search(userId: string, query: string) {
    const loc = await this.where(userId);
    this.swiggy.limit(userId);
    const d = await this.swiggy.call<any>(userId, 'dineout', 'search_restaurants_dineout', { query, ...loc });
    return { restaurants: ((d.restaurants ?? []) as any[]).slice(0, 10).map(dineoutRestaurant) };
  }

  private async table(userId: string, restaurantId: string, date: string) {
    const loc = await this.where(userId);
    this.swiggy.limit(userId);
    return { loc, slots: dineoutSlots(await this.swiggy.call(userId, 'dineout', 'get_available_slots', { restaurantId, date, ...loc }), date) };
  }
  async slots(userId: string, restaurantId: string, date: string) {
    const { slots } = await this.table(userId, restaurantId, date);
    return { restaurantId, date, slots: slots.map(({ booking: _b, ...s }) => s) };
  }

  async book(userId: string, b: { restaurantId: string; date: string; slotId: string; guests: number }) {
    this.swiggy.assertOrdering();
    if (this.booking.has(userId)) throw conflict('swiggy_placing', 'Your booking is already on its way to Swiggy.');
    this.booking.add(userId);
    try {
      // Look at the slot again right before booking: free only.
      const { loc, slots } = await this.table(userId, b.restaurantId, b.date);
      const slot = slots.find((s) => s.slotId === b.slotId);
      if (!slot) throw bad('slot_gone', 'That time is no longer available. Pick another.');
      if (!slot.booking) throw bad('slot_not_free', 'This time needs a prepaid deal. Book it in the Swiggy app.');
      this.swiggy.limit(userId);
      const d = await this.swiggy.call<any>(userId, 'dineout', 'book_table', { restaurantId: b.restaurantId, ...slot.booking, guestCount: b.guests, ...loc })
        .catch((e) => { throw e instanceof SwiggyNoAnswer ? this.unsure() : e; });
      if (!d.orderId) throw this.unsure();
      const booking = { bookingId: String(d.orderId), restaurantName: (d.restaurantName ?? null) as string | null, date: b.date, time: String(d.reservationTime ?? slot.time), guests: Number(d.guestCount ?? b.guests), status: String(d.status ?? '') };
      await this.db.insert(auditLogs).values({ actorUserId: userId, action: 'swiggy_table_booked', entityType: 'user', entityId: userId, after: { swiggyBookingId: booking.bookingId, guests: booking.guests } });
      return booking;
    } finally { this.booking.delete(userId); }
  }
  /** Swiggy has no list of bookings to check, so the person has to look. */
  private unsure() { return conflict('swiggy_outcome_unknown', 'Swiggy did not say whether the table was booked. Check your Dineout bookings in the Swiggy app before trying again.'); }
}
