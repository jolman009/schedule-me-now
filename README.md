# schedule-me-now — 24/7 Shift Scheduler

A shift-scheduling web app for a site that must **never be unattended**. It shows every minute of the week, flags any gap with exact start and end times, and treats early arrivals for overnight shifts as planned handoff overlap. It records the hours for pay review but never counts them as a conflict.

- **Stack:** React + TypeScript (Vite) · Node/Express · Prisma (SQLite locally, PostgreSQL in production)
- **Time zone:** the site runs on `America/Chicago`. All times are stored in UTC and shown in Chicago time.
- **Tests:** 34 unit tests for the core time and coverage logic, plus 9 API integration tests

---

## 1. Architecture

```
┌────────────────────────┐      /api (JSON, JWT)      ┌──────────────────────────┐
│  web/  React + Vite    │  ───────────────────────▶  │  server/  Express        │
│  week / month views,   │                            │  routes → schedule.ts    │
│  drag & drop, dialogs  │                            │  auth, audit, notify     │
└──────────┬─────────────┘                            └──────────┬───────────────┘
           │ imports                                             │ imports
           ▼                                                     ▼
     ┌──────────────────────────────────────────────────────────────────┐
     │  packages/core   (pure TypeScript, no I/O, fully unit-tested)     │
     │  time.ts       wall-clock ↔ UTC, DST-safe arithmetic             │
     │  templates.ts  generate a week from templates, validate the chain │
     │  coverage.ts   sweep-line coverage, gaps, "new gaps" diff         │
     │  assignments.ts actual vs official times, early starts, handoffs  │
     │  validation.ts double-booking, rest, overtime, nights, availability│
     │  replacements.ts ranking for call-outs, weekly reports            │
     │  display.ts    split overnight shifts across calendar days        │
     └──────────────────────────────────────────────────────────────────┘
                                                                  │
                                                       Prisma ────┘──▶ SQLite / PostgreSQL
```

The **midnight-crossing and coverage logic lives only in `packages/core`**. The server and the browser both import it, so the gap shown in the UI comes from the same code the tests check.

### Data model (ER diagram)

```
User ───────────────┐ 0..1            ShiftTemplate (configurable, never hardcoded)
 id, email, name     │                  id, name, dayOfWeek(1=Mon..7=Sun), startTime "HH:mm",
 passwordHash, role  │                  durationMinutes (wall clock), crossesMidnight,
 (SUPERVISOR|WORKER) │                  earlyStartAllowed, maxEarlyStartMinutes, active
 workerId ───────────┤                          │ 1
                     ▼ 1                        │
Worker ───────────────────────────┐             ▼ 0..*
 id, name, phone, email,           │        Shift (one concrete instance per week)
 maxWeeklyHours, color, active     │         id, templateId?, name, weekStart (local Monday),
   │ 1            │ 1              │         localDate (day it STARTS on), startUtc, endUtc, notes
   ▼ 0..*         ▼ 0..*           │                │ 1
Availability   TimeOff             │                ▼ 0..*
 dayOfWeek,     startUtc,          └──────────▶ Assignment
 startTime,     endUtc,             1     0..*   id, shiftId, workerId,
 endTime        reason                           status (ASSIGNED|CALLED_OUT),
 (end<=start                                     actualStartUtc?, actualEndUtc?,  ◀── early start lives HERE,
  wraps past                                     earlyStartReason, calloutReason       not on the template
  midnight)
                                    AuditLog: who (userId/email), action, entity, summary, before/after JSON, when
                                    Notification: channel (EMAIL|SMS), recipient, subject, body, kind, status=STUBBED
                                    Setting: key "rules" → JSON validation config
```

Key decisions:
- **Templates are stored in the database.** Only the seed script knows the default shifts.
- **Shifts are generated per week** from the templates. That lets you remove or shorten one week's shift (which shows the gap) without touching the template.
- **Early starts are stored on the Assignment** (`actualStartUtc`). The official times always come from the shift, so an early start never changes the template.

---

## 2. The coverage and gap algorithm

**Step 1 — Generate shifts using wall-clock arithmetic.** A template says "Saturday 20:00 for 720 minutes". The end time is calculated on the *local clock* (20:00 + 12h = 08:00 the next day), then converted to UTC. On daylight-saving nights the real length becomes 11h (spring forward) or 13h (fall back). The chain still has no gaps: each shift ends at exactly the instant the next one starts. Durations, hours, and coverage all use **real elapsed time** (UTC instants).

