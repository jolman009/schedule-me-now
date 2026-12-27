# Shared Time Cards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show everyone working the same hours on one card, and add a second person in one step, on desktop and phone.

**Architecture:** Grouping rules are pure functions in `packages/core` (unit-tested; `web` has no test runner). The server gains an optional `workerId` on `POST /shifts`, so shift and person save together. Week, phone and month views draw the groups.

**Tech Stack:** TypeScript, React 18, Express, Prisma/Postgres, Luxon, Vitest, Playwright (checks only)

**Spec:** `docs/superpowers/specs/2026-12-27-shared-time-cards-design.md`

## Global Constraints

- No database migration, no new dependencies, no People view or worker-app changes.
- Pay, coverage and double-booking rules unchanged.
- Text on worker colors stays `#0a0a0a`; everything works in light and dark themes.
- Row targets: at least 24px tall on desktop, 44px on phones. Desktop grid/phone list switch stays at 900px.
- Before finishing: `npm test`, `npm run typecheck`, `npm run build -w web`.

## Review Focus

1. The chosen worker is refused (double-booked) for a different job → clear error, no empty shift left (Task 2).
2. Same start, different end → separate cards (Task 1).
3. Someone called out → not counted as on; their spot is OPEN (Task 1).
4. More people than the shift needs → no OPEN row, never a negative count (Task 1).
5. A worker id from another business → 404, no shift created (Task 2).

---

### Task 1: Grouping rules

**Files:** Create `packages/core/src/blocks.ts`, `packages/core/test/blocks.test.ts`; modify `packages/core/src/index.ts` (export it).

**Interfaces — Produces:**

```ts
export interface BlockShift {
  id: string; name: string; startUtc: string | Date; endUtc: string | Date; headcount: number;
  position?: { name: string } | null;
  assignments: { id: string; status: string; worker: { id: string; name: string; color: string } }[];
}
export type BlockRow =
  | { kind: 'person'; key: string; shiftId: string; job: string; name: string; color: string }
  | { kind: 'open'; key: string; shiftId: string; job: string; spots: number };
export interface ShiftBlock<T> { key: string; start: number; end: number; shifts: T[]; rows: BlockRow[]; working: number; openSpots: number }
export interface OverlapNote { names: string[]; start: number; end: number }  // names: first names
export function groupShiftBlocks<T extends BlockShift>(shifts: T[]): ShiftBlock<T>[]
export function overlapNotes(blocks: ShiftBlock<BlockShift>[]): Map<string, OverlapNote[]>  // by block key
export function defaultAddTarget(block: ShiftBlock<BlockShift>): string  // shift id
export type CardDensity = 'full' | 'names' | 'line'
export function cardDensity(heightPx: number, rows: number): CardDensity
```

Blocks are keyed and compared by start/end milliseconds and sorted by start, then end. Rows follow input shift order: each shift's `ASSIGNED` people, then one OPEN row if spots remain. `job` is `position.name`, else `name`. `full` needs `46 + 24 * rows` px, `names` needs `24 * rows`; otherwise `line`.

- [ ] **Step 1: Write failing tests** with a `shift(id, startH, endH, people, extra?)` helper (headcount defaults to 1):

