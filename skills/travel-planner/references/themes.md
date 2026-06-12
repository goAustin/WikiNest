# Themes

Ten palettes. Pick the one whose mood fits the destination and season — the goal
is "this feels right for the trip and looks good." Band text color (black vs.
white) is chosen automatically per palette, so every theme stays legible.

Run `python scripts/build_itinerary.py --list-themes` to print these with hex
values at any time. Colors are defined in the builder script (single source of
truth).

| Theme        | Primary (title/header) | Secondary (DAY band) | Best for |
|--------------|------------------------|----------------------|----------|
| `lavender`   | muted purple           | soft lavender        | Alpine, mountains, spring, gentle or romantic trips. |
| `sakura`     | navy                   | hot pink             | Japan, big cities, energetic high-contrast itineraries. |
| `ocean`      | deep teal              | aqua                 | Coasts, islands, summer, beach/diving trips. |
| `forest`     | forest green           | fresh green          | National parks, hiking, nature, eco escapes. |
| `sunset`     | burnt orange           | coral                | Road trips, deserts, golden-hour vibes. |
| `sand`       | warm brown             | tan                  | Mediterranean, Middle East, ruins, slow travel. |
| `wine`       | burgundy               | rose                 | Wine country, autumn, fine dining, culture. |
| `midnight`   | dark slate             | electric blue        | Nightlife, modern cities, business + leisure. |
| `matcha`     | olive                  | sage                 | Tea regions, countryside, calm minimalist trips. |
| `coral_reef` | turquoise              | coral-orange         | Tropical, snorkeling, vibrant warm-weather travel. |

Notes:
- The reference examples correspond to `lavender` (the Dolomites planner) and
  `sakura` (the Japan planner).
- Tip/recommendation cells use a warm highlight fill that complements every
  theme, so food recs read consistently regardless of palette.
- Don't default to one theme out of habit — varying it by destination is part of
  what makes each plan feel considered.
