import { Body, Controller, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { z } from 'zod';
import { Auth, Me, Principal, Role, assertCampusAdmin } from '../common/auth';
import { DB } from '../common/tokens';
import type { Db } from '../db/client';
import { notFound } from '../common/errors';
import { parse, zDate, zPhone, zUuid } from '../common/validate';
import { AdminService } from '../services/admin.service';
import * as ledger from '../services/ledger-queries';
import { messMenuBetween } from '../services/mess-menu';
import { AiService, aiConfigured } from '../ai/ai.service';
import { campuses } from '../db/schema';
import { eq } from 'drizzle-orm';
import { addDays, istDate } from '../domain/time';

const zTime = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/);
const zLane = z.enum(['L1', 'L2', 'L3']);
const zMonth = z.string().regex(/^\d{4}-\d{2}$/);

@Controller('admin')
@Auth('campus_admin', 'college_admin')
export class AdminController {
  constructor(private admin: AdminService, private ai: AiService, @Inject(DB) private db: Db) {}

  /** College kill switch per lane (SYS-060). */
  @Patch('campuses/:id/lanes/:lane')
  lane(@Me() p: Principal, @Param('id') id: string, @Param('lane') lane: string, @Body() body: unknown) {
    return this.admin.setLane(p, parse(zUuid, id), parse(zLane, lane), parse(z.object({ enabled: z.boolean() }), body).enabled);
  }

  /** SYS-006: only Swiggy Student Rewards-verified users may order at this college. */
  @Patch('campuses/:id/student-rewards')
  studentRewards(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.admin.setStudentRewards(p, parse(zUuid, id), parse(z.object({ required: z.boolean() }), body).required);
  }

  @Get('campuses/:id/join-code') joinCode(@Me() p: Principal, @Param('id') id: string) { return this.admin.joinCode(p, parse(zUuid, id)); }
  @Post('campuses/:id/join-code/rotate') rotate(@Me() p: Principal, @Param('id') id: string) { return this.admin.rotateJoinCode(p, parse(zUuid, id)); }

