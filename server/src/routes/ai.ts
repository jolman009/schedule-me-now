import { Router } from 'express';
import { z } from 'zod';
import { HttpError, ah, audit, prisma, requireAuth, requireSupervisor } from '../infra';
import {
  AI_CALLS_PER_HOUR,
  AI_KEEP_DAYS,
  AI_MODELS,
  type AiSettings,
  AiUnavailable,
  assertAiReady,
  fingerprint,
  getAiSettings,
  monthBounds,
  monthSpendUsd,
  saveAiSettings,
  serverAiProblem,
} from '../ai';
import { cachedSummary, factsFor, makeSummary } from '../aiSummary';
import { askQuestion } from '../aiAsk';

/** AI help (mounted at /api/ai): the owner's switch, spending, the call log, and request summaries. */
export const aiRouter = Router();
aiRouter.use(requireAuth, requireSupervisor);

const usd = (n: number) => Math.round(n * 100) / 100;

aiRouter.get(
  '/status',
  ah(async (req, res) => {
    const org = req.user!;
    const settings = await getAiSettings(org);
    const spent = await monthSpendUsd(org);
    res.json({
      serverProblem: serverAiProblem(),
      settings,
      canChange: org.isOwner,
      monthSpendUsd: usd(spent),
      nextMonth: monthBounds(org).nextMonth,
      models: Object.entries(AI_MODELS).map(([id, m]) => ({ id, label: m.label })),
      limits: { callsPerHour: AI_CALLS_PER_HOUR, keepDays: AI_KEEP_DAYS },
    });
  }),
);

const settingsBody = z.object({
  enabled: z.boolean(),
  /** Must be true to turn AI on: the owner read what is sent. */
  agree: z.boolean().optional(),
  model: z.enum(['opus', 'haiku']),
  monthlyCapUsd: z.number().min(0).max(500),
});

aiRouter.put(
  '/settings',
  ah(async (req, res) => {
    const org = req.user!;
    if (!org.isOwner) throw new HttpError(403, 'Only the business owner can change AI help.');
    const body = settingsBody.parse(req.body);
    const before = await getAiSettings(org);
    const turningOn = body.enabled && !before.enabled;
    if (turningOn && !body.agree) throw new HttpError(400, 'Tick the box to agree to what is sent before turning AI help on.');
    const next: AiSettings = {
      enabled: body.enabled,
      agreedAt: turningOn ? new Date().toISOString() : body.enabled ? before.agreedAt : null,
      agreedBy: turningOn ? org.email : body.enabled ? before.agreedBy : null,
      model: body.model,
      monthlyCapUsd: Math.round(body.monthlyCapUsd * 100) / 100,
    };
    await saveAiSettings(org, next);
    const what = turningOn ? 'Turned AI help on' : before.enabled && !next.enabled ? 'Turned AI help off' : 'Updated AI help settings';
    await audit(org, 'settings.update', 'Setting', 'ai', what, before, next);
    res.json({ settings: next });
  }),
);

/** The latest calls, newest first, with what was sent and what came back. */
aiRouter.get(
  '/calls',
  ah(async (req, res) => {
    const org = req.user!;
    const rows = await prisma.aiCall.findMany({
      where: { organizationId: org.organizationId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    res.json({
      calls: rows.map((r) => ({
        id: r.id,
        feature: r.feature,
        model: r.model,
        status: r.status,
        entityType: r.entityType,
        entityId: r.entityId,
        inputTokens: r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens,
        outputTokens: r.outputTokens,
        costUsd: r.costMicros / 1_000_000,
        prompt: r.prompt,
        answer: r.answer,
        error: r.error,
        createdBy: r.createdBy,
        createdAt: r.createdAt,
      })),
    });
  }),
);

const summaryBody = z.object({ kind: z.enum(['time-off', 'shift-request']), id: z.string().min(1).max(64) });

/**
 * A short summary of one waiting request. Answers 200 either way: { status: 'OK', summary, points }
 * or { status: <why not>, message }, so the page can just show the plain request instead.
 */
aiRouter.post(
  '/summary',
  ah(async (req, res) => {
    const org = req.user!;
    const { kind, id } = summaryBody.parse(req.body);
    const settings = await getAiSettings(org);
    const problem = serverAiProblem();
    if (problem) return res.json({ status: 'SERVER', message: problem });
    if (!settings.enabled) return res.json({ status: 'OFF', message: 'AI help is off.' });

    const { entityType, facts } = await factsFor(org, kind, id);
    const versionKey = fingerprint(facts);
    const cached = await cachedSummary(org, entityType, id, versionKey);
    if (cached) return res.json({ status: 'OK', ...cached, cached: true });

    try {
      await assertAiReady(org, settings);
    } catch (e) {
      if (e instanceof AiUnavailable) return res.json({ status: e.reason, message: e.message });
      throw e;
    }
    const result = await makeSummary(org, settings, entityType, id, facts);
    if (!result.ok) return res.json({ status: result.status, message: result.message });
    res.json({ status: 'OK', ...result.value, cached: false, model: result.model });
  }),
);

const askBody = z.object({ question: z.string().trim().min(3, 'Type a question.').max(500, 'Keep the question under 500 characters.') });

/**
 * Ask a question in plain words. Claude answers using only read-only lookups run inside this
 * business. Answers 200 either way: { status: 'OK', answer, lookups } or { status: <why not>, message, lookups }.
 */
aiRouter.post(
  '/ask',
  ah(async (req, res) => {
    const org = req.user!;
    const { question } = askBody.parse(req.body);
    const settings = await getAiSettings(org);
    try {
      await assertAiReady(org, settings);
    } catch (e) {
      if (e instanceof AiUnavailable) return res.json({ status: e.reason, message: e.message, lookups: [] });
      throw e;
    }
    const result = await askQuestion(org, settings, question, org.email);
    const lookups = result.lookups.map((l) => ({ label: l.label, input: l.input, ok: l.ok }));
    if (!result.ok) return res.json({ status: result.status, message: result.message, lookups });
    res.json({ status: 'OK', answer: result.answer, lookups, model: result.model });
  }),
);
