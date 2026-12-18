import { Body, Controller, Delete, Get, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Auth, Me, Principal } from '../common/auth';
import { parse, zDate, zUuid } from '../common/validate';
import { conflict } from '../common/errors';
import { SwiggyAuth } from '../swiggy/swiggy-auth';
import { SwiggyService } from '../swiggy/swiggy.service';
import { SwiggyCompareService } from '../swiggy/swiggy-compare.service';
import { InstamartService } from '../swiggy/instamart.service';
import { DineoutService } from '../swiggy/dineout.service';
import { SwiggyOpsService } from '../swiggy/swiggy-ops.service';
import { publicUrl } from '../mcp/oauth';

const swiggyId = z.string().min(1).max(64).regex(/^[\w.:|-]+$/);
const address = z.object({ addressId: swiggyId });
const money = z.number().int().min(0).max(10_000_000);
/** A person ticked "I understand" on the confirm screen; without it nothing is ordered. */
const confirmed = z.literal(true, { message: 'Confirm the order first.' });
const items = z.array(z.object({ menuItemId: swiggyId, quantity: z.number().int().min(1).max(10) })).min(1).max(15);

/** A person's own Swiggy account, used inside Bell's screens. See SwiggyService. */
@Controller('me/swiggy')
@Auth()
export class SwiggyController {
  constructor(private swiggy: SwiggyService, private compare: SwiggyCompareService) {}

  /** `managed`: the Swiggy account comes with the person's Swiggy session (Bell inside the Swiggy app). */
  @Get()
  async status(@Me() p: Principal) { return { ...(await this.swiggy.status(p.id)), managed: !!p.swiggyUserId }; }

  /** Starts Swiggy sign-in; the app sends the browser to `authorizeUrl`. */
  @Post('link')
  link(@Me() p: Principal, @Body() body: unknown) {
    // Inside the Swiggy app the person's Swiggy account comes with their session.
    if (p.swiggyUserId) throw conflict('swiggy_managed', 'Bell already uses the Swiggy account you are signed in with.');
    const b = parse(z.object({ returnTo: z.string().max(200).default('/account') }), body ?? {});
    return this.swiggy.link(p.id, b.returnTo);
  }

  @Delete()
  unlink(@Me() p: Principal) {
    if (p.swiggyUserId) throw conflict('swiggy_managed', 'Bell uses the Swiggy account you are signed in with. Sign out of Swiggy to stop it.');
    return this.swiggy.unlink(p.id);
  }

  @Get('addresses') addresses(@Me() p: Principal) { return this.swiggy.addresses(p.id); }

  /** Saves the person's Bell pickup point as an address in their Swiggy account. */
  @Post('addresses/desk')
  saveDesk(@Me() p: Principal, @Body() body: unknown) {
    const b = parse(z.object({ handoverPointId: zUuid.optional() }), body ?? {});
    return this.swiggy.saveDeskAddress(p.id, b.handoverPointId);
  }

  @Get('restaurants')
  nearby(@Me() p: Principal, @Query() q: unknown) {
    const v = parse(z.object({ addressId: swiggyId, q: z.string().trim().min(2).max(60) }), q);
    return this.swiggy.nearby(p.id, { addressId: v.addressId }, v.q);
  }

  @Get('restaurants/:id/menu')
  menu(@Me() p: Principal, @Param('id') id: string, @Query() q: unknown) {
    const v = parse(z.object({ addressId: swiggyId, page: z.coerce.number().int().min(1).max(20).default(1) }), q);
    return this.swiggy.menu(p.id, parse(swiggyId, id), v.addressId, v.page);
  }

  @Get('restaurants/:id/coupons')
  coupons(@Me() p: Principal, @Param('id') id: string, @Query() q: unknown) {
    return this.swiggy.coupons(p.id, parse(swiggyId, id), parse(address, q).addressId);
  }

  /** Dishes across Swiggy by name. */
  @Get('dishes')
  dishes(@Me() p: Principal, @Query() q: unknown) {
    const v = parse(z.object({ addressId: swiggyId, q: z.string().trim().min(2).max(60), veg: z.enum(['1']).optional() }), q);
    return this.swiggy.searchDishes(p.id, v.addressId, v.q, { vegOnly: !!v.veg }).then((dishes) => ({ dishes }));
  }

