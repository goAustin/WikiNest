---
name: travel-planner
description: >-
  Turn the wiki's trip knowledge into a polished, color-styled travel itinerary
  as an Excel (.xlsx) file. Use this whenever someone wants help planning a
  trip, a day-by-day itinerary, a travel schedule, or a "行程表"/旅遊計畫 — even
  casually ("plan me 5 days in Kyoto", "help me figure out a Dolomites hiking
  trip", "make a spreadsheet for our Italy vacation"). Trigger it when the user
  wants destination ideas, routing between cities, local highlights, food
  recommendations, transport, lodging areas, or durations gathered together AND
  laid out as a styled spreadsheet they can keep or edit. Also use it when the
  user asks to turn loose trip notes into a clean itinerary file. Do NOT use it
  for booking flights/hotels, for a single quick fact ("what's the capital of
  Peru"), or when the user explicitly wants a Word doc, PDF, or slide deck
  instead of a spreadsheet.
license: Proprietary
---

# Travel Planner

Turn a travel idea into a researched, day-by-day itinerary rendered as a
polished Excel file. The look is modeled on real trip planners: a colored title
banner, a header row, bold **DAY divider bands**, highlighted cells for
food/tips, red text for time-sensitive warnings, and blue map/booking
hyperlinks.

There are two halves to the job, and both matter:

1. **Ground** the trip in the user's wiki so the content is genuinely theirs —
   not generic.
2. **Generate** the file by assembling a JSON spec and running the bundled
   builder (`task_skill_run`), which owns all the styling so output stays
   consistent.

## Workflow

### 1. Understand the trip
Pull what you can from the conversation; ask only for what blocks good planning.
Useful to know: destination(s), trip length or dates, traveler interests
(hiking, food, museums, nightlife, relaxed vs. packed), home airport/region (for
routing and for the home currency), and budget sensitivity. If the user already
gave a clear brief, don't interrogate them — plan with reasonable assumptions
and state them.

### 2. Ground every fact in the wiki
Don't plan from memory — the user's wiki is the source of truth. Read every page
that bears on the trip (and follow its `[[links]]`) before assembling the spec;
a fact you cannot trace to a wiki page must not appear in the file. Gather:

- **Routing**: how to get between cities/areas and rough travel times.
- **Highlights per area**: the genuinely worthwhile sights/activities, grouped
  so each day is geographically sensible (don't crisscross).
- **Local transport**: trains/buses/cable cars/ferries, and notable timing
  constraints (last bus, first departure, seasonal closures).
- **Food**: a few specific, well-regarded local dishes or spots — these become
  the highlighted tip cells, which is a signature of this format.
- **Lodging areas**: which town/neighborhood to base in each night (not specific
  hotels unless asked).
- **Practical timing**: durations, sunset times for scenic spots, reservation
  needs.

Where the wiki lacks something the plan needs, leave it out or mark it plainly
(a red "check transport" note in the user's language) — never paper over a gap
with invented or remembered facts. Keep map/booking links found in wiki pages —
they go straight into the spec as hyperlinks.

### 3. Match the user's language
Write the entire itinerary — column labels, day headings, locations, notes — in
**the language the user is writing in**. If they wrote in Traditional Chinese,
the output is Traditional Chinese; if English, English; and so on. The builder
and styling are language-agnostic, so only the content text changes.

### 4. Pick a theme
Read `references/themes.md` (via `task_skill_read`) and choose the palette
whose mood fits the destination/season — greens for a national-park trip, ocean tones for islands,
sakura (navy + pink) for a Japan city trip, lavender for an alpine trip, etc.
Any palette is legible (band text color is auto-chosen), so optimize for
"does this feel right for the trip and look good." Don't reuse the same theme
reflexively — let the destination guide it.

### 5. Decide the columns
Columns are flexible; define only what the trip needs. Common setups:

- **Date-based** (good for multi-week trips): `Date`, `Weekday`, `Location`,
  `Transport`, `Duration`, `Stay`, `Notes`.
- **Time-based** (good for tightly scheduled days): `Schedule` (time ranges),
  `Location`, `Transport`, `Duration`, `Notes`.

Add **cost columns only when budget is relevant** to the user (they mention
money, or it's a trip where cost tracking clearly helps). When you do, include
two: the **local currency** and the user's **home currency**, e.g. `費用(JPY)`
and `費用(NTD)`, or `Cost (EUR)` and `Cost (USD)`. Give cost columns a
`number_format` like `"#,##0"`. Omit cost columns entirely otherwise — an empty
budget column looks unfinished.

### 6. Assemble the spec and build
Write a JSON spec (see the compact example below; full reference in
`references/spec_schema.md`), then call:

```
task_skill_run(skill: "travel-planner", script: "build_itinerary.py",
               spec: <the JSON>, filename: "<short-name>.xlsx")
```

`"show_totals": true` (SUM formulas for cost columns) is fine as-is — Excel
recalculates formulas on open, no extra step needed.

The produced file is offered to the user as a download automatically — mention
it in one closing line; never invent a link to it.

## The styling vocabulary

Each cell value is either a plain value or an object that adds emphasis. Use
these deliberately — they're what makes the plan readable at a glance:

- **Highlighted tip** (warm fill): food/activity recommendations and "don't
  miss" notes → `{"text": "推薦吃「牛舌善治郎」", "highlight": true}`
- **Warning text** (red): time-sensitive or easy-to-miss facts — last bus,
  first departure, no breakfast included, sunset time →
  `{"text": "最晚為19:50", "color": "red"}`
- **Hyperlink** (blue, underlined): map pins and booking pages →
  `{"text": "地圖", "link": "https://maps.app.goo.gl/..."}`
- **Plain emphasis**: `{"text": "...", "bold": true}` or any hex/named color.

Use highlights sparingly so they stand out (a couple per day, not every row).
For **transport**, use short labels consistent with the language — e.g.
飛機/火車/巴士/汽車/走路 or Flight/Train/Bus/Car/Walk. Lodging rows read well as a
location cell colored red, like `(宿)...`, matching the reference style.

## Compact spec example

```json
{
  "title": "【日本東北】山形・藏王｜行程表",
  "theme": "sakura",
  "stripe": false,
  "columns": [
    {"key": "time", "label": "時間表", "width": 18},
    {"key": "loc",  "label": "地點",   "width": 30},
    {"key": "jpy",  "label": "費用(JPY)", "width": 12, "align": "right", "number_format": "#,##0"},
    {"key": "tw",   "label": "交通",   "width": 8,  "align": "center"},
    {"key": "dur",  "label": "耗時",   "width": 8,  "align": "center"},
    {"key": "note", "label": "備註",   "width": 40}
  ],
  "days": [
    {
      "label": "DAY - 1",
      "heading": "12/11(三) 台灣 > 山形",
      "rows": [
        {"cells": {"time": "10:15-14:25", "loc": "桃園機場 > 仙台機場",
                   "jpy": 65945, "tw": "飛機", "dur": "3.5hr"}},
        {"cells": {"time": "15:30-16:00", "loc": "仙台車站(晚餐)", "tw": "鐵路", "dur": "2hr",
                   "note": {"text": "推薦吃「牛舌善治郎」", "highlight": true}}},
        {"cells": {"loc": {"text": "(宿)JR東日本大都會大飯店 ★沒附早餐", "color": "red"},
                   "jpy": 2837,
                   "note": {"text": "地圖", "link": "https://maps.app.goo.gl/example"}}}
      ]
    }
  ]
}
```

`days[].rows` can also contain `{"section": "移動至東部"}` for a light in-day
sub-divider. See `references/spec_schema.md` for every field, and
`references/themes.md` for the palettes.

## Quality bar
- Days are geographically coherent and realistically paced (build in rest time;
  don't pack twelve sights into one day).
- Specific, not generic — real dish names, real transit lines, real towns.
- Highlights and warnings are used where they genuinely help, not everywhere.
- The file opens clean: aligned costs, working links, no empty leftover columns.
