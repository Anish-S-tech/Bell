import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { parse, zDate, zPhone, zUuid } from '../common/validate';
import { AuthService } from '../services/auth.service';
import { CatalogService } from '../services/catalog.service';
import { FulfilmentService } from '../services/fulfilment.service';
import { istAt, istDate } from '../domain/time';

@Controller()
export class PublicController {
  constructor(private auth: AuthService, private catalog: CatalogService, private fulfilment: FulfilmentService) {}

  @Get('health') health() { return { ok: true, service: 'swiggy-bell', at: new Date() }; }

  // ---- Login (phone OTP) ----
  @Post('auth/otp/request')
  requestOtp(@Body() body: unknown) {
    const b = parse(z.object({ phone: zPhone }), body);
    return this.auth.requestOtp(b.phone);
  }

  @Post('auth/otp/verify')
  verifyOtp(@Body() body: unknown) {
    const b = parse(z.object({ phone: zPhone, code: z.string().regex(/^\d{6}$/), name: z.string().max(60).optional() }), body);
    return this.auth.verifyOtp(b.phone, b.code, b.name);
  }

  // ---- Browse ----
  @Get('campuses') campuses() { return this.catalog.listCampuses(); }

  @Get('campuses/:id') campus(@Param('id') id: string) { return this.catalog.campusProfile(parse(zUuid, id)); }

  @Get('campuses/:id/runs')
  runs(@Param('id') id: string, @Query() q: unknown) {
    const v = parse(z.object({ date: zDate.optional(), lane: z.enum(['L1', 'L2', 'L3']).optional() }), q);
    return this.catalog.listRuns(parse(zUuid, id), v);
  }

  /** Time-snap: "I want food at 22:00" -> the nearest run with space. */
  @Get('campuses/:id/snap')
  snap(@Param('id') id: string, @Query() q: unknown) {
    const v = parse(z.object({ lane: z.enum(['L1', 'L2', 'L3']), time: z.string().regex(/^\d{2}:\d{2}$/), date: zDate.optional() }), q);
    return this.catalog.snap(parse(zUuid, id), v.lane, istAt(v.date ?? istDate(), v.time));
  }

  @Get('runs/:id') run(@Param('id') id: string) { return this.catalog.runDetail(parse(zUuid, id)); }

  /** The other batches of the same day on the same lane, to pick a time from. `?all=1` adds those already closed. */
  @Get('runs/:id/batches') batches(@Param('id') id: string, @Query('all') all?: string) { return this.catalog.batches(parse(zUuid, id), all === '1'); }

  /** Counts and top dish at a pickup point for a run. Never names. */
  @Get('runs/:id/activity')
  activity(@Param('id') id: string, @Query('pickupPointId') pointId: string) {
    return this.catalog.pointActivity(parse(zUuid, id), parse(zUuid, pointId));
  }

  @Get('pickup-points/:id/last-bite') lastBite(@Param('id') id: string) { return this.fulfilment.lastBiteShelf(parse(zUuid, id)); }
}