  /** Ops only: move a user to this college (support cases, e.g. a student without college email). */
  @Patch('campuses/:id/members')
  member(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ phone: zPhone, moveHere: z.literal(true) }), body);
    return this.admin.updateMember(p, parse(zUuid, id), b);
  }

  @Post('campuses/:id/pickup-points')
  createPoint(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({
      name: z.string().min(2), type: z.enum(['N1_canteen_shelf', 'N2_drop_desk', 'N3_restaurant_counter', 'N4_inside_outlet']), lane: zLane,
      blockId: zUuid.optional(), kitchenId: zUuid.optional(), hasFreezer: z.boolean().optional(), womenOnly: z.boolean().optional(),
    }), body);
    return this.admin.upsertHandoverPoint(p, parse(zUuid, id), undefined, b);
  }

  @Patch('campuses/:id/pickup-points/:pointId')
  updatePoint(@Me() p: Principal, @Param('id') id: string, @Param('pointId') pointId: string, @Body() body: unknown) {
    const b = parse(z.object({ name: z.string().min(2).optional(), hasFreezer: z.boolean().optional(), womenOnly: z.boolean().optional(), active: z.boolean().optional() }), body);
    return this.admin.upsertHandoverPoint(p, parse(zUuid, id), parse(zUuid, pointId), b);
  }

  @Patch('kitchens/:id')
  kitchen(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({
      whitelisted: z.boolean().optional(), active: z.boolean().optional(), maxBatch: z.number().int().min(1).max(500).optional(),
      opensAt: zTime.optional(), closesAt: zTime.optional(), whatsappPhone: z.string().optional(), rideMinutes: z.number().int().min(0).max(60).optional(),
    }), body);
    return this.admin.updateKitchen(p, parse(zUuid, id), b);
  }

  @Post('kitchens/:id/menu-items')
  createItem(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({
      name: z.string().min(2), category: z.enum(['meal', 'snack', 'drink', 'dessert', 'grocery']), pricePaise: z.number().int().positive(),
      temperature: z.enum(['hot', 'cold', 'frozen', 'ambient']), holdMinutes: z.number().int().min(0).optional(), isLight: z.boolean().optional(),
    }), body);
    return this.admin.upsertMenuItem(p, parse(zUuid, id), undefined, b);
  }

  @Patch('kitchens/:id/menu-items/:itemId')
  updateItem(@Me() p: Principal, @Param('id') id: string, @Param('itemId') itemId: string, @Body() body: unknown) {
    const b = parse(z.object({ pricePaise: z.number().int().positive().optional(), active: z.boolean().optional(), whitelisted: z.boolean().optional(), holdMinutes: z.number().int().min(0).optional() }), body);
    return this.admin.upsertMenuItem(p, parse(zUuid, id), parse(zUuid, itemId), b);
  }

  /** The saved mess menu (default: today and the next 13 days), and whether photos can be read. */
  @Get('campuses/:id/mess-menu')
  async messMenu(@Me() p: Principal, @Param('id') id: string, @Query() q: unknown) {
    const campusId = parse(zUuid, id); assertCampusAdmin(p, campusId);
    const v = parse(z.object({ from: zDate.optional(), to: zDate.optional() }), q);
    const from = v.from ?? istDate();
    return { days: await messMenuBetween(this.db, campusId, from, v.to ?? addDays(from, 13)), canReadPhoto: aiConfigured() };
  }

  /**
   * Reads a photo of the mess notice board into a preview through Bell's MCP server
   * (see AiService). Saves nothing: the admin reviews the rows, then PUTs them below.
   */
  @Post('campuses/:id/mess-menu/read-photo')
  async readMenuPhoto(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const campusId = parse(zUuid, id);
    const b = parse(z.object({ imageBase64: z.string().min(100).max(2_900_000), mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp']) }), body);
    const campus = await this.db.query.campuses.findFirst({ where: eq(campuses.id, campusId) });
    if (!campus) throw notFound('Campus');
    return this.ai.readMessMenuPhoto(p, { id: campus.id, code: campus.code, name: campus.name }, { data: b.imageBase64, mediaType: b.mediaType });
  }

  /** Mess menu, typed in by ops or read from a photo, then reviewed. */
  @Put('campuses/:id/mess-menu')
  mess(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ days: z.array(z.object({ menuDate: zDate, meal: z.enum(['breakfast', 'lunch', 'dinner']), dishes: z.string().min(2), menuFactor: z.number().min(0.3).max(3) })).min(1).max(60) }), body);
    return this.admin.putMessMenu(p, parse(zUuid, id), b.days);
  }

  @Post('campuses/:id/calendar')
  calendar(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.admin.addCalendar(p, parse(zUuid, id), parse(z.object({ kind: z.enum(['exam', 'fest', 'holiday']), label: z.string().min(2), startDate: zDate, endDate: zDate }), body));
  }

  @Get('campuses/:id/schedules') schedules(@Me() p: Principal, @Param('id') id: string) { return this.admin.listSchedules(p, parse(zUuid, id)); }

  @Post('campuses/:id/schedules')
  createSchedule(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({
      name: z.string().min(2), lane: zLane, readyTime: zTime, readyDayOffset: z.number().int().min(0).max(1).optional(),
      lockOffsetMin: z.number().int().min(10).max(240), windowMin: z.number().int().min(5).max(240), openOffsetMin: z.number().int().min(15).max(720).optional(),
      daysOfWeek: z.array(z.number().int().min(1).max(7)).min(1), examOnly: z.boolean().optional(), womenOnly: z.boolean().optional(),
      capacity: z.number().int().min(1).max(1000), menuItemIds: z.array(zUuid).optional(),
      slotMinutes: z.number().int().min(1).max(30).nullable().optional(), slotCap: z.number().int().min(1).max(500).nullable().optional(),
    }), body);
    return this.admin.upsertSchedule(p, parse(zUuid, id), undefined, b);
  }

  @Patch('campuses/:id/schedules/:scheduleId')
  updateSchedule(@Me() p: Principal, @Param('id') id: string, @Param('scheduleId') sid: string, @Body() body: unknown) {
    const b = parse(z.object({
      capacity: z.number().int().min(1).max(1000).optional(), active: z.boolean().optional(), daysOfWeek: z.array(z.number().int().min(1).max(7)).optional(),
      lockOffsetMin: z.number().int().min(10).max(240).optional(), menuItemIds: z.array(zUuid).optional(),
      slotMinutes: z.number().int().min(1).max(30).nullable().optional(), slotCap: z.number().int().min(1).max(500).nullable().optional(),
    }), body);
    return this.admin.upsertSchedule(p, parse(zUuid, id), parse(zUuid, sid), b);
  }

  @Get('campuses/:id/runs')
  runs(@Me() p: Principal, @Param('id') id: string, @Query() q: unknown) {
    return this.admin.runsOn(p, parse(zUuid, id), parse(z.object({ date: zDate.optional() }), q).date ?? istDate());
  }

  @Put('runs/:id/menu')
  runMenu(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.admin.setRunMenu(p, parse(zUuid, id), parse(z.object({ menuItemIds: z.array(zUuid).min(1).max(12) }), body).menuItemIds);
  }

  @Post('runs/:id/cancel')
  cancel(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.admin.cancelRun(p, parse(zUuid, id), parse(z.object({ reason: z.string().min(3).max(200) }), body).reason);
  }
}

