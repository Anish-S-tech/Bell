import { Body, Controller, ForbiddenException, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { parse } from '../common/validate';
import { PaymentsService } from '../services/payments.service';

@Controller('payments')
export class PaymentsController {
  constructor(private payments: PaymentsService) {}

  /** Razorpay webhook (payment.captured / payment.failed). Signature checked against the raw body. */
  @Post('webhooks/razorpay')
  @HttpCode(200)
  webhook(@Req() req: RawBodyRequest<Request>, @Headers('x-razorpay-signature') sig?: string) {
    return this.payments.handleWebhook(req.rawBody ?? Buffer.from(JSON.stringify(req.body)), sig);
  }

  /** Development only: pretend the UPI payment went through. */
  @Post('mock/:providerOrderId/succeed')
  mockSucceed(@Param('providerOrderId') id: string, @Body() body: unknown) {
    if (process.env.PAYMENT_PROVIDER === 'razorpay' || process.env.NODE_ENV === 'production') throw new ForbiddenException('Mock payments are off');
    const b = parse(z.object({ payerVpa: z.string().max(80).optional(), payerPhone: z.string().max(15).optional() }).default({}), body ?? {});
    return this.payments.capture(id, b);
  }

  @Post('mock/:providerOrderId/fail')
  mockFail(@Param('providerOrderId') id: string) {
    if (process.env.PAYMENT_PROVIDER === 'razorpay' || process.env.NODE_ENV === 'production') throw new ForbiddenException('Mock payments are off');
    return this.payments.fail(id);
  }
}
