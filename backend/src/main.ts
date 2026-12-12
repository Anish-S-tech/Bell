import 'reflect-metadata';
import 'dotenv/config';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';

/** Finds a sibling folder of backend/ whether running from src (tsx) or dist/src (node). */
const sibling = (...parts: string[]) =>
  [join(__dirname, '..', '..', '..', ...parts), join(__dirname, '..', '..', ...parts)].find((d) => existsSync(join(d, 'index.html')));

/** The customer and partner app, built with `npm run build` in web/. */
const WEB_DIR = process.env.WEB_DIST ?? sibling('web', 'dist');
/** The single-file API test tool (development only). */
const TESTER_DIR = sibling('frontend');

async function bootstrap() {
  if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
    throw new Error('Set a JWT_SECRET of at least 32 characters in production');
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  app.enableCors();
  app.enableShutdownHooks();

  // Web host apps that may show Bell as a tab in an <iframe> (space-separated origins).
  // Everything else is refused, which also stops clickjacking. Native WebViews are unaffected.
  const frameAncestors = ["'self'", ...(process.env.BELL_FRAME_ANCESTORS ?? '').split(/[\s,]+/).filter((o) => /^https?:\/\/[^\s;'"]+$/.test(o))].join(' ');
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Content-Security-Policy', `frame-ancestors ${frameAncestors}`);
    next();
  });

  const tester = process.env.NODE_ENV !== 'production' ? TESTER_DIR : undefined;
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
      const wantsPage = req.method === 'GET' && req.accepts(['json', 'html']) === 'html' && !req.path.startsWith('/app/');
      if (!wantsPage) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtml);
    });
  }

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  console.log(`Swiggy Bell API on http://localhost:${port}`);
  if (WEB_DIR) console.log(`Bell app on http://localhost:${port}/`);
  else console.log('Bell app not built yet: run `npm run build` in web/ (or `npm run dev` there for development)');
  if (tester) console.log(`API test tool on http://localhost:${port}/app/`);
}
bootstrap();