**Step 2 — Find who is actually on site.** Each assignment covers `[actualStart ?? officialStart, actualEnd ?? officialEnd)`.
- An **early start** moves the start earlier, so it can only *add* coverage.
- A late arrival or early departure shrinks the interval, and the gap appears.
- Called-out assignments add nothing.

**Step 3 — Sweep the timeline** (`computeCoverage`):
1. Clip every interval to the window.
2. Collect every start and end as a boundary, then sort and remove duplicates.
3. Between two neighbouring boundaries the head-count is constant, so count it once per segment.
4. Segments with 0 people are **GAPS** (touching ones are merged). Segments with 2 or more are **overlaps**, such as a planned handoff.
5. `coverage% = covered minutes ÷ total minutes`, rounded **down**. So "100%" appears only when there are zero uncovered minutes.

Because everything is a UTC instant, 23-hour and 25-hour days need no special cases.

**Step 4 — Guard changes** (`newGapsIntroduced`). Before deleting or shortening a shift, unassigning, or editing actual times, the server compares coverage *before* and *after* the change around the affected time. Any brand-new gap is returned with its exact times:
- `gapPolicy: "warn"` (the default) → HTTP 409. The UI shows the gap and asks "Create gap anyway?".
- `gapPolicy: "block"` → HTTP 409, and the change is refused.

A call-out is always allowed, because it's a fact rather than a choice. It reopens the shift, notifies the supervisor, and suggests replacements.

**Window shown in the week view:** Monday 12:00 AM → **next Monday 8:00 AM**. That includes every visible minute, *plus* the whole Sunday 8pm–Monday 8am shift, so removing it shows the complete gap (Sun 8pm → Mon 8am) instead of cutting it off at midnight. The month view measures only weeks that have a generated schedule, so weeks you haven't created yet don't show up as one giant gap.

**Early-start display:** the early part `[actualStart, officialStart)` is drawn as a purple striped block labelled **"early start (pay/overtime review)"**. Any overlap with another worker is listed as **"planned handoff overlap — not a conflict"**. Double-booking only checks the *same* worker.

**Overnight display:** `splitByLocalDay` cuts a shift at each local midnight. "Sat 8pm → Sun 8am" is drawn in the Saturday column (8pm–12am, "continues →") *and* the Sunday column (12am–8am, "↳ from Sat"). The phone layout lists it under both days. A shift still belongs to the day it starts on (`localDate`).

---

## 3. Code map

| Path | What it is |
|---|---|
| `packages/core/src/*.ts` | The scheduling engine (see the diagram above) |
| `packages/core/test/*.test.ts` | Required tests: 168h chain, no Sun/Mon 12am shift, removing shifts, early start, DST, weekday/weekend changeovers |
| `server/prisma/schema.prisma` | Database schema |
| `server/prisma/seed.ts` | 8 workers, 2 weeks, 1 intentional gap, 1 early start |
| `server/src/infra.ts` | Config, Prisma client, JWT auth and roles, errors, audit log |
| `server/src/schedule.ts` | Maps database rows to core types; coverage; gap guard; week generation |
| `server/src/notify.ts` | **Stubbed** email/SMS (saved to the DB and printed to the console) |
| `server/src/routes/*.ts` | REST API (auth, workers, templates, schedule, reports and exports, admin) |
| `server/test/api.test.ts` | API integration tests (separate `test.db`) |
| `web/src/pages/*.tsx` | Schedule, Workers, Templates, Reports, Activity (audit + notifications), Rules, My shifts, Login |
| `web/src/components/*.tsx` | WeekView, MonthView, ShiftDialog, Coverage timeline and GAP alerts, toasts and modal |

### API summary (all under `/api`; supervisor-only unless noted)

