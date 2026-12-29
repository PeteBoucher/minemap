# Map walls are part of the full version

Importing a wall of maps in item frames from one screenshot is part of the paid unlock, not the free version. A wall adds many maps at once: the 4×4 test wall adds 12, more than a free world's 5. Free users see the wall found and placed in the import dialog, but *Add N maps* opens the paywall, and declining leaves the maps unadded. Held-map import stays free, up to 5 maps per world. The demo world isn't limited, as for other limits, because nothing in it is saved.

## Considered Options

- **Each map on the wall counts against the 5 free maps**, adding as many as fit. Rejected: a wall cut short to a partial grid is a poor first experience, and choosing which maps to keep needs its own rules.
- **A wall counts as one screenshot.** Rejected: one free wall could fill a world with dozens of maps, so the map limit would stop meaning anything.

## Consequences

- The free tier now has a feature gate as well as count limits (`LimitReason` `"walls"`). PAYMENTS.md lists it with the other free version limits.
- A free user with a wall can still add its maps one at a time, from screenshots of each map held in hand.
