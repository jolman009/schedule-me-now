# Roadmap

What's built, what's next, and why. Newest decisions at the top of each section.

## Next: let each business define its own shift blocks

**Today:** every new business gets the same weekly pattern, the 24/7 "8-8-8 on weekdays, 12-12 on weekends" blocks. An admin can already edit, add or turn off templates on the **Templates** page, but the app assumes the business is staffed around the clock: any uncovered minute is a GAP.

**Goal:** a small business (a café open 7am–6pm, a shop closed on Sundays) can describe its own week and get alerts that match it.

Planned work:

1. **Opening hours (coverage hours).** Each business sets the hours it needs covered per weekday, for example Mon–Fri 7am–6pm, Sat 8am–2pm, closed Sunday. The coverage engine only reports GAPs inside those hours. 24/7 stays the default, so the current behaviour doesn't change for existing businesses.
2. **Choose a starting pattern at sign-up:** "24/7 (three 8-hour shifts)", "24/7 (two 12-hour shifts)", "Day shifts only (opening hours)", or "Start empty".
3. **A friendlier shift-block editor:** build a block once ("Opening, 6:30am–2pm") and tick the days it repeats, instead of one template per weekday. Show the week as a strip so overlaps and holes are visible while editing.
4. **Staff per block:** how many people a block needs (for example 2 baristas at lunch). Coverage then means "enough people", not just "someone".
5. **Later:** roles or positions (barista, cashier), so a block needs a particular role.

### Research: how comparable apps handle shifts (first notes, to be checked)

Popular small-business schedulers (When I Work, Homebase, 7shifts, Deputy, Sling) mostly share these ideas. Confirm each against their current help pages before designing:

- **Shift templates.** Saved start/end times with a role, reused when building a week.
- **Copy last week, or schedule templates.** Copy a past week, or save a whole week as a template.
- **Open shifts.** Unassigned shifts that staff can claim, often with manager approval.
- **Operating hours, or labor demand.** The business sets opening hours or forecast demand per hour; some apps suggest how many staff each hour needs.
- **Roles or positions.** Shifts belong to a position; only qualified staff are suggested.
- **Breaks.** Paid or unpaid breaks inside a shift, which affect hours and overtime.

Schedule Me Now already covers copying a week (generate from templates), open shifts with ranked replacements, and gap alerts. Its biggest missing pieces for a small business are **opening hours** and **staff counts per block**, so those come first.

## Before inviting real customers

- [ ] **Custom SMTP in Supabase** (Resend, Postmark or SendGrid, sending from your own domain). The built-in email only reaches your own Supabase team.
- [ ] **Terms of service and a privacy policy**, linked from the landing and sign-up pages.
- [ ] **CAPTCHA on sign-up** (Supabase supports hCaptcha and Cloudflare Turnstile) once sign-ups are public.
- [ ] **Real notifications.** Replace the stub in `server/src/notify.ts` with email or SMS, so staff hear about call-outs and swaps.
- [ ] **Remove the legacy password columns** (`User.passwordHash`, `mustChangePassword`, `passwordChangedAt`) once every pre-Supabase account has linked.

## Later ideas

- **Billing** (for example Stripe subscriptions) if the app becomes a paid product: a free trial, then per-business plans.
- **Staff self-service:** workers set their availability and offer or pick up shifts from their phone. (Time off requests, alerts and profile are done through the Stratos Workforce app.)
- **Mobile-friendly "My shifts"** and add-to-calendar subscription links.
- **More than one location** per business.
- **Delete my business** (owner only), with a final export.

## Done

