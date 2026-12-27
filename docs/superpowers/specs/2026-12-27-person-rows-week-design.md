# Week view: a row per person on a 24-hour line

**Why:** any number of people can work at once, at any hours, and an admin must still see 24/7 coverage at a glance. Cards on a shared hour grid run out of width as more people overlap. Homebase's week gives everyone a row, which can't collide, but doesn't show time of day or gaps.

**Approaches:** (A) person rows, each day a 24-hour line with bars at real hours, coverage row on top; (B) person rows with same-size cards, 24 hours only in the coverage row; (C) keep the layered hour grid. **A was picked**: it keeps the 24/7 view and never runs out of width.

**Approved**
- Top row: people on site through each day, gaps in red. Then a row of open shifts, then one row per worker.
- Overnight shifts run across midnight. On phones, one day at a time in the same layout.
- Replaces the Week view and the People tab; weekly hours, overtime, maximum, double-booking and time-off warnings move into the rows.
- Click an empty spot in someone's row to give them a shift; drag a worker onto an open shift.
- Shifts, pay and coverage rules don't change. No database change.

**Builder's calls**
- Names are the first column and can be dragged, so the Workers box goes away.
- Hours are written inside a bar when they fit, otherwise beside it. If that would run into another bar in the same row, the bar moves to a second line.
- The job is in the tooltip and the screen-reader label.
- Pay moves from each card to the person's row, as a weekly total.
- Giving someone a shift offers that day's shifts first, then a new one.
- Phones list only people working that day, in start order, with everyone's weekly hours in a section below.
- `?view=people` links open the Week view.
