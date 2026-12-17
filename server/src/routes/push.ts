import { Router, type Request } from 'express';
import { z } from 'zod';
import { HttpError, ah, prisma, requireAuth } from '../infra';
import { pushPublicKey, pushToUser } from '../push';

/**
 * Turning push alerts on and off for one device. Used by both apps:
 *  - app "admin": this site, for admins (new requests, call-outs, open shifts);
 *  - app "worker": the Stratos app, for workers (the same messages as their Alerts inbox).
 * A person only ever adds or removes their own devices.
 */
export const pushRouter = Router();
pushRouter.use(requireAuth);

const appSchema = z.enum(['admin', 'worker']);

/** May this person use push alerts in this app? */
function checkApp(req: Request, app: 'admin' | 'worker') {
  const u = req.user!;
  if (app === 'admin' && u.role !== 'SUPERVISOR') throw new HttpError(403, 'Admin access required');
  if (app === 'worker' && !u.workerId) {
    throw new HttpError(403, 'Your account isn’t linked to a worker profile. Ask your admin.', { code: 'NO_WORKER' });
  }
}

function requireConfigured() {
  if (!pushPublicKey()) {
    throw new HttpError(503, 'Phone and desktop alerts aren’t set up on this server yet.', { code: 'PUSH_NOT_CONFIGURED' });
  }
}

/** The key a browser needs to turn alerts on (null when alerts aren't set up). */
pushRouter.get(
  '/key',
  ah(async (_req, res) => {
    res.json({ publicKey: pushPublicKey() });
  }),
);

const subscribeSchema = z.object({
  app: appSchema,
  subscription: z.object({
    endpoint: z
      .string()
      .max(1000)
      .url()
      .refine((u) => u.startsWith('https://'), 'must be an https address'),
    keys: z.object({
      p256dh: z.string().min(1).max(200),
      auth: z.string().min(1).max(100),
    }),
  }),
});

/** Turn alerts on for this device. Safe to repeat; a device signed in as someone new moves to them. */
pushRouter.post(
  '/subscriptions',
  ah(async (req, res) => {
    requireConfigured();
    const { app, subscription } = subscribeSchema.parse(req.body);
    checkApp(req, app);
    const u = req.user!;
    const data = {
      organizationId: u.organizationId,
      userId: u.id,
      app,
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth,
    };
    await prisma.pushSubscription.upsert({
      where: { endpoint: subscription.endpoint },
      create: { ...data, endpoint: subscription.endpoint },
      update: data,
    });
    const devices = await prisma.pushSubscription.count({ where: { userId: u.id, app } });
    res.status(201).json({ ok: true, devices });
  }),
);

/** Turn alerts off for this device (only the signed-in person's own device). */
pushRouter.delete(
  '/subscriptions',
  ah(async (req, res) => {
    const { endpoint } = z.object({ endpoint: z.string().max(1000) }).parse(req.body);
    const { count } = await prisma.pushSubscription.deleteMany({ where: { endpoint, userId: req.user!.id } });
    res.json({ ok: true, removed: count });
  }),
);

/** Send a test alert to every device where this person turned alerts on in this app. */
pushRouter.post(
  '/test',
  ah(async (req, res) => {
    requireConfigured();
    const { app } = z.object({ app: appSchema }).parse(req.body);
    checkApp(req, app);
    const { devices, removed } = await pushToUser(req.user!.id, app, {
      title: 'Test alert',
      body: 'Alerts are working on this device.',
      url: '/',
      tag: 'test',
      kind: 'TEST',
    });
    if (!devices) throw new HttpError(409, 'Turn alerts on for this device first.', { code: 'NO_DEVICES' });
    // Every device was rejected by its push service (e.g. the browser reset its registration): nothing arrived.
    if (removed === devices) {
      throw new HttpError(409, 'This device’s alert registration expired. Turn alerts on again.', { code: 'DEVICE_GONE' });
    }
    res.json({ ok: true, devices });
  }),
);
