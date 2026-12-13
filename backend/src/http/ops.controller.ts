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

  /** Today's run menus for my dishes, with sold-out switches. */
  @Get('menus') menus(@Me() p: Principal, @Query() q: unknown) { return this.f.kitchenMenus(p, dateQ(q)); }

  /** "Sold out" for one dish on one run: it stays on the menu, greyed out, and cannot be ordered. */
  @Patch('runs/:runId/items/:itemId')
  soldOut(@Me() p: Principal, @Param('runId') runId: string, @Param('itemId') itemId: string, @Body() body: unknown) {
    return this.f.setSoldOut(p, parse(zUuid, runId), parse(zUuid, itemId), parse(z.object({ soldOut: z.boolean() }), body).soldOut);
  }

  /** Pack and seal: hot crates and cold boxes for this drop point. */
  @Post('batches/:id/pack')
  pack(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ hotContainerCodes: z.array(z.string()).optional(), coldContainerCodes: z.array(z.string()).optional(), bagCodes: z.array(z.string()).optional() }), body ?? {});
    return this.f.pack(p, parse(zUuid, id), b);
  }
}

@Controller('rider')
@Auth('rider')
export class RiderController {
  constructor(private f: FulfilmentService) {}

  @Get('assignments') list(@Me() p: Principal, @Query() q: unknown) { return this.f.riderAssignments(p, dateQ(q)); }
  @Post('assignments/:id/pickup') pickup(@Me() p: Principal, @Param('id') id: string) { return this.f.pickup(p, parse(zUuid, id)); }
  @Post('assignments/:id/leave-desk') leave(@Me() p: Principal, @Param('id') id: string) { return this.f.leaveDesk(p, parse(zUuid, id)); }
}

@Controller('desk')
@Auth('attendant')
export class DeskController {
  constructor(private f: FulfilmentService) {}

  @Get('batches') list(@Me() p: Principal, @Query() q: unknown) { return this.f.deskBatches(p, dateQ(q)); }
  @Get('batches/:id/bags') bags(@Me() p: Principal, @Param('id') id: string) { return this.f.deskBags(p, parse(zUuid, id)); }

  /** One desk scan on arrival, with one probe reading per container. */
  @Post('batches/:id/arrival')
  arrival(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({
      vehicleAssignmentId: zUuid,
      probes: z.array(z.object({ containerCode: z.string(), temperatureC: z.number().min(-30).max(110) })),
    }), body);
    return this.f.deskArrival(p, parse(zUuid, id), b);
  }
}
