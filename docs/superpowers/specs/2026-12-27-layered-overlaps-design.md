# Layered overlaps in the week view

**Why:** cards are shared only when start and end match. Any other overlap split the whole block into columns, so a 6–8a support shift squeezed an 8-hour card to half width.

**Approved design** (desktop and tablet week view):

- The longer or earlier card keeps the full column width. A later card sits on top at its own hours, set in slightly so the one behind still shows.
- A card never covers another card's hours, names or "+ Add person". When two start too close together for that, the later (or shorter) one takes the right half for its own hours only.
- Cards too short for "+ Add person" still show their hours.
- People who share a first name with anyone else on screen show their full name, or a short form ("Test 1", "Maria L.") where there isn't room.

**Approaches considered:** everyone in one card with hours beside each name (loses when they're there); a narrower second column (still squeezes the main card). The layered layout was picked.

**Not changing:** the data, pay, coverage, and the phone list's layout. Nothing is migrated.

**Builder's calls:** one-hour cards show their hours beside the name, and the job is cut first; cards sharing their width show only names, hours, pay and "+ Add"; three or more close starts split the width evenly; early starts follow the same rule.