@Controller('ops')
@Auth('ops_admin')
export class OpsController {
  constructor(private admin: AdminService) {}
  /** Run every due scheduler step now. */
  @Post('tick') tick() { return this.admin.tick(); }
  /** Every college on Bell: how students join, members, orders, on-time and today's runs. Counts only. */
  @Get('colleges') colleges() { return this.admin.opsColleges(); }
}

const LEDGER_ROLES: Role[] = ['campus_admin', 'college_admin', 'kitchen_staff'];

/** Staff see bags and runs of their own campus only; anything else looks like it does not exist. */
function ownCampusOrNotFound(p: Principal, campusId: string, what: string) {
  try { assertCampusAdmin(p, campusId, LEDGER_ROLES); } catch { throw notFound(what); }
}

/** Ledger reports for the college, the canteen and ops (IF-14). */
@Controller('reports')
@Auth('campus_admin', 'college_admin', 'kitchen_staff')
export class ReportsController {
  constructor(@Inject(DB) private db: Db) {}

  @Get('campuses/:id/monthly')
  monthly(@Me() p: Principal, @Param('id') id: string, @Query() q: unknown) {
    const campusId = parse(zUuid, id); assertCampusAdmin(p, campusId);
    return ledger.monthlyCampusReport(this.db, campusId, parse(z.object({ month: zMonth.optional() }), q).month ?? istDate().slice(0, 7));
  }

  @Get('campuses/:id/waste')
  waste(@Me() p: Principal, @Param('id') id: string, @Query() q: unknown) {
    const campusId = parse(zUuid, id); assertCampusAdmin(p, campusId, ['campus_admin', 'college_admin', 'kitchen_staff']);
    return ledger.wasteReport(this.db, campusId, parse(z.object({ date: zDate.optional() }), q).date ?? istDate());
  }

  @Get('campuses/:id/kitchens/on-time')
  onTime(@Me() p: Principal, @Param('id') id: string, @Query() q: unknown) {
    const campusId = parse(zUuid, id); assertCampusAdmin(p, campusId);
    const v = parse(z.object({ from: zDate.optional(), to: zDate.optional() }), q);
    return ledger.kitchenOnTime(this.db, campusId, v.from ?? addDays(istDate(), -30), v.to ?? istDate());
  }

  @Get('campuses/:id/density')
  density(@Me() p: Principal, @Param('id') id: string, @Query() q: unknown) {
    const campusId = parse(zUuid, id); assertCampusAdmin(p, campusId);
    const v = parse(z.object({ from: zDate.optional(), to: zDate.optional() }), q);
    return ledger.density(this.db, campusId, v.from ?? addDays(istDate(), -30), v.to ?? istDate());
  }

  @Get('campuses/:id/attendant-payouts')
  payouts(@Me() p: Principal, @Param('id') id: string, @Query() q: unknown) {
    const campusId = parse(zUuid, id); assertCampusAdmin(p, campusId);
    return ledger.attendantPayouts(this.db, campusId, parse(z.object({ month: zMonth.optional() }), q).month ?? istDate().slice(0, 7));
  }

  @Get('bags/:bagCode')
  async trace(@Me() p: Principal, @Param('bagCode') code: string) {
    const t = await ledger.traceBag(this.db, parse(z.string().min(5).max(9), code));
    if (!t) throw notFound('Bag');
    ownCampusOrNotFound(p, t.order.campus_id, 'Bag');
    return t;
  }

  @Get('runs/:id')
  async run(@Me() p: Principal, @Param('id') id: string) {
    const r = await ledger.runSummary(this.db, parse(zUuid, id));
    if (!r) throw notFound('Run');
    ownCampusOrNotFound(p, r.run.campus_id, 'Run');
    return r;
  }
}
