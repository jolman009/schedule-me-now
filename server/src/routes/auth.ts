import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { HttpError, ah, prisma, requireAuth, signToken, AuthUser, Role } from '../infra';
import { loadAssignments, toTimes } from '../schedule';
import { analyzeEarlyStarts } from '@shift/core';

export const authRouter = Router();

authRouter.post(
  '/login',
  ah(async (req, res) => {
    const { email, password } = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new HttpError(401, 'Wrong email or password');
    }
    const auth: AuthUser = { id: user.id, email: user.email, name: user.name, role: user.role as Role, workerId: user.workerId };
    res.json({ token: signToken(auth), user: auth });
  }),
);

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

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
