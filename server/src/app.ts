import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config, errorHandler, prisma } from './infra';
import { requestLogger } from './logging';
import { authRouter, meRouter, publicConfigRouter } from './routes/auth';
import { workersRouter } from './routes/workers';
import { templatesRouter } from './routes/templates';
import { scheduleRouter } from './routes/schedule';
import { reportsRouter } from './routes/reports';
import { adminRouter } from './routes/admin';
import { clockRouter, punchesRouter } from './routes/clock';
import { myTimeOffRouter, timeOffRouter } from './routes/timeoff';
import { myAlertsRouter, myProfileRouter } from './routes/selfService';
import { myShiftActionsRouter, shiftRequestsRouter } from './routes/shiftRequests';
import { attentionRouter } from './routes/attention';
import { activityRouter } from './routes/activity';
import { exportAllRouter } from './routes/exportAll';
import { aiRouter } from './routes/ai';
import { pushRouter } from './routes/push';
import { systemRouter } from './routes/system';

/** Standard protections on every response. */
const securityHeaders: express.RequestHandler = (_req, res, next) => {
  // Don't let other sites show these pages inside a frame (clickjacking).
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  // Browsers must trust the declared content type, not guess it.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Other sites only learn which site a visitor came from, never the page or its query.
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // This site never needs the camera, microphone or location.
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  // HTTPS only (Vercel serves HTTPS; harmless locally, where browsers ignore it on http).
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  }
  next();
};

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(requestLogger);
  app.use(securityHeaders);
  // exposedHeaders: lets the worker app (another site) read the request id too.
  app.use(cors({ origin: config.corsOrigin, exposedHeaders: ['X-Request-Id'] }));
  app.use(express.json({ limit: '1mb' }));

  // Quick check by default. With ?db=1 it also checks the database answers (for uptime monitors).
  app.get('/api/health', async (req, res) => {
    if (req.query.db !== '1') return res.json({ ok: true, tz: config.defaultTz });
    try {
      await Promise.race([
        prisma.$queryRaw`SELECT 1`,
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
      ]);
      res.json({ ok: true, tz: config.defaultTz, db: 'ok' });
    } catch {
      res.status(503).json({ ok: false, db: 'unreachable' });
    }
  });
  app.use('/api/public-config', publicConfigRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/me/clock', clockRouter);
  app.use('/api/me/time-off', myTimeOffRouter);
  app.use('/api/me/alerts', myAlertsRouter);
  app.use('/api/me/profile', myProfileRouter);
  app.use('/api/me', myShiftActionsRouter);
  app.use('/api/me', meRouter);
  app.use('/api/workers', workersRouter);
  app.use('/api/templates', templatesRouter);
  app.use('/api/reports', reportsRouter);
  app.use('/api/admin/activity', activityRouter);
  app.use('/api/admin/export', exportAllRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/punches', punchesRouter);
  app.use('/api/time-off', timeOffRouter);
  app.use('/api/shift-requests', shiftRequestsRouter);
  app.use('/api/attention', attentionRouter);
  app.use('/api/ai', aiRouter);
  app.use('/api/push', pushRouter);
  app.use('/api/system', systemRouter);
  app.use('/api', scheduleRouter);

  // In production, serve the built React app from the same origin.
  const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
  }

  app.use(errorHandler);
  return app;
}
