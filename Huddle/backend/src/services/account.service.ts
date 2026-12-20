import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { auditLogs, campuses, creditEntries, emailCodes, handoverPoints, joinCodeFailures, notifications, orderItems, orders, runs, staffRoles, users } from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { bad, forbidden, notFound, tooMany } from '../common/errors';
import { EmailService } from '../common/email';
import { NotifyService } from './notify.service';
import { addMin, istAt, istDate } from '../domain/time';
import { digits, hashSecret, secretMatches } from '../domain/codes';
import { academicYearEnd, emailDomainAllowed, maskEmail, normaliseEmail } from '../domain/college';

const EMAIL_CODE_TTL_MIN = 10;
const EMAIL_CODE_MAX_ATTEMPTS = 5;
/** Per user per 10 minutes, and per address per hour (so nobody can flood someone's inbox). */
const EMAIL_SENDS_PER_USER_10_MIN = 3;
const EMAIL_SENDS_PER_ADDRESS_HOUR = 5;
/** Wrong college codes allowed per user per hour. */
const JOIN_CODE_FAILS_PER_HOUR = 5;

type UserType = 'student' | 'staff';

@Injectable()
export class AccountService {
  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock, private email: EmailService, private notify: NotifyService) {}

  async me(userId: string) {
    const u = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!u) throw notFound('User');
    const campus = u.campusId ? await this.db.query.campuses.findFirst({ where: eq(campuses.id, u.campusId) }) : null;
    const point = u.defaultHandoverPointId ? await this.db.query.handoverPoints.findFirst({ where: eq(handoverPoints.id, u.defaultHandoverPointId) }) : null;
    const roles = await this.db.select({ role: staffRoles.role }).from(staffRoles).where(eq(staffRoles.userId, userId));
    return {
      id: u.id, name: u.name, phone: u.phone, type: u.type,
      /** Staff roles, so the app can route by role (ops go to the ops dashboard, not sign-up). */
      roles: [...new Set(roles.map((r) => r.role))],
      campus: campus ? { id: campus.id, name: campus.name } : null,
      pickupPoint: point ? { id: point.id, name: point.name, lane: point.lane } : null,
      creditBalancePaise: await this.balance(userId),
      verification: { via: u.verifiedVia, email: u.email, at: u.verifiedAt, until: u.verifiedUntil },
      canChangeCampus: !u.campusId || !(await this.hasOrders(userId)),
    };
  }

  private async hasOrders(userId: string): Promise<boolean> {
    const [o] = await this.db.select({ id: orders.id }).from(orders).where(eq(orders.userId, userId)).limit(1);
    return !!o;
  }

  /**
   * Set name, type, college and default pickup point. The pickup point must be on that college.
   * Joining a college with email domains needs the college email (POST /me/college/email);
   * a college without them takes its college code, with a limit on wrong guesses. A user who
   * joined by code and has ordered can only change college by verifying the new college's email.
   */
  async update(userId: string, input: { name?: string; type?: UserType | null; campusId?: string; joinCode?: string; defaultHandoverPointId?: string; pushToken?: string }) {
    const u = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!u) throw notFound('User');
    const now = this.clock.now();
    const changingCampus = !!input.campusId && input.campusId !== u.campusId;
    if (changingCampus) {
      const c = await this.db.query.campuses.findFirst({ where: eq(campuses.id, input.campusId!) });
      if (!c || !c.active) throw notFound('College');
      if (c.emailDomains.length) {
        throw forbidden(`Verify your college email (@${c.emailDomains[0]}) to join ${c.name}.`, 'verify_email');
      }
      if (u.campusId && (await this.hasOrders(userId))) {
        throw forbidden('Your college is set. Ask your college to move your account.', 'campus_locked');
      }
      if (c.joinCode) {
        const [fails] = await this.db.select({ n: sql<number>`count(*)::int` }).from(joinCodeFailures)
          .where(and(eq(joinCodeFailures.userId, userId), gte(joinCodeFailures.createdAt, addMin(now, -60))));
        if (fails.n >= JOIN_CODE_FAILS_PER_HOUR) throw tooMany('too_many_attempts', 'Too many wrong college codes. Try again in an hour.');
        const norm = (x: string) => x.replace(/[\s-]/g, '').toUpperCase();
        if (!input.joinCode || norm(input.joinCode) !== norm(c.joinCode)) {
          if (input.joinCode) await this.db.insert(joinCodeFailures).values({ userId, campusId: c.id, createdAt: now });
          throw forbidden(input.joinCode ? 'That college code is not right. Check the notice board or your class group.' : `Enter the college code for ${c.name}.`, 'bad_join_code');
        }
      }
    }
    const campusId = input.campusId ?? u.campusId;
    if (input.defaultHandoverPointId) await this.checkPoint(input.defaultHandoverPointId, campusId);
    await this.db.update(users).set({
      ...(input.name ? { name: input.name.trim() } : {}),
      ...(input.type !== undefined ? { type: input.type } : {}),
      ...(changingCampus ? {
        campusId: input.campusId, verifiedVia: 'code' as const, verifiedAt: now, verifiedUntil: null, email: null,
        defaultHandoverPointId: input.defaultHandoverPointId ?? null,
      } : {}),
      ...(!changingCampus && input.defaultHandoverPointId ? { defaultHandoverPointId: input.defaultHandoverPointId } : {}),
      ...(input.pushToken ? { pushToken: input.pushToken } : {}),
    }).where(eq(users.id, userId));
    return this.me(userId);
  }

  private async checkPoint(pointId: string, campusId: string | null) {
    const p = await this.db.query.handoverPoints.findFirst({ where: eq(handoverPoints.id, pointId) });
    if (!p || !p.active || p.campusId !== campusId) throw bad('bad_pickup_point', 'That pickup point is not on your college');
  }

  /**
   * Step 1 of joining a college: email a 6-digit code to an address at one of its domains.
   * The reply never says whether the address is already used on Bell.
   */
  async sendCollegeEmail(userId: string, input: { campusId: string; email: string; consent: boolean }) {
    const now = this.clock.now();
    const c = await this.db.query.campuses.findFirst({ where: eq(campuses.id, input.campusId) });
    if (!c || !c.active) throw notFound('College');
    if (!c.emailDomains.length) throw bad('no_email_domain', `${c.name} joins with its college code, not email.`);
    if (!input.consent) throw bad('consent_needed', 'Please agree to Bell using your college email to check you belong to your college.');
    const email = normaliseEmail(input.email);
    if (!email) throw bad('bad_email', 'Enter a valid email address.');
    if (!emailDomainAllowed(email, c.emailDomains)) {
      throw bad('wrong_email_domain', `This email isn't from ${c.name}. Use your ${c.emailDomains.map((d) => '@' + d).join(' or ')} email.`);
    }
    const [byUser] = await this.db.select({ n: sql<number>`count(*)::int` }).from(emailCodes)
      .where(and(eq(emailCodes.userId, userId), gte(emailCodes.createdAt, addMin(now, -10))));
    const [byAddress] = await this.db.select({ n: sql<number>`count(*)::int` }).from(emailCodes)
      .where(and(eq(emailCodes.email, email), gte(emailCodes.createdAt, addMin(now, -60))));
    if (byUser.n >= EMAIL_SENDS_PER_USER_10_MIN || byAddress.n >= EMAIL_SENDS_PER_ADDRESS_HOUR) {
      throw tooMany('email_rate_limited', 'Too many codes requested. Try again later.');
    }
    const fixed = this.email.devCode();
    const code = fixed ?? digits(6);
    await this.email.sendCode(email, code, c.name);
    await this.db.insert(emailCodes).values({ userId, campusId: c.id, email, codeHash: hashSecret(code), expiresAt: addMin(now, EMAIL_CODE_TTL_MIN), createdAt: now });
    return { sent: true, to: maskEmail(email), expiresInSeconds: EMAIL_CODE_TTL_MIN * 60, ...(fixed ? { devCode: fixed } : {}) };
  }

  /**
   * Step 2: check the code. The user then belongs to that college until the end of the
   * academic year. If another account held this address, it moves here and that account is told.
   */
  async verifyCollegeEmail(userId: string, input: { campusId: string; email: string; code: string; defaultHandoverPointId?: string; name?: string; type?: UserType | null }) {
    const now = this.clock.now();
    const email = normaliseEmail(input.email);
    if (!email) throw bad('bad_email', 'Enter a valid email address.');
    const [row] = await this.db.select().from(emailCodes)
      .where(and(eq(emailCodes.userId, userId), eq(emailCodes.campusId, input.campusId), eq(emailCodes.email, email), isNull(emailCodes.usedAt), gte(emailCodes.expiresAt, now)))
      .orderBy(desc(emailCodes.createdAt)).limit(1);
    if (!row) throw bad('email_code_expired', 'That code has expired. Send a new one.');
    if (row.attempts >= EMAIL_CODE_MAX_ATTEMPTS) throw tooMany('too_many_attempts', 'Too many wrong codes. Send a new one.');
    if (!secretMatches(input.code.trim(), row.codeHash)) {
      await this.db.update(emailCodes).set({ attempts: row.attempts + 1 }).where(eq(emailCodes.id, row.id));
      throw bad('email_code_wrong', 'Wrong code. Check the latest email from Bell.');
    }
    const u = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!u) throw notFound('User');
    if (input.defaultHandoverPointId) await this.checkPoint(input.defaultHandoverPointId, input.campusId);
    const changingCampus = input.campusId !== u.campusId;
    await this.db.transaction(async (tx) => {
      await tx.update(emailCodes).set({ usedAt: now }).where(eq(emailCodes.id, row.id));
      const holders = await tx.select({ id: users.id }).from(users).where(and(eq(users.email, email), ne(users.id, userId)));
      for (const h of holders) {
        await tx.update(users).set({ email: null, verifiedVia: null, verifiedAt: null, verifiedUntil: null }).where(eq(users.id, h.id));
        await this.notify.enqueue(tx, { userId: h.id, kind: 'general', body: `Your college email ${maskEmail(email)} was verified on another Bell account. Verify again to keep ordering here.` });
      }
      await tx.update(users).set({
        email, verifiedVia: 'email', verifiedAt: now, verifiedUntil: academicYearEnd(now), campusId: input.campusId,
        ...(input.name?.trim() ? { name: input.name.trim() } : {}),
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(input.defaultHandoverPointId ? { defaultHandoverPointId: input.defaultHandoverPointId } : changingCampus ? { defaultHandoverPointId: null } : {}),
      }).where(eq(users.id, userId));
      await tx.insert(auditLogs).values({ actorUserId: userId, action: 'verify_email', entityType: 'user', entityId: userId,
        before: { campusId: u.campusId, verifiedVia: u.verifiedVia }, after: { campusId: input.campusId, verifiedVia: 'email', movedFrom: holders.length }, occurredAt: now });
    });
    return this.me(userId);
  }

  async balance(userId: string): Promise<number> {
    const [r] = await this.db.select({ s: sql<number>`coalesce(sum(${creditEntries.amountPaise}),0)::int` }).from(creditEntries).where(eq(creditEntries.userId, userId));
    return r.s;
  }

  async credits(userId: string) {
    const entries = await this.db.select().from(creditEntries).where(eq(creditEntries.userId, userId)).orderBy(desc(creditEntries.createdAt)).limit(100);
    return { balancePaise: await this.balance(userId), entries: entries.map((e) => ({ amountPaise: e.amountPaise, reason: e.reason, orderId: e.orderId, at: e.createdAt })) };
  }

  /** Visible savings against normal on-demand delivery fees. */
  async savings(userId: string) {
    const monthStart = istAt(`${istDate(this.clock.now()).slice(0, 7)}-01`, '00:00');
    const q = (since?: Date) => this.db.select({
      orders: sql<number>`count(*)::int`,
      paidFees: sql<number>`coalesce(sum(${orders.feePaise}),0)::int`,
      onDemandFees: sql<number>`coalesce(sum(${orders.onDemandFeePaise}),0)::int`,
    }).from(orders).where(and(eq(orders.userId, userId), inArray(orders.status, ['collected', 'last_bite', 'at_handover', 'locked', 'packed', 'in_transit', 'open']),
      since ? gte(orders.createdAt, since) : sql`true`));
    const [[month], [all]] = await Promise.all([q(monthStart), q()]);
    const view = (r: typeof month) => ({ orders: r.orders, feesPaidPaise: r.paidFees, onDemandFeesPaise: r.onDemandFees, savedPaise: Math.max(0, r.onDemandFees - r.paidFees) });
    return { thisMonth: view(month), allTime: view(all) };
  }

  /**
   * What to suggest: the dishes this student orders most, and what the college ordered most in the
   * last 30 days. Counts of paid orders only; a dish needs three orders before the college sees it,
   * so a count never points at one person.
   */
  async taste(userId: string) {
    const paid = notInArray(orders.status, ['pending_payment', 'expired', 'refunded']), n = sql<number>`count(distinct ${orders.id})::int`;
    const u = await this.db.query.users.findFirst({ where: eq(users.id, userId), columns: { campusId: true } });
    const mine = await this.db.select({ menuItemId: orderItems.menuItemId, kitchenId: orderItems.kitchenId, orders: n })
      .from(orderItems).innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(and(eq(orders.userId, userId), paid)).groupBy(orderItems.menuItemId, orderItems.kitchenId)
      .orderBy(desc(n), desc(sql`max(${orders.createdAt})`)).limit(30);
    if (!u?.campusId) return { mine, popular: [] };
    const popular = await this.db.select({ menuItemId: orderItems.menuItemId, kitchenId: orderItems.kitchenId, orders: n })
      .from(orderItems).innerJoin(orders, eq(orders.id, orderItems.orderId)).innerJoin(runs, eq(runs.id, orders.runId))
      .where(and(eq(runs.campusId, u.campusId), paid, gte(orders.createdAt, addMin(this.clock.now(), -30 * 24 * 60))))
      .groupBy(orderItems.menuItemId, orderItems.kitchenId).having(sql`count(distinct ${orders.id}) >= 3`).orderBy(desc(n), orderItems.menuItemId);
    return { mine, popular };
  }

  async notifications(userId: string) {
    return this.db.select({ id: notifications.id, kind: notifications.kind, body: notifications.body, at: notifications.createdAt, orderId: notifications.orderId })
      .from(notifications).where(eq(notifications.userId, userId)).orderBy(desc(notifications.createdAt)).limit(50);
  }
}
