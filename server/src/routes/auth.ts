import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { HttpError, ah, audit, prisma, requireAuth, signToken, AuthUser, Role } from '../infra';
import { loadAssignments, toTimes } from '../schedule';
import { analyzeEarlyStarts } from '@shift/core';
import { passwordProblem } from '../passwords';

export const authRouter = Router();

type UserRow = { id: string; email: string; name: string; role: string; workerId: string | null; mustChangePassword: boolean };
const toAuth = (u: UserRow): AuthUser => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role as Role,
  workerId: u.workerId,
  mustChangePassword: u.mustChangePassword,
});

authRouter.post(
  '/login',
  ah(async (req, res) => {
    const { email, password } = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new HttpError(401, 'Wrong email or password');
    }
    const auth = toAuth(user);
    res.json({ token: signToken(auth, user.passwordChangedAt), user: auth });
  }),
);

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

/** Change your own password. Requires the current (or temporary) password. */
authRouter.post(
  '/change-password',
  requireAuth,
  ah(async (req, res) => {
    const { currentPassword, newPassword } = z
      .object({ currentPassword: z.string().min(1), newPassword: z.string() })
      .parse(req.body);
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user) throw new HttpError(401, 'Account not found, please sign in again');
    if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
      throw new HttpError(400, 'Your current password is not correct', { field: 'currentPassword' });
    }
    const problem = passwordProblem(newPassword, user.email);
    if (problem) throw new HttpError(400, problem, { field: 'newPassword' });
    if (await bcrypt.compare(newPassword, user.passwordHash)) {
      throw new HttpError(400, 'Choose a password different from your current one', { field: 'newPassword' });
    }
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await bcrypt.hash(newPassword, 10), mustChangePassword: false, passwordChangedAt: new Date() },
    });
    // Never log the password itself.
    await audit(req.user, 'user.password_change', 'User', user.id, `${user.email} changed their password`);
    const auth = toAuth(updated);
    res.json({ token: signToken(auth, updated.passwordChangedAt), user: auth });
  }),
);

/** Read-only view of the signed-in worker's own shifts. */
export const meRouter = Router();
meRouter.use(requireAuth);

meRouter.get(
  '/shifts',
  ah(async (req, res) => {
    if (!req.user!.workerId) {
      res.json({ assignments: [], earlyStarts: [] });
      return;
    }
    const { from, to } = z
      .object({ from: z.coerce.date(), to: z.coerce.date() })
      .parse(req.query);
    const rows = await loadAssignments(from, to, { workerId: req.user!.workerId });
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