  /** A run's dishes with the same dishes' live Swiggy prices. */
  @Get('compare/:runId')
  compareRun(@Me() p: Principal, @Param('runId') runId: string, @Query() q: unknown) {
    return this.compare.compareRun(p.id, parse(zUuid, runId), parse(address, q).addressId);
  }

  /** "Bell saves you ₹X": the student's Bell cart against Swiggy's real bill for the same dishes. */
  @Post('savings')
  savings(@Me() p: Principal, @Body() body: unknown) {
    const b = parse(z.object({ runId: zUuid, addressId: swiggyId, handoverPointId: zUuid.optional(), items: z.array(z.object({ menuItemId: zUuid, quantity: z.number().int().min(1).max(10) })).min(1).max(15) }), body);
    return this.compare.savings(p.id, b);
  }

  /** Dishes the student has ordered on Swiggy before that are on this run. Read once, kept nowhere. */
  @Get('usual/:runId')
  usual(@Me() p: Principal, @Param('runId') runId: string) { return this.swiggy.usual(p.id, parse(zUuid, runId)); }

  @Get('cart')
  cart(@Me() p: Principal, @Query() q: unknown) { return this.swiggy.cart(p.id, parse(address, q).addressId); }

  /** Fills the person's Swiggy cart. Never places an order by itself. */
  @Post('cart')
  fill(@Me() p: Principal, @Body() body: unknown) {
    const b = parse(z.object({ addressId: swiggyId, restaurantId: swiggyId, restaurantName: z.string().max(120).optional(), items, replace: z.boolean().optional() }), body);
    return this.swiggy.fillCart(p.id, b);
  }

  @Post('cart/coupon')
  applyCoupon(@Me() p: Principal, @Body() body: unknown) {
    const b = parse(z.object({ addressId: swiggyId, code: z.string().trim().min(2).max(30).regex(/^[\w-]+$/) }), body);
    return this.swiggy.applyCoupon(p.id, b.addressId, b.code);
  }

  @Get('payment-options')
  paymentOptions(@Me() p: Principal, @Query() q: unknown) {
    const v = parse(z.object({ addressId: swiggyId, store: z.enum(['food', 'im']).default('food') }), q);
    this.swiggy.assertOrdering();
    return this.swiggy.paymentOptions(p.id, v.store, v.addressId);
  }

  /** Backup order from the Swiggy cart, after the student confirmed Swiggy's exact total. */
  @Post('orders')
  placeOrder(@Me() p: Principal, @Body() body: unknown) {
    const b = parse(z.object({ addressId: swiggyId, paymentMethod: z.string().min(1).max(40), expectedToPayPaise: money, confirm: confirmed }), body);
    this.swiggy.assertOrdering();
    return this.swiggy.placeFoodOrder(p.id, b);
  }

  @Get('orders') orders(@Me() p: Principal) { return this.swiggy.activeOrders(p.id); }

  @Get('orders/:id') track(@Me() p: Principal, @Param('id') id: string) { return this.swiggy.track(p.id, parse(swiggyId, id)); }

  /** After a UPI payment in Swiggy's page: checks it and confirms the order. */
  @Post('orders/:id/payment')
  payment(@Me() p: Principal, @Param('id') id: string, @Query() q: unknown) {
    const v = parse(z.object({ store: z.enum(['food', 'im']).default('food') }), q ?? {});
    return this.swiggy.paymentStatus(p.id, v.store, parse(swiggyId, id));
  }
}

/** Instamart top-ups in the student's own Swiggy account. */
@Controller('me/swiggy/instamart')
@Auth()
export class InstamartController {
  constructor(private im: InstamartService) {}