```ts
it('puts same-hours shifts for different jobs on one card', () => {
  const [b, ...rest] = groupShiftBlocks([
    shift('c', 9, 17, ['Maria'], { position: { name: 'Cashier' } }), shift('s', 9, 17, ['James'], { name: 'Stocker' })]);
  expect(rest).toEqual([]);
  expect(b.rows.map((r) => [r.kind, r.shiftId, r.job])).toEqual([['person', 'c', 'Cashier'], ['person', 's', 'Stocker']]);
  expect(b.working).toBe(2);
});
it('matches a Date with the equivalent ISO string', /* same instant, both forms → length 1 */);
it('keeps same start, different end apart', /* 9–17 and 9–13 → length 2 */);
it('shows remaining spots as one OPEN row', /* headcount 3, 1 person → openSpots 2, last row { kind: 'open', spots: 2 } */);
it('treats a call-out as an open spot', /* only CALLED_OUT → working 0, openSpots 1 */);
it('has no OPEN row when overfilled', /* headcount 1, 2 people → openSpots 0, 2 rows */);
it('notes partial overlaps both ways, not handoffs', /* Maria 9–17, James 13–21, Ana 21–23:
  James → [{ names: ['Maria'], start: 13:00, end: 17:00 }]; Maria → names ['James']; Ana → no entry */);
it('adds to the first shift with an open spot, else the first', /* [full, open] → open; [full, full] → first */);
it('picks a density', () => {
  expect([cardDensity(94, 2), cardDensity(93, 2), cardDensity(48, 2), cardDensity(47, 2)]).toEqual(['full', 'names', 'names', 'line']);
});
```

- [ ] **Step 2:** `npm test -w packages/core` → FAIL, `groupShiftBlocks` not exported
- [ ] **Step 3:** Implement `blocks.ts` as specified above
- [ ] **Step 4:** `npm test -w packages/core` → PASS
- [ ] **Step 5:** Commit "Group shifts that share the same hours"

### Task 2: Save a shift and its person together

**Files:** Modify `server/src/assignmentRules.ts`, `server/src/routes/schedule.ts`; test `server/test/concurrent-shifts.test.ts`.

**Interfaces — Produces:** `POST /api/shifts` accepts optional `workerId: string`; 201 body is the shift plus `warnings: Issue[]`. `GET /api/shifts` items gain `position` (or null).

- [ ] **Step 1: Write failing tests** in the existing `describe`, each using a different week offset from `block()`:
  - `creates a shift with its person in one request`: 201; exactly one `ASSIGNED` assignment for that worker; no open-shift notification for it; `GET /shifts` includes `position` with the chosen name.
  - `leaves no empty shift when the person is already working`: Dana on "Front", then POST "Back" at the same time with Dana → 422, issue codes contain `DOUBLE_BOOKED`, `prisma.shift.count` for "Back" at that start is 0.
  - `refuses a worker from another business`: create an organization and worker with prisma → 404 and no shift.
- [ ] **Step 2:** `npm test -w server -- concurrent-shifts` → the new tests FAIL
- [ ] **Step 3:** In `assignmentRules.ts` move the body of `validateFor` after its `getShift` call into `export async function validateOnShift(org: Org, shift: ShiftToCheck, params: Omit<Parameters<typeof validateFor>[1], 'shiftId'>): Promise<Issue[]>`, where `ShiftToCheck` is a `Pick` of the shift fields it reads. `validateFor` calls it.
- [ ] **Step 4:** In `POST /shifts`, when `workerId` is set: validate a draft (`id: 'new'`, `template: null`, `assignments: []`), `assertNoErrors`, then create the shift with a nested assignment (one transaction). Audit and notify the worker exactly as `POST /shifts/:id/assignments` does, and skip `notifyOpenShift`. Without `workerId`, behavior is unchanged apart from `warnings: []`. Add `position: true` to the `GET /shifts` include.
- [ ] **Step 5:** `npm test -w server` → PASS (all files)
- [ ] **Step 6:** Commit "Create a shift with someone already on it"

### Task 3: Add-person form

**Files:** Create `web/src/components/AddPersonDialog.tsx`; modify `web/src/components/ui.tsx` (`Modal` gains `className?: string`), `AddShiftDialog.tsx`, `ShiftDialog.tsx`, `web/src/pages/SchedulePage.tsx`, `web/src/types.ts`, `web/src/styles.css`.

**Interfaces:**
- Consumes: `ShiftBlock`, `defaultAddTarget`, `POST /shifts` with `workerId`.
- Produces: `AddPersonDialog({ block, onClose }: { block: ShiftBlock<Shift>; onClose: () => void })`; `Shift.position?: Position | null`; in `SchedulePage`, `addTo: ShiftBlock<Shift> | null` state.

