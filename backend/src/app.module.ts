import { Module, OnApplicationShutdown, Inject } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import type { Pool } from 'pg';
import { createDb, createPool } from './db/client';
import { CLOCK, DB, GATEWAY, SystemClock } from './common/tokens';
import { gatewayFromEnv } from './common/gateway';
import { EmailService } from './common/email';
import { AuthGuard } from './common/auth';
import { isDevelopment } from './common/env';
import { AccountService } from './services/account.service';
import { AdminService } from './services/admin.service';
import { AuthService } from './services/auth.service';
import { CatalogService } from './services/catalog.service';
import { FulfilmentService } from './services/fulfilment.service';
import { NotifyService } from './services/notify.service';
import { OrdersService } from './services/orders.service';
import { PaymentsService } from './services/payments.service';
import { SchedulerService } from './services/scheduler.service';
import { ShareService } from './services/share.service';
import { PublicController } from './http/public.controller';
import { MeController } from './http/me.controller';
import { PaymentsController } from './http/payments.controller';
import { DeskController, KitchenController, RiderController } from './http/ops.controller';
import { AdminController, OpsController, ReportsController } from './http/admin.controller';

const POOL = Symbol('POOL');

@Module({
  imports: [JwtModule.register({ secret: process.env.JWT_SECRET || (isDevelopment() ? 'dev-only-secret' : undefined), signOptions: { expiresIn: '30d' } })],
  controllers: [PublicController, MeController, PaymentsController, KitchenController, RiderController, DeskController, AdminController, OpsController, ReportsController],
  providers: [
    { provide: POOL, useFactory: () => createPool() },
    { provide: DB, useFactory: (pool: Pool) => createDb(pool), inject: [POOL] },
    { provide: CLOCK, useClass: SystemClock },
    { provide: GATEWAY, useFactory: () => gatewayFromEnv() },
    AuthGuard, EmailService, NotifyService, CatalogService, PaymentsService, OrdersService, FulfilmentService, ShareService,
    AccountService, AuthService, SchedulerService, AdminService,
  ],
})
export class AppModule implements OnApplicationShutdown {
  constructor(@Inject(POOL) private pool: Pool) {}
  async onApplicationShutdown() { await this.pool.end(); }
}
