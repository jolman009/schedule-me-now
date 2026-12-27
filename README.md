# schedule-me-now — 24/7 Shift Scheduler

A shift-scheduling web app for small businesses whose site must **never be unattended**. Anyone can sign up, verify their email, and set up their business; each business has its own staff, schedule, rules and time zone, kept completely separate from every other business.

It It shows every minute of the week, flags any gap with exact start and end times, and treats early arrivals for overnight shifts as planned handoff overlap. It records the hours for pay review but never counts them as a conflict.

- **Stack:** React + TypeScript (Vite) · Node/Express · Prisma + PostgreSQL (Docker locally, Supabase in production) · deployed to Vercel by GitHub Actions
- **Sign-in:** Supabase Auth (email + password or Google, email verification, password resets and invitations by email)
- **Time zone:** each business chooses one (default `America/Chicago`). All times are stored in UTC and shown in the business's time zone.
- **Tests:** 34 unit tests for the core time and coverage logic, plus 55 API, security and business-isolation tests
- **What's next:** see [ROADMAP.md](ROADMAP.md) (custom shift blocks and opening hours come next)

---

## 1. Architecture

```
┌────────────────────────┐      /api (JSON, token)    ┌──────────────────────────┐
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
                                                       Prisma ────┘──▶ PostgreSQL (Supabase)
```

Sign-up, sign-in, email verification and password resets run in the browser against **Supabase Auth**. The browser sends its Supabase access token with every API call; the server verifies it against Supabase's public signing keys, then looks the person up in its own `User` table to find their business and role. Every database query is filtered by that business (`organizationId`), so one business can never read or change another's data — `server/test/tenancy.test.ts` tries.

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
| `server/src/infra.ts` | Config, Prisma client, sign-in checks and roles, errors, audit log |
| `server/src/supabase.ts` | Verifies Supabase access tokens; invitations, reset emails and sign-in removal via Supabase's admin API |
| `server/src/schedule.ts` | Maps database rows to core types; coverage; gap guard; week generation |
| `server/src/notify.ts` | **Stubbed** email/SMS (saved to the DB and printed to the console) |
| `server/src/routes/*.ts` | REST API (auth, workers, templates, schedule, reports and exports, admin) |
| `server/test/*.test.ts` | API integration tests (separate `shifts_test` database), including `tenancy.test.ts` (one business can't touch another's data) and `onboarding.test.ts` (sign-up, invitations) |
| `server/test/security.test.ts` | Fails if any table is left readable through Supabase's public API |
| `server/prisma/migrations/` | Database migrations, applied to Supabase on every deploy |
| `.github/workflows/deploy.yml` | CI/CD: test → migrate Supabase → deploy to Vercel |
| `Dockerfile` | The container Vercel builds and runs (`vercel.json` sets the Container preset) |
| `server/build.mjs` | Compiles the server to `server/dist/index.js` so production starts with plain `node` (about twice as fast as compiling TypeScript at startup) |
| `web/src/pages/*.tsx` | Schedule, Workers, Templates, Reports, Activity (audit + notifications), Settings, Admins, Time off, Shift requests, My shifts; `AccountPages.tsx` has the landing page, sign-in, sign-up, forgot/set password and "set up your business" |
| `web/src/components/*.tsx` | WeekView, MonthView, ShiftDialog, Coverage timeline and GAP alerts, toasts and modal |

### API summary (all under `/api`; supervisor-only unless noted)