- [ ] **Step 1:** Build the form, titled "Add a person" with the block's day and hours:
  - Radio group "What will they do?": one option per shift in the block (its job), preselecting `defaultAddTarget`, plus "A different job", which reveals Position (when any exist) and Name (required, prefilled from the position).
  - Workers as a list of buttons from `/shifts/:id/candidates`, using the selected shift, or the block's first shift for a different job (same hours). Eligible only, API order, showing name, weekly hours and warnings. For a different job, leave out anyone already on the block. "Also show unavailable workers" lists the rest, disabled, with reasons.
  - Tapping a worker saves and closes: `POST /shifts/:id/assignments`, or `POST /shifts` with the block's times, the first shift's `breakMinutes`, and `workerId`. Buttons are disabled while saving; errors show as a toast and the form stays open.
  - A different job also offers "Leave it open for now" (no `workerId`).
  - On a full shift, show "This shift is set for {headcount}. You can still add someone." and don't repeat the `OVERSTAFFED` warning as a toast; show other warnings.
  - Empty list: "No one is available for these hours."
- [ ] **Step 2:** Wire it up: the `ShiftDialog` button becomes "Add another person at this time" and opens this form for the shift's block. Remove `sameTimeAs` from `AddShiftDialog` and `SchedulePage`.
- [ ] **Step 3:** At `max-width: 600px`, `dialog.sheet` sits at the bottom, full width, rounded top corners, 48px worker buttons, safe-area padding; it slides up only under `prefers-reduced-motion: no-preference`.
- [ ] **Step 4:** `npm run typecheck && npm run build -w web` → no errors
- [ ] **Step 5:** Commit "Add a person to a time block in one step"

### Task 4: Cards in the week, phone and month views

**Files:** Create `web/src/components/BlockCard.tsx`; modify `WeekView.tsx`, `MonthView.tsx`, `SchedulePage.tsx`, `styles.css` (including print rules that name `.shift-block`), `README.md` (one line on shared cards).

**Interfaces:**
- Consumes: everything Task 1 produces; `addTo` from Task 3.
- Produces: `BlockCard({ block, piece, density, notes, onOpenShift, onAddPerson, onDropWorker })`; `WeekView` gains `onAddPerson: (b: ShiftBlock<Shift>) => void`.

- [ ] **Step 1:** Build `BlockCard`: a `div role="group"` labelled with hours and names, holding one button per row (never a button inside a button). Header: hours, "N on", continued-day text, call-out flag, summed pay. Person rows are filled with the worker's color; OPEN rows are red and dashed with the spot count. `names` hides the header and "+ Add person"; `line` also puts the rows side by side with first names. The card's title always carries the full details.
- [ ] **Step 2:** `WeekView` desktop: pass blocks, not shifts, to `layoutLanes` alongside early starts; density from the drawn height. Drop targets as in the spec's Builder's calls.
- [ ] **Step 3:** Phone list: the same card, always `full`, rows at least 44px, with each overlap note as "overlaps with Maria, 1–5p" (names joined with "and"; "an open shift" when no one is on it).
- [ ] **Step 4:** `MonthView`: one chip per block, each person's first name on their own color, OPEN in red; the count's "N open" counts shifts with any open spot.
- [ ] **Step 5: Check in a browser** with Playwright against the seeded local app (sign-in stubbed in the script, script kept in the scratchpad). At 1440px and 390px, light and dark, confirm: same shift, two jobs, a partial overlap, partly filled, a 1-hour block with 2 people, overnight; adding a same-shift and a different-job person; dropping a worker on a row; no sideways scrolling at 390px; rows meet the minimum heights; keyboard reaches every row.
- [ ] **Step 6:** `npm test && npm run typecheck && npm run build -w web` → all pass
- [ ] **Step 7:** Commit "Show everyone in the same hours on one card"
