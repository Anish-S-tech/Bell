import 'reflect-metadata';
import 'dotenv/config';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { isDevelopment } from './common/env';
import { clockShiftMs, SystemClock } from './common/tokens';
import { McpHttpService } from './mcp/mcp-http.service';

/** Finds a sibling folder of backend/ whether running from src (tsx) or dist/src (node). */
const sibling = (...parts: string[]) =>
  [join(__dirname, '..', '..', '..', ...parts), join(__dirname, '..', '..', ...parts)].find((d) => existsSync(join(d, 'index.html')));

/** The customer and partner app, built with `npm run build` in web/. */
/** GET paths that browsers load but the API (not the web app) must answer. */
const SERVER_PAGES = new Set(['/swiggy/callback']);
const WEB_DIR = process.env.WEB_DIST ?? sibling('web', 'dist');
/** The single-file API test tool (development only). */
const TESTER_DIR = sibling('frontend');

async function bootstrap() {
  const dev = isDevelopment();
  if (!dev && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
    throw new Error('Set a JWT_SECRET of at least 32 characters (or NODE_ENV=development on a local machine)');
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  // Room for a mess-menu photo (the app shrinks photos to well under this before sending).
  app.useBodyParser('json', { limit: '3mb' });
  // CORS: the web app is served from this same server, so browsers need no CORS for it.
  // Other origins (a separate web host, the SDK's host app) must be listed in CORS_ORIGINS.
  // Development allows any origin so local tools keep working.
  const corsOrigins = (process.env.CORS_ORIGINS ?? '').split(/[\s,]+/).filter((o) => /^https?:\/\/[^\s/]+$/.test(o));
  app.enableCors({ origin: corsOrigins.length ? corsOrigins : dev });
  app.enableShutdownHooks();

  // Web host apps that may show Bell as a tab in an <iframe> (space-separated origins).
  // Everything else is refused, which also stops clickjacking. Native WebViews are unaffected.
  const frameAncestors = ["'self'", ...(process.env.BELL_FRAME_ANCESTORS ?? '').split(/[\s,]+/).filter((o) => /^https?:\/\/[^\s;'"]+$/.test(o))].join(' ');
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Content-Security-Policy', `frame-ancestors ${frameAncestors}`);
    next();
  });

  // MCP server (/mcp) and its OAuth endpoints. Before the app's page fallback, so the sign-in
  // page at /authorize is not answered with the web app.
  app.get(McpHttpService).mount(app.getHttpAdapter().getInstance());

  const tester = dev ? TESTER_DIR : undefined;
  if (tester) app.useStaticAssets(tester, { prefix: '/app/' });

  if (WEB_DIR) {
    // Hashed assets can be cached for a year; index.html must always be fresh.
    app.useStaticAssets(WEB_DIR, {
      index: false,
      setHeaders: (res, path) => res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache'),
    });
    // App pages share paths with the API (/orders, /runs…). A browser page load asks for
    // HTML and gets the app; API calls ask for JSON and fall through to the controllers.
    const indexHtml = join(WEB_DIR, 'index.html');
    app.use((req: Request, res: Response, next: NextFunction) => {
      // /swiggy/callback is a browser page load too (Swiggy's sign-in redirects back to it), but
      // the controller must answer it: it finishes the link and redirects into the app.
      const wantsPage = req.method === 'GET' && req.accepts(['json', 'html']) === 'html' && !req.path.startsWith('/app/') && !SERVER_PAGES.has(req.path);
      if (!wantsPage) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtml);
    });
  }

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  console.log(`Swiggy Bell API on http://localhost:${port}`);
  if (clockShiftMs()) console.warn(`Clock shifted by ${clockShiftMs() / 60_000} minutes (BELL_CLOCK_SHIFT_MIN): business time is ${new SystemClock().now().toISOString()}.`);
  if (dev) console.warn(`Development mode (NODE_ENV=${process.env.NODE_ENV}): login code is always 123456 and mock payments are on. Never expose this server.`);
  if (WEB_DIR) console.log(`Bell app on http://localhost:${port}/`);
  else console.log('Bell app not built yet: run `npm run build` in web/ (or `npm run dev` there for development)');
  if (tester) console.log(`API test tool on http://localhost:${port}/app/`);
}
bootstrap();