| Method & path | Purpose |
|---|---|
| `POST /auth/login`, `GET /auth/me` | Sign in (any role) |
| `GET /me/shifts?from&to` | Worker's own shifts, read-only (any role) |
| `GET /shifts?from&to`, `GET /coverage?from&to` | Calendar data and the coverage engine |
| `POST /weeks/:monday/generate` | Create a week's shifts from templates |
| `POST /shifts`, `PATCH /shifts/:id`, `DELETE /shifts/:id[?force=true]` | Extra, edited, or removed shifts (gap-guarded) |
| `GET /shifts/:id/candidates` | Ranked workers, with conflict flags |
| `POST /shifts/:id/assignments` | Assign (dropdown or drag-and-drop) |
| `PATCH /assignments/:id`, `DELETE /assignments/:id` | Actual times, reassign, unassign (gap-guarded) |
| `POST /assignments/:id/callout` | Call-out, which returns ranked replacements |
| `POST /assignments/swap` | Swap two workers' shifts (both directions validated) |
| `GET /reports/weekly?week=` | Hours per worker, overtime risk, early-start hours, coverage % |
| `GET /reports/export/{csv,ics,pdf}?from&to` | Exports (workers only get their own) |
| `GET /admin/audit`, `GET /admin/notifications`, `GET/PUT /admin/settings` | Audit log, notification log, rules |

---

## 4. Tests

```bash
npm test
```

This runs both suites: `packages/core` (34 tests) and `server` (9 API tests against a separate `server/prisma/test.db`).

The required scenarios are in `packages/core/test/`:

| Requirement | Test |
|---|---|
| Generated week covers 168h, no overlaps or gaps | `week.test.ts` › *covers all 168 hours…* |
| No Sunday or Monday 12am–8am shift | `week.test.ts` › *does not generate a Sunday or Monday 12am–8am shift* |
| Remove Sunday 8pm → gap Sun 8pm–Mon 8am | `week.test.ts` › *removing the Sunday 8pm shift…* |
| Remove Saturday 12am → gap Sat 12am–8am | `week.test.ts` › *removing the Saturday 12am shift…* |
| Tuesday 12am shift with Monday 8pm early start | `early-start-dst.test.ts` › *early start: …* (6 tests) |
| Spring-forward and fall-back durations and coverage | `early-start-dst.test.ts` › *daylight saving transitions* |
| Weekday→weekend and Sunday→Monday changeovers | `week.test.ts` › *weekday ↔ weekend and Sunday → Monday transitions* |

---

## 5. Run it locally

You need Node.js 22 or newer.

```bash
cp server/.env.example server/.env
```

```bash
npm run setup
```

That installs dependencies, creates the SQLite database, and loads the seed data.

```bash
npm run dev
```

Then open http://localhost:5173. The API runs on port 4000, and Vite forwards `/api` to it.

**Logins** (password `password123` for all):
- `supervisor@example.com` can edit everything.
- `alice@example.com`, `ben@example.com`, … `hank@example.com` are workers with a read-only view of their own shifts.

The seed starts at the **current week**:
- **This week** has one intentional **GAP** (Wednesday 4pm–12am is unfilled) and Ben's **early start** (his Tuesday 12am shift starts Monday 8pm).
- **Next week** is fully staffed and shows **100% coverage**.

To reset the demo data at any time:

```bash
npm run db:reset
```

---

## 6. Deploy (PostgreSQL)

1. Create a PostgreSQL database (Neon, Supabase, Render, Railway, RDS…).
2. Switch the Prisma provider to PostgreSQL:
   ```bash
   npm run db:postgres -w server
   ```
3. Set these environment variables on your host: `DATABASE_URL=postgresql://…`, a long random `JWT_SECRET`, `NODE_ENV=production`, and `CORS_ORIGIN` (only needed if the web app is served from a different domain).
4. Build the web app and create the tables:
   ```bash
   npm ci && npm run build
   ```
   ```bash
   npx -w server prisma db push && npx -w server prisma generate
   ```
5. Optionally load the demo data with `npm run db:seed -w server`. **This wipes existing data**, so don't run it against real data.
6. Start the server with `npm start`. Express serves both the API and the built React app from one port (`PORT`, default 4000).

A `Dockerfile` is included. It works on any container host (Render, Fly.io, Railway, Cloud Run):

```bash
docker build -t schedule-me-now .
```

```bash
docker run -p 4000:4000 -e DATABASE_URL=postgresql://… -e JWT_SECRET=… schedule-me-now
```

**Before using this with real staff:**
- Replace `deliver()` in `server/src/notify.ts` with a real email/SMS provider (for example SendGrid or Twilio).
- Change the demo passwords.
- Consider moving login tokens from `localStorage` to HTTP-only cookies.