- **Worker sign-in link (Dec 2026).** The landing page and the sign-in page point workers to the Stratos Workforce site to see their shifts and clock in.
- **Push alerts on the admin site (Dec 2026).** Account menu (and the phone menu) → **Alerts on this device**: turn alerts on or off for this phone or computer, and send a test alert. The page explains when alerts can't work here (browser can't do it, iPhone needs Add to Home Screen first, blocked in browser settings, not set up on the server). The service worker shows each alert and opens the right page when it is tapped (Time off, Shift requests or Needs attention; only pages on this site). Signing out turns alerts off on that device. `web/src/push.ts` holds the browser side.
- **Push alerts, server side (Dec 2026).** The server can send phone and desktop alerts (Web Push). Each device that turns alerts on is saved per person and per app (`PushSubscription`: "admin" for this site, "worker" for Stratos) and removed when its push service says it is gone. Admins get new time-off requests and cancellations, pickup and swap requests, call-outs and open shifts; workers get the same messages as their Alerts inbox, only while their Notifications switch is on. Alerts are encrypted end to end and never hold a request up for more than about 4 seconds. Endpoints: `GET /api/push/key`, `POST`/`DELETE /api/push/subscriptions`, `POST /api/push/test`. Off until `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` are set. The Stratos switch comes next.
- **Offline page and faster repeat visits (Dec 2026).** A small service worker (`web/public/sw.js`, production builds only) keeps the app's own built files and icons, and shows `offline.html` when a page can't load with no connection; that page reloads by itself once you're back online. It never stores `/api/` responses or anything from other sites, so business data always comes fresh from the server. Bump `VERSION` in `sw.js` to clear every old copy.
- **Fuller app manifest (Dec 2026).** `site.webmanifest` adds an id, scope, language, categories, maskable icons (logo kept inside the safe zone), home-screen shortcuts (Schedule, Needs attention, Time off, Time punches) and phone and desktop screenshots for the install prompt. Screenshots use sample data and live in `web/public/screenshots/`.
- **Admin site on phones (Dec 2026).** Time punches, Activity, Time off's recent decisions and the weekly report's worker table show each row as a labelled card (empty values left out) instead of a squeezed table. Activity's filters fold behind a Filters button; the schedule's coverage bar and legend fold behind Coverage details (the % and GAP warnings stay); shift cards show just the times, the worker and the shift; report numbers sit two to a row.
- **Account menu (Dec 2026).** On wide screens your name, Change password and Sign out sit behind one Account button, so the page links fit on one row from 1500px wide; between 1101 and 1499px the links get their own tidy second row. Works with the keyboard (arrows, Escape) and closes on an outside click.
- **Delete this business (Dec 2026).** The owner can close the account from the Admins page: a dialog shows what will be removed, offers "Download all data" first and asks for the business name. It deletes every admin and worker sign-in, then the business and all its records, and signs everyone out. Limited to 5 tries an hour.
- **Terms and privacy pages (Dec 2026).** Public `/terms` and `/privacy` pages, linked from the landing page, sign-up, the sign-in pages and the worker app's sign-in screen. They describe what is stored, who processes it (Supabase, Vercel, and Anthropic only when AI help is on), how long it is kept and how to export or delete it. The owner's name, contact email, governing law, data location and effective date live in `web/src/legal.ts`; until they are filled in, both pages show a Draft notice. The text is a plain-language starting point, not legal advice: a lawyer's review is recommended.
- **Smaller server image (Dec 2026).** The Dockerfile now builds in two stages. The image Vercel stores keeps only the bundled server, the built web app and the server's runtime packages (about 170 MB of packages instead of 445 MB), so each deploy uses far less of the container registry.
- **Ask in plain words (Dec 2026).** When AI help is on, the Reports page has an **Ask** box for questions like “Who worked the most overtime last month?” or “Who is off next Friday?”. The AI never writes database queries: it can only use five read-only lookups (workers, shifts, hours by worker, time off, activity log) that run inside your business, at most 6 per question. Hours are the same numbers as the Reports page. Each answer lists what it looked up, and questions it can't answer from the data get “I can’t answer that from the schedule data.” Every question is in the AI call log with its lookups, under the same monthly limit.
- **AI request summaries (Dec 2026).** An **AI help** section in Settings, off until the business owner turns it on and agrees to what is sent. When on, each time-off and shift request on Needs attention gets a short summary written by Claude (Opus 5.5, or the cheaper Haiku 5.5): the shifts it affects, whether a shift would be short, who could cover, and any time-off rule warnings. Worker emails and phone numbers are never sent. A summary is written once per version of the request and reused. Every call is listed in Settings with what was sent and what came back, and kept for 30 days. A monthly spending limit (default $5) and an hourly limit stop AI help when reached. Approving and denying never wait on AI. The server needs `ANTHROPIC_API_KEY`; see [docs/environment.md](docs/environment.md).
- **Time-off rules (Dec 2026).** A **Time-off rules** section in Settings sets yearly days per leave type (or no limit), the days' notice each type needs (sick and bereavement never need any), whether every day or only weekdays count, and dates when time off is hard to give (such as a holiday rush). The rules only warn: a request that goes over, is short notice or falls on those dates still goes through, with a note the worker sees before sending and the manager sees on the Time off and Needs attention pages. The Time off page also shows each request's balance and a balances table for everyone, by year. The worker app shows real balances from these rules.
- **Fill open shifts (Dec 2026).** A **Fill open shifts** button on the Schedule page finds people for every open spot in the week or month shown, hardest spots first. It only picks someone when the shift breaks no rule and gives them no warning (available, not on time off, not double-booked, rested, under their hours and overtime), and counts each pick when making the next. A preview shows each pick with its reason and every spot it can't fill with why. Untick anyone, then save. Every pick is checked again when saving, and one Activity entry records the batch. Shift positions aren't matched yet, because workers don't have positions.
- **Schedule page on phones (Dec 2026).** Weeks and months are changed with one compact `‹ This week ›` control; the Week, Month and People switch spans the screen; the three export buttons became one **Export** menu (PDF, Spreadsheet, Calendar file, each with a note on what it opens in); and the Workers box is hidden on phones, where dragging doesn't work (tap a shift to assign someone).
- **Phone menu (Dec 2026).** On phones, tablets and windows up to 1100px wide, the top menu is one row with a **Menu** button (showing the Needs attention count) that opens a side panel. Pages are grouped into Today, People, Records and Setup, with your account at the bottom. It closes with the X, Escape, a tap outside or by choosing a page. Wider screens keep the full menu.
- **Download all data (Dec 2026).** Admins can download everything the business has as one zip (a complete JSON copy plus spreadsheet files), which is the backup on the Supabase Free plan. **Clear all data** offers the download first. CI now fails if the database schema changes without a migration. See [docs/environment.md](docs/environment.md).
- **Rate limits and input limits (Dec 2026).** Per-person limits on creating a business, invitation and reset emails, clock taps, worker requests, exports and clearing data ("Too many tries. Please wait …"). Every text field has a maximum length, validation errors name the field, and every response carries standard security headers. See [docs/environment.md](docs/environment.md).
- **Request logs and error refs (Dec 2026).** One JSON log line per API call with ids, status and timing (never names or emails), an `X-Request-Id` header on every response, and server errors show "Something went wrong (ref …)" so a reported problem can be found in Vercel's logs. See the Logs section of [docs/environment.md](docs/environment.md).
- **Settings check (Dec 2026).** The server checks its settings when it starts and stops with a message naming any that is missing or malformed (including a secret key put where the browser key goes). Every setting is listed in [docs/environment.md](docs/environment.md), and `/api/health?db=1` also checks the database answers.
- **Schedule by person (Dec 2026).** A **People** view on the Schedule page, next to Week and Month: one row per worker and one column per day, with each worker's shifts, approved time off and paid hours for the week. It flags overtime, going over the worker's own weekly maximum, double-bookings, shifts during time off and workers with no shifts, and shows open spots in a row of their own. Click any shift to open it.
- **Activity filters and history (Dec 2026).** The **Activity** log can be filtered by who made the change, the type of change, dates, and words (such as a worker's name), and shows 50 at a time with **Load more** instead of a fixed 200. Filters stay in the page address, so a filtered view can be bookmarked. Each time-off request, shift request and clock-in has a **History** button listing every change made to it: who, when and what.
- **Needs attention (Dec 2026).** A new **Needs attention** page lists everything waiting for an admin: time off and pickup or swap requests (approve or deny them right there), clock-ins that look like a forgotten clock-out (add the clock-out in one step), and shifts in the next 7 days with open spots. The number next to it in the top menu counts the requests and forgotten clock-outs, and refreshes every minute.
- **Fix clock punches (Dec 2026).** On **Time punches**, admins can fix a clock-in (times, breaks, a forgotten clock-out), add one a worker missed, or remove one entered by mistake. Each change needs a reason: the worker gets an alert with it and sees "Fixed by" on that clock-in, and the Activity log keeps the before and after. Workers who look like they forgot to clock out are flagged.
- **Worker app: time off, alerts and profile (Dec 2026).** Workers request time off in the Stratos Workforce app; admins approve or deny it on the new **Time off** page, which lists any shifts the worker already has on those days. Only approved time off blocks scheduling. Shift changes and time-off decisions land in the worker's in-app alerts. Workers can update their phone number and turn alert badges off.
- **Worker app: clock in and out (Dec 2026).** Punches from the Stratos Workforce app, shown on the **Time punches** page.
- **Week start and shift delete (Dec 2026).** Each business picks the day its week starts on (Sunday by default for new sign-ups); a visible Delete shift button in the shift dialog.
- **Multiple businesses (Dec 2026).** Supabase Auth sign-up with email verification, a landing page, "set up your business", invitations by email for workers and admins, password resets, a time zone per business, and full data isolation between businesses (with tests that try to cross it). Existing data became the first business, "My Business".
- **Start fresh and worker delete.** Clear demo data from a business; permanently delete a worker.
- **Admin accounts, change password, faster startup.**
- **GitHub → Supabase → Vercel deploys** from GitHub Actions, with migrations before each deploy.
- **Core scheduler:** DST-safe 24/7 templates, the coverage engine with GAP alerts, early starts as handoff overlap, validation, call-outs and swaps, reports, and PDF, CSV and ICS exports.
