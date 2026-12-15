import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { and, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { otpCodes, staffRoles, users } from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { bad, conflict, forbidden } from '../common/errors';
import { digits, hashSecret, secretMatches } from '../domain/codes';
import { addMin } from '../domain/time';
import { devOtp } from '../common/env';

const OTP_TTL_MIN = 5;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_PER_10_MIN = 3;

/** Phone OTP login. No student verification: anyone with a phone can order (staff and visitors too). */
@Injectable()
export class AuthService {
  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock, private jwt: JwtService) {}

  async requestOtp(phone: string) {
    const now = this.clock.now();
    const [recent] = await this.db.select({ n: sql<number>`count(*)::int` }).from(otpCodes)
      .where(and(eq(otpCodes.phone, phone), gte(otpCodes.createdAt, addMin(now, -10))));
    if (recent.n >= OTP_MAX_PER_10_MIN) throw conflict('otp_rate_limited', 'Too many codes requested. Try again in 10 minutes.');
    const fixed = devOtp();
    const code = fixed ?? digits(6);
    await this.db.insert(otpCodes).values({ phone, codeHash: hashSecret(code), expiresAt: addMin(now, OTP_TTL_MIN), createdAt: now });
    // Production: send by SMS here (e.g. MSG91 or Twilio). Development: the code is always 123456.
    return { sent: true, expiresInSeconds: OTP_TTL_MIN * 60, ...(fixed ? { devCode: fixed } : {}) };
  }

  async verifyOtp(phone: string, code: string, name?: string) {
    const now = this.clock.now();
    const [otp] = await this.db.select().from(otpCodes)
      .where(and(eq(otpCodes.phone, phone), isNull(otpCodes.usedAt), gte(otpCodes.expiresAt, now)))
      .orderBy(desc(otpCodes.createdAt)).limit(1);
    if (!otp) throw bad('otp_expired', 'Code expired. Request a new one.');
    if (otp.attempts >= OTP_MAX_ATTEMPTS) throw forbidden('Too many wrong codes. Request a new one.');
    if (!secretMatches(code, otp.codeHash)) {
      await this.db.update(otpCodes).set({ attempts: otp.attempts + 1 }).where(eq(otpCodes.id, otp.id));
      throw bad('otp_wrong', 'Wrong code');
    }
    await this.db.update(otpCodes).set({ usedAt: now }).where(eq(otpCodes.id, otp.id));
    let user = await this.db.query.users.findFirst({ where: eq(users.phone, phone) });
    const isNew = !user;
    if (!user) [user] = await this.db.insert(users).values({ phone, name: name?.trim() || 'Bell user', createdAt: now }).returning();
    const roles = await this.db.select({ role: staffRoles.role }).from(staffRoles).where(eq(staffRoles.userId, user.id));
    const token = await this.jwt.signAsync({ sub: user.id });
    const isOps = roles.some((r) => r.role === 'ops_admin');
    return {
      token, isNew,
      user: { id: user.id, name: user.name, phone: user.phone, campusId: user.campusId, defaultHandoverPointId: user.defaultHandoverPointId, roles: roles.map((r) => r.role) },
      // Customers pick a college and a pickup point next (PATCH /me). Bell ops run every college
      // and never order as ops, so they go straight to their dashboard.
      needsLocation: !isOps && (!user.campusId || !user.defaultHandoverPointId),
    };
  }
}
