import { Router } from 'express';
import { z } from 'zod';
import { analyzeEarlyStarts } from '@shift/core';
import { HttpError, ah, config, findAppUser, prisma, requireAuth, requireIdentity, type Role } from '../infra';
import { createBusiness, loadAssignments, toTimes } from '../schedule';
import { getAuthAdmin, supabaseConfig } from '../supabase';
import { timezoneSchema, weekStartsOnSchema } from './admin';
import { isSystemAdminEmail } from './system';

/**
 * Sign-up, sign-in, email verification and password resets happen in the browser
 * with Supabase Auth. These routes only connect a verified Supabase user to a business.
 */
export const authRouter = Router();

/**
 * Supabase keeps accepting a deleted person's access token until it expires (up to an
 * hour). Someone with no business yet might be a removed worker or admin, so check the
 * sign-in still exists before offering "set up your business".
 * `strict` (when creating a business) refuses if Supabase can't be reached to check.
 */
async function assertSignInExists(sub: string, strict: boolean) {
  let info;
  try {
    info = await getAuthAdmin().getUser(sub);
  } catch {
    if (strict) throw new HttpError(503, 'Couldn’t confirm your account right now. Please try again in a minute.');
    return;
  }
  if (!info) throw new HttpError(401, 'This sign-in was removed. Ask your admin for a new invitation.');
}

/** Public settings the browser needs to talk to Supabase (both are safe to expose). */
export const publicConfigRouter = Router();
publicConfigRouter.get('/', (_req, res) => {
  res.json({
    supabaseUrl: supabaseConfig.url,
    supabasePublishableKey: supabaseConfig.publishableKey,
    defaultTimezone: config.defaultTz,
    googleSignIn: config.googleSignIn,
  });
});

/**
 * Who am I? `user` is null for a verified person who hasn't created (or been invited
 * to) a business yet; the app then shows the "set up your business" step.
 */
authRouter.get(
  '/me',
  requireIdentity,
  ah(async (req, res) => {
    const u = await findAppUser(req.identity!);
    if (!u) {
      await assertSignInExists(req.identity!.sub, false);
      res.json({ user: null, email: req.identity!.email, needsOnboarding: true });
      return;
    }
    res.json({
      user: {
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role as Role,
        workerId: u.workerId,
        isOwner: u.isOwner,
        organizationId: u.organizationId,
        organizationName: u.organization.name,
        tz: u.organization.timezone,
        weekStartsOn: u.organization.weekStartsOn,
        // Only decides whether the System link shows; the System API does its own, stricter check.
        ...(isSystemAdminEmail(req.identity!.email) && { isSystemAdmin: true }),
      },
    });
  }),
);

/** Create a new business with the signed-in person as its owner (first admin). */
authRouter.post(
  '/onboarding',
  requireIdentity,
  ah(async (req, res) => {
    const identity = req.identity!;
    const body = z
      .object({
        businessName: z.string().trim().min(1, 'Enter your business name').max(100),
        yourName: z.string().trim().min(1, 'Enter your name').max(100),
        timezone: timezoneSchema,
        weekStartsOn: weekStartsOnSchema.default(7), // Sunday unless the owner picks another day
      })
      .parse(req.body);
    if (!identity.email) throw new HttpError(400, 'Your account has no email address');
    if (await findAppUser(identity)) throw new HttpError(409, 'You already belong to a business');
    await assertSignInExists(identity.sub, true);
    if (await prisma.user.findUnique({ where: { email: identity.email } })) {
      // Another sign-in already uses this email (e.g. an invitation that wasn't accepted).
      throw new HttpError(409, `${identity.email} is already part of a business. Ask its admin, or sign in with that account.`);
    }
    const { org, owner } = await createBusiness({
      name: body.businessName,
      timezone: body.timezone,
      weekStartsOn: body.weekStartsOn,
      owner: { authUserId: identity.sub, email: identity.email, name: body.yourName },
    });
    res.status(201).json({
      user: {
        id: owner.id,
        email: owner.email,
        name: owner.name,
        role: owner.role as Role,
        workerId: null,
        isOwner: true,
        organizationId: org.id,
        organizationName: org.name,
        tz: org.timezone,
        weekStartsOn: org.weekStartsOn,
        // Same flag as /me: the app uses this reply as is, without asking /me again.
        ...(isSystemAdminEmail(identity.email) && { isSystemAdmin: true }),
      },
    });
  }),
);

/** Read-only view of the signed-in worker's own shifts. */
export const meRouter = Router();
meRouter.use(requireAuth);

meRouter.get(
  '/shifts',
  ah(async (req, res) => {
    const org = req.user!;
    if (!org.workerId) {
      res.json({ assignments: [], earlyStarts: [] });
      return;
    }
    const { from, to } = z
      .object({ from: z.coerce.date(), to: z.coerce.date() })
      .parse(req.query);
    const rows = await loadAssignments(org, from, to, { workerId: org.workerId });
    res.json({
      assignments: rows.map((a) => ({
        id: a.id,
        status: a.status,
        actualStartUtc: a.actualStartUtc,
        actualEndUtc: a.actualEndUtc,
        shift: { id: a.shift.id, name: a.shift.name, localDate: a.shift.localDate, startUtc: a.shift.startUtc, endUtc: a.shift.endUtc },
        worker: { id: a.worker.id, name: a.worker.name, color: a.worker.color },
      })),
      earlyStarts: analyzeEarlyStarts(rows.map(toTimes)).map((e) => ({ ...e, handoffs: [] })),
    });
  }),
);
