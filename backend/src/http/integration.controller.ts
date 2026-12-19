import { Body, CanActivate, Controller, ExecutionContext, ForbiddenException, Get, HttpCode, Injectable, Param, Post, UnauthorizedException, UseGuards } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { parse, zPhone } from '../common/validate';
import { isDevelopment } from '../common/env';
import { IntegrationService } from '../integration/integration.service';
import { DispatchService } from '../integration/dispatch.service';
import { platformUrl, SIGNATURE_HEADER, TIMESTAMP_HEADER, verifySigned } from '../integration/platform';
import { swiggyEnvironment } from '../swiggy/flags';
import { swiggyBase } from '../swiggy/swiggy-auth';

/** Only Swiggy's backend, holding the shared secret, gets past this (see integration/platform.ts). */
@Injectable()
export class SwiggySignedGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<RawBodyRequest<Request>>();
    const body = req.rawBody?.toString('utf8') ?? '';
    const r = verifySigned({ signature: req.headers[SIGNATURE_HEADER], timestamp: req.headers[TIMESTAMP_HEADER] }, req.method, req.originalUrl, body);
    if (!r.ok) throw new UnauthorizedException({ code: 'bad_signature', message: `Swiggy platform signature ${r.reason}` });
    return true;
  }
}

const swiggyUserId = z.string().min(1).max(64).regex(/^[\w.:-]+$/);
const exchange = z.object({
  swiggyUserId,
  phone: zPhone,
  name: z.string().trim().min(1).max(60).optional(),
  swiggyToken: z.object({ accessToken: z.string().min(16).max(4096), expiresIn: z.number().int().min(60).max(30 * 86_400) }).optional(),
  studentRewardsVerified: z.boolean().optional(),
});
const checkoutId = z.string().regex(/^sbp_[A-Za-z0-9]{8,40}$/);
const paymentEvent = z.object({
  eventId: z.string().min(1).max(100),
  type: z.enum(['payment.captured', 'payment.failed']),
  checkoutId,
  paymentId: z.string().min(1).max(100).optional(),
  amountPaise: z.number().int().min(0).max(10_000_000),
});
const dispatchEvent = z.object({
  eventId: z.string().min(1).max(100),
  type: z.enum(['job.assigned', 'job.picked_up', 'job.location', 'job.delivered', 'job.cancelled']),
  bellJobId: z.string().uuid(),
  dispatchRef: z.string().min(1).max(100).optional(),
  riderName: z.string().trim().min(1).max(40).optional(),
  photoUrl: z.string().url().max(2000).optional(),
  /** job.location: the partner's live position. */
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

/** Server-to-server API for Swiggy's backend. The Swiggy app itself never calls these. */
@Controller('integration/v1')
export class IntegrationController {
  constructor(private integration: IntegrationService, private dispatch: DispatchService) {}

  /** What the Bell app needs to know to behave as a part of the Swiggy app. Public. */
  @Get('config')
  config() {
    return {
      platform: 'swiggy',
      // Customers always come from the Swiggy app; development also allows phone sign-in for demos.
      customerSignIn: isDevelopment() ? ['swiggy', 'phone'] : ['swiggy'],
      payments: process.env.PAYMENT_PROVIDER?.trim() || 'swiggy_pay',
      simulatedSwiggy: !platformUrl(),
      swiggyMcp: swiggyEnvironment(),
      // Night-run batches ride Swiggy's existing fleet; no Bell crates, probes or riders.
      fulfilment: 'swiggy_fleet',
    };
  }

  /** A Swiggy session becomes a Bell session (12 hours), with the person's Swiggy token. */
  @Post('session')
  @UseGuards(SwiggySignedGuard)
  session(@Body() body: unknown) { return this.integration.exchange(parse(exchange, body)); }

  /** The authoritative amount for a Swiggy Pay checkout. */
  @Get('checkouts/:id')
  @UseGuards(SwiggySignedGuard)
  checkout(@Param('id') id: string) { return this.integration.checkout(parse(checkoutId, id)); }

  /** Swiggy Pay's result for a checkout. Idempotent per eventId. */
  @Post('payments')
  @HttpCode(200)
  @UseGuards(SwiggySignedGuard)
  payment(@Body() body: unknown) { return this.integration.paymentEvent(parse(paymentEvent, body)); }

  /** Swiggy's delivery fleet reports a batched pickup job: assigned, picked up, delivered (photo), cancelled. */
  @Post('dispatch-events')
  @HttpCode(200)
  @UseGuards(SwiggySignedGuard)
  dispatchEvent(@Body() body: unknown) { return this.dispatch.event(parse(dispatchEvent, body)); }

  /**
   * Development only: plays Swiggy's backend for the host preview and the API tests. It vouches
   * for a phone, as Swiggy would for its signed-in user, and, with the local Swiggy stand-in,
   * fetches that person's stand-in Swiggy token so Food, Instamart and Dineout work at once.
   */
  @Post('dev/session')
  async devSession(@Body() body: unknown) {
    if (!isDevelopment()) throw new ForbiddenException({ code: 'forbidden', message: 'Development only' });
    const b = parse(z.object({ phone: zPhone, name: z.string().trim().min(1).max(60).optional() }), body ?? {});
    let swiggyToken: { accessToken: string; expiresIn: number } | undefined;
    const base = swiggyBase();
    if (base && swiggyEnvironment() === 'stand-in') {
      const r = await fetch(new URL('/__issue', base), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: b.phone }), signal: AbortSignal.timeout(5_000) }).catch(() => null);
      const t = r?.ok ? await r.json() as { access_token: string; expires_in: number } : null;
      if (t) swiggyToken = { accessToken: t.access_token, expiresIn: t.expires_in };
    }
    // Demo students are Student Rewards members, as most Swiggy users on a campus would be.
    return this.integration.exchange({ swiggyUserId: `dev-${b.phone}`, phone: b.phone, name: b.name, swiggyToken, studentRewardsVerified: true });
  }
}