| Method & path | Purpose |
|---|---|
| `GET /public-config` | Supabase URL and publishable key for the browser (public) |
| `GET /auth/me`, `POST /auth/onboarding` | Who am I; create a business as its owner (any signed-in person) |
| `GET/PUT /admin/business` | Business name and time zone |
| `GET/POST/DELETE /admin/users…` | Invite, reset or remove admins (the owner can't be removed) |
| `POST /workers/:id/invite`, `…/send-password-reset`, `DELETE /workers/:id/sign-in` | Worker sign-ins by email |
| `GET /me/shifts?from&to` | Worker's own shifts, read-only (any role) |
| `GET/POST /me/clock`, `GET /me/clock/history?from&to` | Worker clock in/out and breaks, for the Stratos Workforce app (workers) |
| `GET /punches?from&to` | Clock-in sessions with their shift and how late or early they were |
| `GET/POST /me/time-off`, `POST /me/time-off/:id/cancel` | Worker's own time off and requests (pending until an admin decides), with when it was decided or cancelled and the worker's shifts during it |
| `GET /me/alerts`, `POST /me/alerts/:id/read`, `POST /me/alerts/read-all` | Worker's in-app alerts: shift changes and time-off decisions |
| `GET/PATCH /me/profile` | Worker's own profile; they can change their phone and the alerts switch |
| `GET /me/open-shifts` | Shifts in the next two weeks that still need people, for a worker to pick up |
| `POST /me/assignments/:id/callout` | Worker calls out of their own shift (takes effect at once; admins are told and the shift is offered to replacements) |
| `GET /me/swap-options?assignmentId` | Coworkers' shifts a worker could swap one of theirs for |
| `GET/POST /me/shift-requests`, `POST /me/shift-requests/:id/{cancel,accept,decline}` | Worker pickup and swap requests (a swap waits for the coworker to accept, then for an admin) |
| `GET /time-off?status`, `POST /time-off/:id/approve`, `POST /time-off/:id/deny` | Admin review of time-off requests, with overlapping shifts |
| `GET /shift-requests`, `POST /shift-requests/:id/{approve,deny}` | Admin review of pickups and swaps (approval runs the normal scheduling checks) |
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
| `GET /admin/export` | Download all data: one zip with a JSON copy and spreadsheet files |

---

## 4. Tests

```bash
npm test
```

This runs both suites: `packages/core` (34 tests) and `server` (55 tests against a separate `shifts_test` Postgres database, so your dev data is never touched). Start the local database first (see below). In GitHub Actions the tests use a throwaway Postgres inside the runner.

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

You need Node.js 22+, Docker (for a local PostgreSQL), and a Supabase project for sign-in. The free plan is fine; you can use your production project's Auth or create a second "dev" project. Your local data stays in the Docker database either way; only sign-ins live in Supabase.

Start the database:

```bash
docker compose up -d
```

The first time, create the test database too:

```bash
docker compose exec db createdb -U postgres shifts_test
```

Copy the environment file, then fill in `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY` from your Supabase project (Project Settings → API Keys):

```bash
cp server/.env.example server/.env
```

Every setting is described in [docs/environment.md](docs/environment.md). The server checks them when it starts and stops with a message naming any that is missing or wrong.

In Supabase → Authentication → URL Configuration, add `http://localhost:5173/**` to the **Redirect URLs**, so email links can come back to your computer.

Install dependencies, create the tables (from `server/prisma/migrations`), and load the demo data. Put your own email in `SEED_OWNER_EMAIL` so you can open the demo business:

```bash
SEED_OWNER_EMAIL=you@example.com npm run setup
```

```bash
npm run dev
```

Then open http://localhost:5173, choose **Create an account**, and sign up with that email. After you click the link in the confirmation email, you're the owner of the **Demo Business**. Sign up with any other email to see a brand-new, empty business instead.

The tests don't need Supabase: they mint their own tokens and use a fake of Supabase's admin API.

### Accounts

- **Sign up:** anyone can create an account from the landing page. They must confirm their email, then name their business, enter their own name, and choose its time zone and the day its week starts on (Sunday by default). They become its **owner**.
- **Business settings** (Settings page): name, time zone, and **week starts on**. The week start sets the calendar's first column, which days "Generate this week" creates, and the 7 days used for weekly hours, overtime and reports. Existing businesses keep Monday.
- **Two or more people in the same hours:** shifts with exactly the same start and end share one card on the schedule, with a row per person. **+ Add person** on the card puts someone on one of those shifts, or on a different job at the same hours, in one step.
- **Delete a shift:** click the shift, then **Delete shift**. If removing it would leave the site unattended, you get the GAP warning first.
- **Workers:** add a worker with an email address, then Workers → **Sign-in… → Send invitation**. They get an email, choose a password, and see only their own shifts. The same dialog sends a password-reset email or removes their sign-in.
- **Admins:** the **Admins** page invites more admins, sends reset emails, or removes them. The owner can't be removed, you can't remove yourself, and there's always at least one admin.
- **Forgot password:** "Forgot password?" on the sign-in page sends a reset link. Signed-in people can use **Change password** in the header.
- **Removing someone** deletes their Supabase sign-in and signs them out: the server checks the account on every request.
- **Accounts from before email sign-in** (when the app had its own passwords) are kept. The first time that person signs up with the same email and confirms it, they're linked to their existing account and business.
- Invitations, resets and admin changes are recorded in the audit log.

### Removing data

- **Each business is separate.** A new sign-up gets its own empty business; nothing is shared.
- **Start fresh** (bottom of the Admins page) removes every worker and their sign-ins, all shifts, assignments, time off and notifications, plus the demo `supervisor@example.com` account, **in your business only**. It keeps admin accounts, shift templates, rules and the audit log. You must type `DELETE ALL DATA` to confirm.
- **Delete a worker** (Workers page → **Delete**) permanently removes the worker, their sign-in, availability, time off and every shift they worked, so their hours leave the reports. If their upcoming shifts would leave the site unattended, you get the GAP warning first. To keep someone's history, set them to **Inactive** instead (Edit → Status).

The seed creates a **Demo Business** starting at the **current week**:
- **This week** has one intentional **GAP** (Wednesday 4pm–12am is unfilled) and Ben's **early start** (his Tuesday 12am shift starts Monday 8pm).
- **Next week** is fully staffed and shows **100% coverage**.

To reset the demo data at any time:

```bash
SEED_OWNER_EMAIL=you@example.com npm run db:seed -w server
```

The seed **deletes all data, for every business**. It refuses to run against anything except a local database unless you add `SEED_CONFIRM=yes`. Never run it against a database with real businesses in it.

### Changing the database schema

Edit `server/prisma/schema.prisma`, then create a migration file:

```bash
npm run db:migrate:new -w server -- --name describe_your_change
```

Review the SQL it creates. **If you added a table, add `ALTER TABLE "YourTable" ENABLE ROW LEVEL SECURITY;` to that migration** (the security test fails otherwise). Then apply it locally and commit the migration folder:

```bash
npm run db:migrate
```

The deploy workflow applies it to Supabase automatically.

---

## 6. Deploy: GitHub → Supabase → Vercel

Every push to `main` runs `.github/workflows/deploy.yml`:

1. **Test:** typecheck, all tests (against a throwaway Postgres in the runner), and a web build. If anything fails, nothing is deployed.
2. **Migrate:** `prisma migrate deploy` applies any new migrations to Supabase. It never deletes data and skips migrations that already ran.
3. **Deploy:** `vercel deploy --prod`. Vercel builds the `Dockerfile` and serves the app as an auto-scaling container. One container serves both the API and the React app.

Pull requests only run step 1. `vercel.json` turns off Vercel's own deploy-on-push, so deploys always come from the workflow, after the database is migrated.

### One-time setup

**1. Supabase:** Project Settings → Database → **Connect**, and copy two strings (replace `[YOUR-PASSWORD]` with your database password):
- **Transaction pooler** (port **6543**). Add `?pgbouncer=true&connection_limit=1` to the end. This is `DATABASE_URL`.
- **Session pooler** (port **5432**). This is `DIRECT_URL`, used only for migrations. Don't use "Direct connection": it's IPv6-only unless you buy Supabase's IPv4 add-on, and GitHub's runners can't reach it.

The Supabase↔GitHub integration isn't needed: it runs Supabase's own migration tool, which would conflict with Prisma's.

**2. Vercel:**
- Import the GitHub repo as a new project. Leave the build settings empty. `vercel.json` sets the **Container** framework preset, so Vercel builds the `Dockerfile` instead of treating the repo as a static site.
- Settings → Environment Variables (Production):
  - `DATABASE_URL`: the pooler string with the suffix
  - `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`: from Supabase → Project Settings → API Keys
  - `APP_URL`: your site's address, e.g. `https://schedule-me-now.vercel.app`
  - `CORS_ORIGIN`: the worker app's address, e.g. `https://stratos-workforce.vercel.app`
  - `SITE_TZ=America/Chicago` (the default offered to new businesses)
  - `JWT_SECRET` is no longer used; you can delete it.
- Create a token under Account Settings → Tokens.
- On your computer, in the project folder, run `npx vercel@65.8.0 link`. It creates `.vercel/project.json` containing `orgId` and `projectId`. That folder is git-ignored.

**3. GitHub:** repo Settings → Secrets and variables → Actions → **New repository secret**, and add:

| Secret | Value |
|---|---|
| `DATABASE_URL` | Supabase Transaction pooler string + `?pgbouncer=true&connection_limit=1` |
| `DIRECT_URL` | Supabase Session pooler string |
| `VERCEL_TOKEN` | the token from step 2 |
| `VERCEL_ORG_ID` | `orgId` from `.vercel/project.json` |
| `VERCEL_PROJECT_ID` | `projectId` from `.vercel/project.json` |

The deploy job uses a GitHub **environment** named `production`, which is created automatically on the first run. Under Settings → Environments → production you can require your approval before each deploy.

**4. First deploy:** push to `main`, or open the Actions tab → *Test and deploy* → **Run workflow**. Watch it in the Actions tab.

**5. Supabase Auth settings** (Supabase dashboard → Authentication):
- **URL Configuration:** Site URL = your `APP_URL`; Redirect URLs = `https://<your site>/**` (and `http://localhost:5173/**` for local development).
- **Sign In / Providers → Email:** keep **Confirm email** on.
- **Emails → SMTP Settings:** turn on **custom SMTP** (for example Resend, Postmark or SendGrid, sending from your own domain). Supabase's built-in email only reaches members of your Supabase team and sends a handful per hour, so real customers won't get their confirmation emails without it.
- **JWT Keys:** the newer asymmetric signing keys are recommended. If the project still uses the legacy shared secret, also set `SUPABASE_JWT_SECRET` in Vercel.

**6. Google sign-in** (optional). Do these in order; the button stays hidden until the last one:
- **Google Cloud** (console.cloud.google.com → your project → Google Auth Platform): fill in the app name and support email, choose **External** users, and publish the app so it isn't limited to test users. Only the basic scopes are needed: `openid`, email and profile.
- **Google Cloud → Clients → Create client → Web application:** under *Authorized redirect URIs* add `https://<your project>.supabase.co/auth/v1/callback`. Copy the client ID and secret.
- **Supabase → Authentication → Sign In / Providers → Google:** turn it on and paste both in. Keep the secret out of Git and chat.
- **Supabase → Authentication → URL Configuration → Redirect URLs:** allow this site and the worker site, e.g. `https://schedule-me-now.vercel.app/**` and `https://stratos-workforce.vercel.app/**`.
- **Vercel:** set `GOOGLE_SIGN_IN` to `true` for Production and redeploy.
- **Check with real accounts:** an existing admin, an existing worker, an invitation that hasn't been accepted, and a Gmail nobody invited.

**7. Demo data:** don't seed production. Sign up on the live site instead; each new account gets its own empty business.

### Running the container elsewhere

The `Dockerfile` also runs on any other container host:

```bash
docker build -t schedule-me-now .
```

```bash
docker run -p 4000:4000 -e PORT=4000 -e DATABASE_URL=postgresql://… -e SUPABASE_URL=… -e SUPABASE_PUBLISHABLE_KEY=… -e SUPABASE_SECRET_KEY=… -e APP_URL=… schedule-me-now
```

**Before using this with real staff:**
- Replace `deliver()` in `server/src/notify.ts` with a real email/SMS provider (for example SendGrid or Twilio).
- Set up custom SMTP in Supabase (step 5), or sign-up emails won't arrive.
- Add terms of service and a privacy policy, and consider CAPTCHA on sign-up (Supabase supports hCaptcha and Turnstile).
