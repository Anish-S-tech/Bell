import {
  CanActivate, ExecutionContext, Inject, Injectable, SetMetadata, UnauthorizedException, UseGuards,
  applyDecorators, createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { eq } from 'drizzle-orm';
import { DB } from './tokens';
import type { Db } from '../db/client';
import { staffRoles, users } from '../db/schema';
import { forbidden } from './errors';

export type Role = 'rider' | 'kitchen_staff' | 'attendant' | 'campus_admin' | 'college_admin' | 'ops_admin';

export interface RoleGrant { role: Role; campusId: string | null; kitchenId: string | null; handoverPointId: string | null }

export interface Principal {
  id: string;
  phone: string;
  name: string;
  campusId: string | null;
  roles: RoleGrant[];
}

const ROLES_KEY = 'bell_roles';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private jwt: JwtService, @Inject(DB) private db: Db, private reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException({ code: 'unauthenticated', message: 'Log in first' });
    let sub: string;
    try {
      sub = (await this.jwt.verifyAsync<{ sub: string }>(header.slice(7))).sub;
    } catch {
      throw new UnauthorizedException({ code: 'bad_token', message: 'Session expired; log in again' });
    }
    const user = await this.db.query.users.findFirst({ where: eq(users.id, sub) });
    if (!user) throw new UnauthorizedException({ code: 'bad_token', message: 'Account not found' });
    const grants = await this.db.select().from(staffRoles).where(eq(staffRoles.userId, sub));
    const principal: Principal = {
      id: user.id, phone: user.phone, name: user.name, campusId: user.campusId,
      roles: grants.map((g) => ({ role: g.role, campusId: g.campusId, kitchenId: g.kitchenId, handoverPointId: g.handoverPointId })),
    };
    const needed = this.reflector.get<Role[] | undefined>(ROLES_KEY, ctx.getHandler())
      ?? this.reflector.get<Role[] | undefined>(ROLES_KEY, ctx.getClass());
    if (needed?.length && !principal.roles.some((r) => r.role === 'ops_admin' || needed.includes(r.role))) {
      throw forbidden(`Needs one of: ${needed.join(', ')}`);
    }
    req.principal = principal;
    return true;
  }
}

/** @Auth() for any logged-in user, @Auth('attendant') to require a staff role. ops_admin passes every check. */
export const Auth = (...roles: Role[]) => applyDecorators(SetMetadata(ROLES_KEY, roles), UseGuards(AuthGuard));

export const Me = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => ctx.switchToHttp().getRequest().principal);

export function grantsFor(p: Principal, role: Role): RoleGrant[] {
  return p.roles.filter((r) => r.role === role);
}

export function isOps(p: Principal): boolean {
  return p.roles.some((r) => r.role === 'ops_admin');
}

/** Campus admins and college admins act only on their own campus. */
export function assertCampusAdmin(p: Principal, campusId: string, roles: Role[] = ['campus_admin', 'college_admin']) {
  if (isOps(p)) return;
  if (!p.roles.some((r) => roles.includes(r.role) && r.campusId === campusId)) throw forbidden('Not an admin of this campus');
}
