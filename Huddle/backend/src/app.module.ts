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
import { McpOAuthProvider } from './mcp/oauth';
import { McpLiveFeed } from './mcp/live-feed';
import { McpHttpService } from './mcp/mcp-http.service';
import { AI_MODEL, AiService, MCP_TOKEN_MINTER, openRouterModel } from './ai/ai.service';
import { SwiggyAuth } from './swiggy/swiggy-auth';
import { SwiggyMcp } from './swiggy/swiggy-mcp';
import { SwiggyService } from './swiggy/swiggy.service';
import { SwiggyCheckoutService } from './swiggy/checkout.service';
import { SwiggyCompareService } from './swiggy/swiggy-compare.service';
import { InstamartService } from './swiggy/instamart.service';
import { DineoutService } from './swiggy/dineout.service';
import { SwiggyOpsService } from './swiggy/swiggy-ops.service';
import { SuggestService } from './services/suggest';
import { DineoutController, InstamartController, SwiggyCallbackController, SwiggyController, SwiggyOpsController } from './http/swiggy.controller';
import { IntegrationController, SwiggySignedGuard } from './http/integration.controller';
import { DemoController } from './http/demo.controller';
import { IntegrationService } from './integration/integration.service';
import { PlatformClient } from './integration/platform';
import { PlatformSyncService } from './integration/platform-sync.service';
import { DispatchService } from './integration/dispatch.service';

const POOL = Symbol('POOL');

@Module({
  imports: [JwtModule.register({ secret: process.env.JWT_SECRET || (isDevelopment() ? 'dev-only-secret' : undefined), signOptions: { expiresIn: '30d' } })],
  controllers: [PublicController, MeController, PaymentsController, KitchenController, RiderController, DeskController, AdminController, OpsController, ReportsController, SwiggyController, InstamartController, DineoutController, SwiggyOpsController, SwiggyCallbackController, IntegrationController, DemoController],
  providers: [
    { provide: POOL, useFactory: () => createPool() },
    { provide: DB, useFactory: (pool: Pool) => createDb(pool), inject: [POOL] },
    { provide: CLOCK, useClass: SystemClock },
    { provide: GATEWAY, useFactory: () => gatewayFromEnv() },
    // Bell inside the Swiggy app: sessions, Swiggy Pay, order history and push go through Swiggy.
    PlatformClient, PlatformSyncService, DispatchService, IntegrationService, SwiggySignedGuard,
    AuthGuard, EmailService, NotifyService, CatalogService, PaymentsService, OrdersService, FulfilmentService, ShareService,
    AccountService, AuthService, SchedulerService, AdminService,
    // Bell as an MCP server (OAuth over phone OTP), and AI features that use it.
    McpOAuthProvider, McpLiveFeed, McpHttpService,
    { provide: MCP_TOKEN_MINTER, useExisting: McpOAuthProvider },
    { provide: AI_MODEL, useFactory: () => openRouterModel() },
    AiService,
    // Bell as an MCP client of Swiggy, on each student's own Swiggy account.
    SwiggyAuth, SwiggyMcp, SwiggyService, SwiggyCheckoutService, SwiggyCompareService, InstamartService, DineoutService, SwiggyOpsService,
    // "Ask Bell": plain rules, no AI model.
    SuggestService,
  ],
})
export class AppModule implements OnApplicationShutdown {
  constructor(@Inject(POOL) private pool: Pool) {}
  async onApplicationShutdown() { await this.pool.end(); }
}
