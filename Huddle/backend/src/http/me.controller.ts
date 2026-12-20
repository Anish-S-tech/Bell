import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Auth, Me, Principal } from '../common/auth';
import { parse, zUuid } from '../common/validate';
import { AccountService } from '../services/account.service';
import { FulfilmentService } from '../services/fulfilment.service';
import { OrdersService } from '../services/orders.service';
import { PaymentsService } from '../services/payments.service';
import { SchedulerService } from '../services/scheduler.service';
import { ShareService } from '../services/share.service';
import { SuggestService } from '../services/suggest';

const orderBody = z.object({
  runId: zUuid,
  handoverPointId: zUuid.optional(),
  shareLinkCode: z.string().min(6).max(12).optional(),
  items: z.array(z.object({ menuItemId: zUuid, quantity: z.number().int().min(1).max(10) })).min(1).max(15),
  useCredits: z.boolean().optional(),
  /** Canteen pickup slot (SYS-056); omitted, the earliest with space. */
  slotAt: z.string().datetime().optional(),
});

@Controller()
@Auth()
export class MeController {
  constructor(
    private account: AccountService, private ordersSvc: OrdersService, private share: ShareService,
    private fulfilment: FulfilmentService, private payments: PaymentsService, private suggestSvc: SuggestService, private scheduler: SchedulerService,
  ) {}

  /** "Ask Bell": dishes on runs the student can still order, read from plain words. No AI model. */
  @Get('me/suggest')
  suggest(@Me() p: Principal, @Query() q: unknown) {
    return this.suggestSvc.suggest(p.id, parse(z.object({ q: z.string().trim().min(2).max(200) }), q).q);
  }

  // ---- Account ----
  @Get('me') me(@Me() p: Principal) { return this.account.me(p.id); }

  @Patch('me')
  update(@Me() p: Principal, @Body() body: unknown) {
    const b = parse(z.object({
      name: z.string().min(1).max(60).optional(), type: z.enum(['student', 'staff']).nullable().optional(),
      campusId: zUuid.optional(), joinCode: z.string().max(40).optional(), defaultHandoverPointId: zUuid.optional(), pushToken: z.string().max(500).optional(),
    }), body);
    return this.account.update(p.id, b);
  }

  /** Joining a college by its email: send a 6-digit code to the college address. */
  @Post('me/college/email')
  sendCollegeEmail(@Me() p: Principal, @Body() body: unknown) {
    const b = parse(z.object({ campusId: zUuid, email: z.string().min(3).max(254), consent: z.boolean() }), body);
    return this.account.sendCollegeEmail(p.id, b);
  }

  /** Check the emailed code; the user then belongs to that college until 30 June. */
  @Post('me/college/verify')
  verifyCollegeEmail(@Me() p: Principal, @Body() body: unknown) {
    const b = parse(z.object({
      campusId: zUuid, email: z.string().min(3).max(254), code: z.string().regex(/^\s*\d{6}\s*$/, 'Enter the 6-digit code'),
      defaultHandoverPointId: zUuid.optional(), name: z.string().min(1).max(60).optional(), type: z.enum(['student', 'staff']).nullable().optional(),
    }), body);
    return this.account.verifyCollegeEmail(p.id, b);
  }

  @Get('me/credits') credits(@Me() p: Principal) { return this.account.credits(p.id); }
  @Get('me/savings') savings(@Me() p: Principal) { return this.account.savings(p.id); }
  /** The dishes this student orders most, and the college's most ordered. */
  @Get('me/taste') taste(@Me() p: Principal) { return this.account.taste(p.id); }
  @Get('me/notifications') notifications(@Me() p: Principal) { return this.account.notifications(p.id); }

  // ---- Orders ----
  @Post('orders/quote') quote(@Me() p: Principal, @Body() body: unknown) { return this.ordersSvc.quote(p.id, parse(orderBody, body)); }
  @Post('orders') create(@Me() p: Principal, @Body() body: unknown) { return this.ordersSvc.create(p.id, parse(orderBody, body)); }
  @Get('me/orders') list(@Me() p: Principal) { return this.ordersSvc.listMine(p.id); }
  @Get('me/orders/:id') get(@Me() p: Principal, @Param('id') id: string) { return this.ordersSvc.orderView(parse(zUuid, id), p.id); }

  /** Cancel before the run's cut-off: full refund, credits returned. */
  @Post('me/orders/:id/cancel') cancel(@Me() p: Principal, @Param('id') id: string) { return this.ordersSvc.cancel(p.id, parse(zUuid, id)); }

  /** One-time code for a friend to collect your bag. */
  @Post('me/orders/:id/delegate') delegate(@Me() p: Principal, @Param('id') id: string) { return this.ordersSvc.issueDelegateCode(p.id, parse(zUuid, id)); }

  /** L3 outside pickup: "leaving now". */
  @Post('me/orders/:id/leaving-now')
  leaving(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ travelMode: z.enum(['walk', 'bike']) }), body);
    return this.ordersSvc.leavingNow(p.id, parse(zUuid, id), b.travelMode);
  }

  @Post('runs/:id/waitlist') waitlist(@Me() p: Principal, @Param('id') id: string) { return this.ordersSvc.joinWaitlist(p.id, parse(zUuid, id)); }

  // ---- Bell Share ----
  @Post('share-links')
  createLink(@Me() p: Principal, @Body() body: unknown) {
    return this.share.create(p.id, parse(z.object({ runId: zUuid, kitchenId: zUuid, handoverPointId: zUuid, ownBike: z.boolean().optional() }), body));
  }

  /** The host sends the group's own bike, once it is full enough to have one. */
  @Post('share-links/:code/send') sendGroup(@Me() p: Principal, @Param('code') code: string) { return this.scheduler.sendGroup(p.id, code); }

  /** The host gives up the own bike: everyone's bags ride with the hostel's batch instead. */
  @Post('share-links/:code/merge') mergeGroup(@Me() p: Principal, @Param('code') code: string) { return this.scheduler.mergeGroup(p.id, code); }

  @Get('share-links/:code') viewLink(@Me() p: Principal, @Param('code') code: string) { return this.share.view(code, p.id); }

  // ---- Collection: scan the bag's QR ----
  @Post('collect')
  collect(@Me() p: Principal, @Body() body: unknown) {
    const b = parse(z.object({ bagCode: z.string().min(5).max(9), delegateCode: z.string().regex(/^\d{6}$/).optional() }), body);
    return this.fulfilment.collect(p.id, b.bagCode, b.delegateCode);
  }

  /** Collect several bags in one go: your own, and friends' bags with each friend's delegate code. */
  @Post('collect/group')
  collectGroup(@Me() p: Principal, @Body() body: unknown) {
    const b = parse(z.object({ bags: z.array(z.object({ bagCode: z.string().min(5).max(9), delegateCode: z.string().regex(/^\d{6}$/).optional() })).min(1).max(30) }), body);
    return this.fulfilment.collectMany(p.id, b.bags);
  }

  @Post('last-bite/:id/buy') buyLastBite(@Me() p: Principal, @Param('id') id: string) { return this.payments.buyLastBite(p.id, parse(zUuid, id)); }
}