  @Get('products')
  search(@Me() p: Principal, @Query() q: unknown) {
    const v = parse(z.object({ addressId: swiggyId, q: z.string().trim().min(2).max(60).optional() }), q);
    return v.q ? this.im.search(p.id, v.addressId, v.q) : this.im.goTo(p.id, v.addressId);
  }
  @Get('cart') cart(@Me() p: Principal, @Query() q: unknown) { return this.im.cart(p.id, parse(address, q).addressId); }
  @Put('cart')
  update(@Me() p: Principal, @Body() body: unknown) {
    const b = parse(z.object({ addressId: swiggyId, items: z.array(z.object({ spinId: swiggyId, quantity: z.number().int().min(0).max(10) })).min(1).max(20) }), body);
    return this.im.update(p.id, b.addressId, b.items);
  }
  @Post('checkout')
  checkout(@Me() p: Principal, @Body() body: unknown) {
    const b = parse(z.object({ addressId: swiggyId, paymentMethod: z.string().min(1).max(40), expectedToPayPaise: money, confirm: confirmed }), body);
    return this.im.checkout(p.id, b);
  }
  @Get('orders') orders(@Me() p: Principal) { return this.im.orders(p.id); }
  @Get('orders/:id') track(@Me() p: Principal, @Param('id') id: string) { return this.im.track(p.id, parse(swiggyId, id)); }
}

/** Dineout table booking for weekend outings, near the student's college. Free slots only. */
@Controller('me/swiggy/dineout')
@Auth()
export class DineoutController {
  constructor(private dineout: DineoutService) {}

  @Get('restaurants')
  search(@Me() p: Principal, @Query() q: unknown) {
    return this.dineout.search(p.id, parse(z.object({ q: z.string().trim().min(2).max(60) }), q).q);
  }
  @Get('restaurants/:id/slots')
  slots(@Me() p: Principal, @Param('id') id: string, @Query() q: unknown) {
    return this.dineout.slots(p.id, parse(swiggyId, id), parse(z.object({ date: zDate }), q).date);
  }
  @Post('bookings')
  book(@Me() p: Principal, @Body() body: unknown) {
    const b = parse(z.object({ restaurantId: swiggyId, date: zDate, slotId: swiggyId, guests: z.number().int().min(1).max(12), confirm: confirmed }), body);
    return this.dineout.book(p.id, b);
  }
}

/** Swiggy for Bell ops, on the ops person's linked Swiggy account (Bell's own). */
@Controller('ops/swiggy')
@Auth('ops_admin')
export class SwiggyOpsController {
  constructor(private ops: SwiggyOpsService, private swiggy: SwiggyService) {}

  /** Restaurants near a college, to choose run kitchens. */
  @Get('scout')
  scout(@Me() p: Principal, @Query() q: unknown) {
    const v = parse(z.object({ campusId: zUuid.optional(), lat: z.coerce.number().min(-90).max(90).optional(), lng: z.coerce.number().min(-180).max(180).optional(), q: z.string().trim().min(2).max(60) }), q);
    return this.ops.scout(p.id, { campusId: v.campusId, latitude: v.lat, longitude: v.lng, query: v.q });
  }

  @Put('kitchens/:id')
  link(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ swiggyRestaurantId: swiggyId.nullable() }), body);
    return this.ops.linkKitchen(p.id, parse(zUuid, id), b.swiggyRestaurantId);
  }

  @Get('runs/:id/desks') desks(@Param('id') id: string) { return this.ops.desks(parse(zUuid, id)); }

  @Get('runs/:id/batch')
  preview(@Me() p: Principal, @Param('id') id: string, @Query() q: unknown) {
    return this.ops.batchPreview(p.id, parse(zUuid, id), parse(address, q).addressId);
  }

  @Post('runs/:id/batch/cart')
  cart(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ kitchenId: zUuid, addressId: swiggyId, replace: z.boolean().optional() }), body);
    return this.ops.batchCart(p.id, { runId: parse(zUuid, id), ...b });
  }

  @Post('runs/:id/batch/order')
  order(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ kitchenId: zUuid, addressId: swiggyId, paymentMethod: z.string().min(1).max(40), expectedToPayPaise: money, confirm: confirmed }), body);
    return this.ops.batchPlace(p.id, { runId: parse(zUuid, id), ...b });
  }
}

/** Swiggy's OAuth redirect lands here (no Bell token: the signed `state` says who it is for). */
@Controller('swiggy')
export class SwiggyCallbackController {
  constructor(private auth: SwiggyAuth) {}

  @Get('callback')
  async callback(@Query() q: Record<string, string>, @Res() res: Response) {
    const to = await this.auth.finishLink({ code: q.code, state: q.state, error: q.error });
    // Back into Bell's web app (same origin as the API unless WEB_URL says otherwise).
    res.redirect(302, new URL(to, process.env.WEB_URL || publicUrl()).href);
  }
}
