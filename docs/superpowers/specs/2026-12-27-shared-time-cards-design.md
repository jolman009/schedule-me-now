# Shared time cards (two or more people in the same hours)

**Why:** when two people work the same hours, admins should see who is on together at a glance and be
able to add the second person quickly, on desktop and phone. Today two people on one shift share the
first person's color; two shifts at the same time become thin strips (desktop) or unrelated cards
(phone); and adding someone in a different job takes several steps.

**What:** one card per block of time, with a row for each person.

    9:00a–5:00p · 2 on
    ▌Maria    Cashier
    ▌James    Stocker
    + Add person

- **Color:** each person's row has their own color.
- **Same hours:** shifts with exactly the same start and end share one card, even for different jobs.
  Unfilled spots show as a red OPEN row.
- **Partly overlapping hours:** side by side on desktop, as now. On a phone each card gets a note:
  "overlaps with Maria, 1–5p".
- **+ Add person:** available workers, best match first; choose the same shift or a different job; saved
  in one step. On a phone it slides up from the bottom with large buttons.
- **Tapping a row** opens that shift's details, as now.
- **Dragging (desktop):** dropping a worker on a card adds them.
- **Short shifts:** the card shrinks to names only.
- **Month view:** shows every person's color.

**Not included:** changes to pay, coverage or double-booking rules, the People view, the worker app, or
the database.

## Approaches

1. **One shared card, shifts stay separate underneath (chosen).** Only the display and the add step
   change; existing schedules, pay and the worker app keep working.
2. Keep side-by-side strips and restyle them. Smallest change, but two strips in a 110px day column
   stay unreadable.
3. Merge same-hours shifts into one shift in the database. Would lose separate jobs and breaks, and
   needs a migration and worker-app changes.

## Builder's calls

- The job on a row is the shift's position, or the shift's name when it has no position.
- A shift that needs 2 people and has 1 shows one OPEN row. The week view hides this today.
- Adding to a shift that is already full is allowed, as now. The form says so first; the number of
  people the shift needs isn't changed.
- "Different job" saves the shift and the person together, so a refused worker never leaves an empty
  shift behind. It can also be left open.
- This form replaces "Add another shift at this time" in the shift details.
- Dropping on a row adds to that row's shift; elsewhere on the card, to the first shift with an open
  spot, or else the first shift.
