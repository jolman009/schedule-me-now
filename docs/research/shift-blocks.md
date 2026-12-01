# Custom shift blocks: research and design

Status: **approved and built** (2026-12-01). Decisions: single-site scope for now, overlaps are warnings, breaks reduce paid hours only.

Goal: let each business define its own shift blocks (names, days, start/end, breaks, roles) instead of the built-in 24/7 pattern, and stop flagging GAPs when the business is closed.

---

## Part 1: How comparable apps do it

> **How this was gathered.** The sandbox's network blocks the help-center hosts below, so pages were read through search-engine excerpts restricted to each help-center domain, not opened in full. Each bullet cites the page the excerpt came from. Re-check anything load-bearing before quoting it externally. "Not found" means no excerpt covered it, not that the feature doesn't exist.

### When I Work
- **Shift templates.** Fields: start/end (1 min to 24 h, e.g. `7:00a–7:00a`), unpaid break minutes, color, position, notes (350 chars). Any shift can be saved as a template. [templates](https://help.wheniwork.com/articles/creating-and-managing-shift-templates-computer/), [scheduling a shift](https://help.wheniwork.com/articles/scheduling-a-shift/)
- **Location.** Shifts belong to a schedule (location). Optional "job sites" are off-site places with their own color and address. [source](https://help.wheniwork.com/articles/when-to-use-schedules-and-job-sites/)
- **Repeat, copy, template.** Repeat shifts on chosen weekdays every 1–4 weeks, for up to a year. Edits apply to "this shift" or "all future shifts". You can copy the previous week or day, and save a whole day or week as a schedule template. [repeat](https://help.wheniwork.com/articles/setting-up-repeating-shifts-computer/), [copy](https://help.wheniwork.com/articles/saving-time-with-scheduling-shortcuts/), [schedule templates](https://help.wheniwork.com/articles/using-schedule-templates-computer/)
- **Overnight.** Not described. Hours are split at a "workday start" (12 AM by default, which only support can change). [source](https://help.wheniwork.com/articles/track-hours-and-labor-in-the-scheduler/)
- **Open shifts.** A "How many" count publishes several copies of one OpenShift. If approval isn't required, the first eligible person to accept gets it. If it is, a manager picks. [source](https://help.wheniwork.com/articles/how-openshifts-work/), [requests](https://help.wheniwork.com/articles/process-openshift-requests-computer/)
- **Required coverage.** Forecast tools (a sales or labor % target, or an hours budget) and an hourly coverage graph. Both advise; neither enforces. Auto-assign fills OpenShifts. [forecast](https://help.wheniwork.com/articles/forecast-tools/), [auto-assign](https://help.wheniwork.com/articles/auto-assign-scheduling/)
- **Business hours.** Not found.

### Homebase
- **Shifts.** Created per employee and day, with a role and notes. Breaks are company-wide policies (length, paid or unpaid, mandatory), not a per-shift field. No reusable single-shift templates were found. [scheduling](https://support.joinhomebase.com/hc/en-us/articles/360050896152-Scheduling), [break policy](https://support.joinhomebase.com/hc/en-us/articles/360023035911-Set-up-a-break-policy)
- **Repeat, copy, template.** Week templates (open shifts included), copy a week forward, and an offer to repeat up to 4 weeks after you publish. [templates](https://support.joinhomebase.com/hc/en-us/articles/360029533291-Create-schedule-templates), [copy](https://support.joinhomebase.com/hc/en-us/articles/360029533231), [FAQ](https://support.joinhomebase.com/s/article/Scheduling-FAQ)
- **Overnight.** Not found.
- **Open shifts.** Employees claim them and a manager approves. [claim](https://support.joinhomebase.com/hc/en-us/articles/236403167-How-to-claim-an-Open-Shift), [manage](https://support.joinhomebase.com/hc/en-us/articles/236362588-Manage-open-shifts)
- **Required coverage.** Expressed as a template of open shifts that the auto-scheduler fills, plus labor % and sales-per-labor-hour targets. [auto-scheduling](https://support.joinhomebase.com/hc/en-us/articles/115006805248-Auto-Scheduling), [targets](https://support.joinhomebase.com/hc/en-us/articles/229151727-Target-labor-and-target-sales-by-hour)
- **Business hours.** Not found. The closest feature is time-off blackout dates. [source](https://support.joinhomebase.com/hc/en-us/articles/360050896152-Scheduling)

### 7shifts
- **Shifts.** Fields: department, role, start, end, breaks, notes (250 chars), repeat on weekdays. The end time can be "Close" instead of a clock time. Admins configure break types (e.g. a 30-min unpaid meal). Roles can have stations. "Common shift times" are learned from the last 3 weeks. [add shifts](https://kb.7shifts.com/hc/en-us/articles/4417514096915-Add-shifts-to-a-schedule), [breaks](https://kb.7shifts.com/hc/en-us/articles/14989549851283-Scheduled-Breaks), [roles](https://kb.7shifts.com/hc/en-us/articles/32797429320467-Add-and-Update-Roles), [common times](https://kb.7shifts.com/hc/en-us/articles/4417504953491-Creating-Common-Shift-Times)
- **Repeat, copy, template.** Templates per location and department. Each template shift is a skill level, a specific person, or an Open shift, on chosen weekdays. "Fill from template" auto-assigns. Copy a week into up to 3 more weeks as a draft. [templates](https://kb.7shifts.com/hc/en-us/articles/4417514429459-How-to-create-and-use-scheduling-templates), [copy](https://kb.7shifts.com/hc/en-us/articles/4417513461267-Copying-a-Schedule)
- **Overnight.** A shift belongs to the day it starts. If more than half of it falls after midnight, availability is checked against both days. Their docs list DST and close-time report cutoffs as known pitfalls. [dayparts](https://kb.7shifts.com/hc/en-us/articles/46711235874963-How-7shifts-Applies-Dayparts-to-Shifts-That-Cross-Midnight), [availability](https://kb.7shifts.com/hc/en-us/articles/4417513664659-7shifts-101-Availability), [DST](https://kb.7shifts.com/hc/en-us/articles/45844275631251-Why-are-my-shift-hours-or-overtime-incorrect-after-Daylight-Saving-Time)
- **Open shifts.** A shift pool where staff bid and a manager picks, with an account-level "Require approval" setting. [bid](https://kb.7shifts.com/hc/en-us/articles/31927861673235-How-to-Bid-on-an-Open-Shift), [settings](https://kb.7shifts.com/hc/en-us/articles/33771308977555-Shift-Pool-Settings-Overview)
- **Required coverage.** Labor budget targets and an "optimal labor" forecast (needs 15+ weeks of data). No per-role headcount input was found. [budget](https://kb.7shifts.com/hc/en-us/articles/52542834160659-Control-labor-costs-with-the-Labor-Budget-Tool-Getting-Started-for-Managers), [optimal labor](https://kb.7shifts.com/hc/en-us/articles/4417514452115-The-Optimal-Labor-Tool)
- **Business hours.** Per-location "Scheduling Hours" with the earliest start and latest end per day. They set the "Close" time and bound reports. [source](https://kb.7shifts.com/hc/en-us/articles/25061406360851-How-do-I-edit-Close-times)

### Deputy
- **Shifts.** Created in an Area (a work area within a location), with an unpaid meal break (5–240 min) and notes. Deputy's "shift templates" are US-only break-compliance templates, not shift presets. [create](https://help.deputy.com/hc/en-au/articles/4688731978639-Creating-shifts-on-your-schedule), [bulk update](https://help.deputy.com/hc/en-au/articles/4688835682191-Bulk-shift-updates-on-the-schedule), [break templates](https://help.deputy.com/hc/en-au/articles/4688788027151-Shift-templates-U-S-only)
- **Repeat, copy, template.** Daily, weekly or two-weekly schedule templates, copy to other dates or areas, and repeating shifts on mobile. [templates](https://help.deputy.com/hc/en-au/articles/4688863723791-Schedule-templates), [copy](https://help.deputy.com/hc/en-au/articles/4688828103439-Copy-shifts-to-another-date-or-area-on-the-schedule)
- **Overnight.** Not found.
- **Open shifts.** Three states: Open (first to claim), Open with approval, and Empty (not offered to anyone). [source](https://help.deputy.com/hc/en-au/articles/4688725542415-Open-shifts-with-approval)
- **Required coverage.** The most explicit model of the six. A demand driver and a per-area labor rule give "Required Staff". That auto-builds empty shifts, which auto-fill then staffs. A template of empty shifts also works as a fixed requirement. [labor modeling](https://help.deputy.com/hc/en-au/articles/4764637691279-Labor-modeling), [auto-scheduling](https://help.deputy.com/hc/en-au/articles/4688892429839-Using-Auto-scheduling), [auto-fill](https://help.deputy.com/hc/en-au/articles/4688889483919-Auto-fill-empty-shifts-in-the-schedule)
- **Business hours.** Per-location operating hours by weekday, and unticking a day marks it closed. They feed the labor model and leave, but don't block scheduling. Public holidays are set per date. [locations](https://help.deputy.com/hc/en-au/articles/4657694803087-Creating-your-Locations), [holidays](https://help.deputy.com/hc/en-au/articles/4658317028751-Manage-public-holidays)

### Sling
- **Shifts.** Fields: start/end or a "time block" preset (start, end, break), break, location and position (both required), tags, tasks, notes. The position's color colors the shift. Templates are picked or dragged onto the schedule. [create](https://support.getsling.com/en/articles/511129-creating-a-shift), [time blocks](https://support.getsling.com/en/articles/1093000-time-blocks-and-day-parts), [shift templates](https://support.getsling.com/en/articles/3527630-shift-templates)
- **Repeat, copy, template.** Recurrence up to 1 year, copy a date range (as unpublished), week templates on paid plans. [recurring](https://support.getsling.com/en/articles/1079012-recurring-shifts), [copy](https://support.getsling.com/en/articles/511136-copying-shifts), [templates](https://support.getsling.com/en/articles/511144-schedule-templates)
- **Overnight.** Once hours of operation are set, you choose whether a cross-midnight shift's hours are split by date or counted on its start date. [source](https://support.getsling.com/en/articles/1078445-hours-of-operation)
- **Open shifts.** "Available" shifts can have several slots. An admin toggle switches between auto-approve and manager approval. [slots](https://support.getsling.com/en/articles/1407661-available-slots), [apply](https://support.getsling.com/en/articles/1078422-how-do-i-apply-for-an-available-shift)
- **Required coverage.** Auto-assign fills unassigned shifts. No demand model was found. [source](https://support.getsling.com/en/articles/5203721-auto-assign-shifts)
- **Business hours.** One company-wide range (default 12 AM–12 AM), the same every day. It only shapes the UI and time pickers. [source](https://support.getsling.com/en/articles/1078445-hours-of-operation)

### Connecteam
- **Shifts.** Fields: date, time, title, job, location, notes, tasks, attachments. Choosing a job sets its color and qualifications. Breaks can be paid or unpaid with an optional start time, and can be part of templates. [create](https://help.connecteam.com/en/articles/8986051-creating-shifts), [breaks](https://help.connecteam.com/en/articles/9051284-schedule-shift-breaks), [templates](https://help.connecteam.com/en/articles/3524929-schedule-templates)
- **Repeat, copy, template.** Repeat daily, weekly or monthly (up to 100 shifts), save or load week templates, copy shifts. [repeat](https://help.connecteam.com/en/articles/6852015-job-schedule-how-to-create-repeating-shifts), [copy](https://help.connecteam.com/en/articles/6453945-how-do-i-copy-shifts)
- **Overnight.** Allowed (their docs use an 8 PM–8 AM example). No special handling was found. [source](https://help.connecteam.com/en/articles/6926873-all-about-time-zones-on-the-job-scheduler)
- **Open shifts.** Admins set the number of spots. Qualified staff claim first-come, with approval optional. [open shifts](https://help.connecteam.com/en/articles/6441778-how-to-create-open-shifts), [approval](https://help.connecteam.com/en/articles/5770700-open-shift-approval)
- **Required coverage.** Auto-assign only. No demand model was found. [source](https://help.connecteam.com/en/articles/8886939-automatically-assign-shifts-in-connecteam)
- **Business hours.** Not found.

### What the six have in common
1. **"2 cashiers 9–5" is expressed as two placeholder shifts**, not as a rule. Homebase, 7shifts, Deputy, When I Work and Connecteam all model required staffing as N unassigned or open shifts (or one shift with N slots) that auto-assign fills. Only Deputy derives that count from demand.
2. **Reusable shift presets are small:** start, end, break, position, color, notes. Position is the main extra dimension, and it usually sets the color.
3. **A shift belongs to the day it starts.** That is the common overnight rule (explicit in 7shifts). This app already works that way.
4. **Business hours are rare and never a hard limit.** Deputy (per weekday, closed days) and 7shifts (scheduling hours) are the only real models, and both use them as inputs and defaults, not to block scheduling. **None of the six raises an alert for "nobody on site".** This app's GAP engine is distinctive, and coverage hours are what make it usable outside 24/7.
5. **Breaks are minutes on the shift, usually unpaid**, and only sometimes have a start time.
6. **Open shifts come in two modes: first-come or manager approval.** These are out of scope here, but the headcount design below leaves room for them.

---

## Part 2: Design proposal

### What exists today (constraints)
- There is **no `Organization` model yet.** The database is one site. Templates, workers and the `Setting` table are all global.
- `ShiftTemplate` holds a day, start, wall-clock duration, `crossesMidnight` and early-start settings. `Shift` is a dated instance of a template.
- `validateTemplateChain` requires one 168-hour chain with no gaps or overlaps.
- `computeCoverage` treats every minute in the requested window as required, so any minute with nobody on site is a GAP. `guardGaps` (which warns or blocks edits that would leave a gap), the reports and the timeline all inherit that.

### 1. Coverage hours (per business)
"When must someone be on site." There are two modes:

```ts
type CoverageHours =
  | { mode: '24/7' }
  | { mode: 'custom'; windows: { dayOfWeek: 1-7; startTime: 'HH:mm'; endTime: 'HH:mm' }[] };
```
- The windows have the same shape and rules as worker availability: `endTime <= startTime` wraps past midnight and `24:00` means end of day. A Fri 22:00–02:00 window works, and a day with no window is a **closed day**.
- Stored as a `Setting` row (`key = 'coverageHours'`), just like `rules` today. **No row means 24/7**, so the existing site needs no data change.
- **Core:** a new `requiredWindowsUtc(hours, from, to, tz)` turns the weekly pattern into real UTC intervals for a date range, building each one from local wall time with `localWallToUtc`. A 9–5 window on a DST day is still 9–5 local.
- **Core:** `computeCoverage(intervals, from, to, { required? })` gets an optional list of required intervals:
  - **gaps** = minutes with nobody on site that fall **inside** the required intervals
  - **totalMinutes** = the required minutes, so `coveragePct` is measured against open hours only
  - **segments** stay the same, so the timeline can still show who was on site
  - a new **`closed`** list holds the intervals outside the required hours, so the timeline can grey them out
  - with no `required` (24/7), the output is byte-for-byte the same as today
- `coverageFor`, `guardGaps` and the reports pass the business's required windows. A 9–5 Mon–Fri shop fully staffed for those hours shows **100%** and no GAPs at night or on weekends.

### 2. Shift templates that don't need to form a 24/7 chain
- `validateTemplateChain` stays as-is for the existing tests and callers. A new **`validateTemplates(templates, coverageHours)`** becomes what the API and UI use:
  - **gap (error):** a part of the coverage hours that no active template covers, e.g. "Wed 12:00–13:00 is inside open hours but no template covers it". It works in nominal minute-of-week, with windows expanded across the Sunday→Monday wrap, like `isWithinAvailability`.
  - **invalid / flag-mismatch (error):** the same checks as today.
  - **overlap (warning only):** two templates overlap. Overlap is normal for a shop with a cashier and a stocker, and for handoffs, so it no longer makes the result "not ok". The message adds a hint to use headcount when both templates have the same position.
  - **outside-hours (warning):** a template runs entirely outside the coverage hours. This is often deliberate (prep or cleaning), so it's informational.
  - **For 24/7 mode** the gap rule is "every minute of the week". The current templates already pass that, so the existing site shows ✓ exactly as now. Its templates don't overlap either, so no new warnings appear.
- `generateWeekShifts` and the Templates page switch to `validateTemplates`.

### 3. Positions, headcount and breaks
Following the cross-app pattern (presets carry position, break and color, and "2 cashiers" is N slots):
- **New `Position` table:** `id, name, color, active`. It's optional, and a business that never creates one sees no change.
- **`ShiftTemplate` and `Shift` gain:**
  - `positionId String?`: the role the shift is for
  - `headcount Int @default(1)`: how many people the shift needs
  - `breakMinutes Int @default(0)`: unpaid break
- **Headcount** is checked per shift, separately from GAPs:
  - A shift with fewer active assignments than its headcount is reported as **understaffed** ("Cashier 9–5: 1 of 2"). It appears in the schedule view, the coverage response and the weekly report.
  - The coverage % keeps meaning "someone was on site during open hours", which is what the GAP alarm is for.
  - Several workers could already share one shift before this change. To keep that working for the original site, going over headcount is a **warning** (`OVERSTAFFED`), not an error. The rules (double-booking, rest and so on) still apply per worker.
- **Breaks** are deducted from paid hours in `weeklyHours` and the weekly report, so overtime is based on paid time. They don't reduce coverage: a person on break is treated as still on site. The default is 0, so the existing site's hours don't change.
- **Not in this phase:** matching workers to positions (qualifications), open-shift claiming and auto-assign. The schema leaves room for a `WorkerPosition` join table later.

### 4. Templates page UI
- **Coverage hours card at the top:**
  - a "Open 24/7" / "Set hours" toggle
  - with set hours, seven rows (Mon–Sun), each with a closed checkbox and open and close times, plus presets for 24/7, Mon–Fri 9–5 and Mon–Sat 9–6
  - a note that this changes what counts as a GAP
- **Status banner:**
  - ✓ "Templates cover all open hours" (in 24/7 mode, the current wording)
  - GAP errors for uncovered open hours
  - a short list of warnings for overlaps and outside-hours templates
- **Templates table gains** Position (select), Headcount, Break (min) and a delete (deactivate) action.
- **"Add template"** lets you pick **several days at once** (e.g. Mon–Fri 9:00 for 8 h creates five templates) and choose a position, headcount and break.
- **Positions:** a small inline list (name and color) on the same page.
- **Schedule timeline** shades closed hours grey ("closed") instead of red, and lists understaffed shifts under the GAP alerts.

### 5. Per-organization scope and migration
- **The problem:** "per organization" can't be fully honored until an `Organization` model exists, and adding one means scoping every table, query and login. That is a separate project.
- **Proposal:** build this feature on the current single-site data, in a way the org work can extend mechanically.
  - coverage hours live in `Setting`, which will get an `orgId` along with everything else
  - `Position` is a plain table that will get `orgId` like `Worker` and `ShiftTemplate`
  - core functions take `coverageHours` as a parameter and never read global state, so they're already org-agnostic
- **Migration** (one Prisma migration, additive only):
  - add the `Position` table
  - add `positionId?`, `headcount` (default 1) and `breakMinutes` (default 0) to `ShiftTemplate` and `Shift`
  - existing rows get the defaults, and with no `coverageHours` setting the business stays in 24/7 mode
  - the original site behaves exactly as today: same chain check result, same DST handling, same Sunday 8pm → Monday 8am chain
- `DEFAULT_SHIFT_TEMPLATES` stays as the seed for the demo 24/7 site. A new `PRESET_9_TO_5` (Mon–Fri 09:00–17:00) is exported for tests and the UI's preset.

### 6. Tests
- **Core:**
  - required-window expansion, including DST weeks and a wrap-past-midnight window
  - `computeCoverage` with required windows: a 9–5 Mon–Fri business staffed 9–5 gives 100% and no gaps at night or on weekends; an unstaffed 12–1 gives a 1 h gap; 24/7 output is identical to before
  - `validateTemplates`: 9–5 templates pass 9–5 hours, a missing Wednesday is a gap, overlaps are warnings only, the 24/7 default templates still pass
  - breaks reduce weekly hours
- **Server:**
  - GET and PUT coverage hours
  - a 9–5 setup reports 100% with no GAPs once it's staffed
  - the gap guard ignores closed hours
  - a shift with headcount 2 is reported understaffed with one person, not with two, and a third person gets an `OVERSTAFFED` warning
- **Existing tests:** all unchanged and still passing.

### Decisions (approved)
1. **Org scope:** build on the single site now. Add `orgId` to `Setting` and `Position` along with every other table when organizations arrive.
2. **Overlaps are warnings**, not errors, in the template check.
3. **Breaks reduce paid hours only**, not coverage.
