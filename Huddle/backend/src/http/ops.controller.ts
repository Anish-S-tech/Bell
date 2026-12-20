import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Auth, Me, Principal } from '../common/auth';
import { parse, zDate, zUuid } from '../common/validate';
import { FulfilmentService } from '../services/fulfilment.service';
import { istDate } from '../domain/time';

const dateQ = (q: unknown) => parse(z.object({ date: zDate.optional() }), q).date ?? istDate();

@Controller('kitchen')
@Auth('kitchen_staff')
export class KitchenController {
  constructor(private f: FulfilmentService) {}

  /** Today's run sheets (IF-03). */
  @Get('run-sheets') sheets(@Me() p: Principal, @Query() q: unknown) { return this.f.kitchenSheets(p, dateQ(q)); }

  /** The day at a glance: every batch coming, what is paid for and what usually comes, and takings. */
  @Get('day') day(@Me() p: Principal, @Query() q: unknown) { return this.f.kitchenDay(p, dateQ(q)); }

  /** Today's run menus for my dishes, with sold-out switches. */
  @Get('menus') menus(@Me() p: Principal, @Query() q: unknown) { return this.f.kitchenMenus(p, dateQ(q)); }

  /** "Sold out" for one dish on one run: it stays on the menu, greyed out, and cannot be ordered. */
  @Patch('runs/:runId/items/:itemId')
  soldOut(@Me() p: Principal, @Param('runId') runId: string, @Param('itemId') itemId: string, @Body() body: unknown) {
    return this.f.setSoldOut(p, parse(zUuid, runId), parse(zUuid, itemId), parse(z.object({ soldOut: z.boolean() }), body).soldOut);
  }

  /** Packed and sealed: each order in the restaurant's own packaging, bag code on its sticker. */
  @Post('batches/:id/pack')
  pack(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ bagCodes: z.array(z.string()).optional() }), body ?? {});
    return this.f.pack(p, parse(zUuid, id), b);
  }
}

@Controller('rider')
@Auth('rider')
export class RiderController {
  constructor(private f: FulfilmentService) {}

  @Get('assignments') list(@Me() p: Principal, @Query() q: unknown) { return this.f.riderAssignments(p, dateQ(q)); }
  @Post('assignments/:id/pickup') pickup(@Me() p: Principal, @Param('id') id: string) { return this.f.pickup(p, parse(zUuid, id)); }
  /** Bags dropped at the desk, with the photo the partner took (Swiggy's delivery app does this on the fleet). */
  @Post('assignments/:id/delivered')
  delivered(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ photoUrl: z.string().url().max(2000).optional() }), body ?? {});
    return this.f.riderDelivered(p, parse(zUuid, id), b.photoUrl);
  }
  @Post('assignments/:id/leave-desk') leave(@Me() p: Principal, @Param('id') id: string) { return this.f.leaveDesk(p, parse(zUuid, id)); }
}

@Controller('desk')
@Auth('attendant')
export class DeskController {
  constructor(private f: FulfilmentService) {}

  @Get('batches') list(@Me() p: Principal, @Query() q: unknown) { return this.f.deskBatches(p, dateQ(q)); }
  @Get('batches/:id/bags') bags(@Me() p: Principal, @Param('id') id: string) { return this.f.deskBags(p, parse(zUuid, id)); }

  /** The desk confirms a drop (when the partner's app could not). No probe: food age is checked from the Ledger. */
  @Post('batches/:id/arrival')
  arrival(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ vehicleAssignmentId: zUuid, photoUrl: z.string().url().max(2000).optional() }), body);
    return this.f.deskArrival(p, parse(zUuid, id), b);
  }
}
