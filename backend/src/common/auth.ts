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
  /** Set for everyone who came in through the Swiggy app (every customer outside development). */
  swiggyUserId: string | null;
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
      const payload = await this.jwt.verifyAsync<{ sub: string; aud?: string }>(header.slice(7));
      // Tokens issued to MCP clients (aud "bell-mcp") work on /mcp only, never on the app's API.
      if (payload.aud) throw new Error('wrong audience');
      sub = payload.sub;
    } catch {
      throw new UnauthorizedException({ code: 'bad_token', message: 'Session expired; log in again' });
    }
    const principal = await loadPrincipal(this.db, sub);
    if (!principal) throw new UnauthorizedException({ code: 'bad_token', message: 'Account not found' });
    const needed = this.reflector.get<Role[] | undefined>(ROLES_KEY, ctx.getHandler())
      ?? this.reflector.get<Role[] | undefined>(ROLES_KEY, ctx.getClass());
    if (needed?.length && !principal.roles.some((r) => r.role === 'ops_admin' || needed.includes(r.role))) {
      throw forbidden(`Needs one of: ${needed.join(', ')}`);
    }
    req.principal = principal;
    return true;
  }
}

/** The user and their staff grants: the identity every check in Bell runs against (API and MCP alike). */
export async function loadPrincipal(db: Db, userId: string): Promise<Principal | null> {
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) return null;
  const grants = await db.select().from(staffRoles).where(eq(staffRoles.userId, userId));
  return {
    id: user.id, swiggyUserId: user.swiggyUserId, phone: user.phone, name: user.name, campusId: user.campusId,
    roles: grants.map((g) => ({ role: g.role, campusId: g.campusId, kitchenId: g.kitchenId, handoverPointId: g.handoverPointId })),
  };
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
