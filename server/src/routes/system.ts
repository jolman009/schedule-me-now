import { Router, type RequestHandler } from 'express';
import { HttpError, ah, prisma, requireAuth } from '../infra';
import { getAuthAdmin, type AuthUserInfo } from '../supabase';

/**
 * The System page: every account in every business, for the person who runs the service.
 * This is the only route that reads across businesses, so keep it view-only and send
 * account details only (no wages, schedules, phone numbers or notes).
 */
export const systemRouter = Router();

/** Is this the one email in SYSTEM_ADMIN_EMAIL? Always false when the setting is empty. */
export function isSystemAdminEmail(email: string): boolean {
  const allowed = (process.env.SYSTEM_ADMIN_EMAIL ?? '').trim().toLowerCase();
  return allowed !== '' && email.trim().toLowerCase() === allowed;
}

/**
 * Lets in only the system admin. Everyone else falls through to the normal "no such address"
 * answer, so the page's existence isn't given away. Supabase is asked each time, because a
 * token stays valid for up to an hour after a sign-in is removed or its email changes.
 */
const requireSystemAdmin: RequestHandler = (req, _res, next) => {
  const { sub, email } = req.identity!;
  if (!isSystemAdminEmail(email)) return next('router');
  getAuthAdmin()
    .getUser(sub)
    .then(
      (info) => (info?.emailConfirmed && isSystemAdminEmail(info.email) ? next() : next('router')),
      () => next(new HttpError(503, 'Couldn’t confirm your access right now. Please try again in a minute.')),
    );
};

systemRouter.use(requireAuth, requireSystemAdmin);

systemRouter.get(
  '/accounts',
  ah(async (_req, res) => {
    const [orgs, signIns] = await Promise.all([
      prisma.organization.findMany({
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          createdAt: true,
          users: {
            orderBy: [{ isOwner: 'desc' }, { role: 'asc' }, { name: 'asc' }],
            select: { id: true, name: true, email: true, role: true, isOwner: true, createdAt: true, authUserId: true },
          },
        },
      }),
      getAuthAdmin()
        .listUsers()
        .catch((): AuthUserInfo[] => {
          throw new HttpError(503, 'Couldn’t load sign-ins from Supabase right now. Please try again in a minute.');
        }),
    ]);

    const byId = new Map(signIns.map((s) => [s.id, s]));
    const businesses = orgs.map(({ users, ...org }) => ({
      ...org,
      accounts: users.map(({ authUserId, ...u }) => {
        const signIn = authUserId ? byId.get(authUserId) : undefined;
        if (authUserId) byId.delete(authUserId);
        return { ...u, invited: !!signIn?.invited, lastSignInAt: signIn?.lastSignInAt ?? null };
      }),
    }));
    // Whoever is left signed up but never set up a business.
    const noBusiness = [...byId.values()]
      .map((s) => ({ email: s.email, emailConfirmed: s.emailConfirmed, lastSignInAt: s.lastSignInAt ?? null }))
      .sort((a, b) => a.email.localeCompare(b.email));
    res.json({ businesses, noBusiness });
  }),
);
