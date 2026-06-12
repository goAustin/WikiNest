# Itinerary Spec Schema

The builder (`scripts/build_itinerary.py`) consumes one JSON object. This file
documents every field. Keep content in the user's language; keys stay in
English.

## Top level

| Field          | Type    | Required | Notes |
|----------------|---------|----------|-------|
| `title`        | string  | no       | Big banner across the top (e.g. trip name). |
| `sheet_title`  | string  | no       | Worksheet tab name; defaults to `title` (auto-trimmed to 31 chars, illegal chars stripped). |
| `theme`        | string  | no       | One of the palette names (see `themes.md`). Default `sakura`. |
| `stripe`       | bool    | no       | Subtle zebra tint on data rows. Default `false` (matches reference look). |
| `font`         | string  | no       | Font family. Default `Arial`; Excel substitutes a CJK face automatically. |
| `columns`      | array   | **yes**  | Column definitions, left to right. |
| `days`         | array   | **yes**  | Day blocks, top to bottom. |
| `show_totals`  | bool    | no       | Append a TOTAL row with SUM formulas for numeric columns (Excel computes them on open). |
| `totals_label` | string  | no       | Label for the totals row. Default `"TOTAL"`. |

## `columns[]`

| Field           | Type   | Required | Notes |
|-----------------|--------|----------|-------|
| `key`           | string | **yes**  | Stable id used in `rows[].cells`. |
| `label`         | string | **yes**  | Header text shown to the user. |
| `width`         | number | no       | Column width. Default 16. Give wide text columns (location, notes) 28–42. |
| `align`         | string | no       | `left` (default), `center`, or `right`. Use `center` for transport/duration, `right` for costs. |
| `number_format` | string | no       | e.g. `"#,##0"` for currency. Presence marks the column as numeric (used by totals and right-align). |

## `days[]`

| Field          | Type   | Required | Notes |
|----------------|--------|----------|-------|
| `label`        | string | no       | e.g. `"DAY - 1"` or `"DAY 1 - 2"`. |
| `heading`      | string | no       | Route/theme for the day, e.g. `"12/11(三) 台灣 > 山形"`. Shown beside the label on the colored band. |
| `rows`         | array  | **yes**  | Activity rows and optional sub-dividers. |
| `spacer_after` | bool   | no       | Blank row after the day for breathing room. Default `true`. |

## `days[].rows[]`

Two shapes:

**Activity row** — `{"cells": { <columnKey>: <value>, ... }}`
Any column key may be omitted (renders blank).

**Sub-divider** — `{"section": "移動至東部"}`
A light in-day band spanning all columns, for splitting a long day.

## Cell values

A cell value is either a scalar (string or number) or a styled object:

| Field       | Type        | Effect |
|-------------|-------------|--------|
| `text`      | string/num  | The visible content. |
| `highlight` | bool        | Warm fill — use for food/recommendation/"don't miss" cells. |
| `color`     | string      | Font color: named (`red`, `blue`, `green`, `orange`, `purple`, `gray`) or hex (`"C0392B"`). Use `red` for time-sensitive warnings. |
| `bold`      | bool        | Bold text. |
| `link`      | string URL  | Makes the cell a hyperlink (blue, underlined). If `text` is omitted, the URL itself shows. |

Numbers in a column with a `number_format` are formatted accordingly (e.g.
`65945` → `65,945`). Pass costs as plain numbers, not pre-formatted strings, so
formatting and any totals work.

## Full example

```json
{
  "title": "藍氏｜多洛米蒂健行 14 日",
  "theme": "lavender",
  "columns": [
    {"key": "date", "label": "日期", "width": 10, "align": "center"},
    {"key": "wd",   "label": "週",   "width": 5,  "align": "center"},
    {"key": "loc",  "label": "地點", "width": 34},
    {"key": "tw",   "label": "交通", "width": 10, "align": "center"},
    {"key": "dur",  "label": "耗時", "width": 8,  "align": "center"},
    {"key": "stay", "label": "住宿", "width": 22},
    {"key": "note", "label": "備註", "width": 40}
  ],
  "days": [
    {
      "label": "DAY 1 - 2",
      "heading": "交通日 - 台灣 > 多洛米蒂",
      "rows": [
        {"cells": {"date": "9/12", "wd": "五", "loc": "桃機 > 馬爾彭薩機場",
                   "tw": "飛機", "dur": "15hr", "stay": "睡飛機"}},
        {"cells": {"date": "9/13", "wd": "六", "loc": "馬爾彭薩 > 維洛納 > 多洛米蒂",
                   "tw": "火車・汽車", "dur": "4hr", "stay": "Str. Plan de Tieia 複合大樓"}}
      ]
    },
    {
      "label": "DAY 3 - 10",
      "heading": "多洛米蒂健行",
      "rows": [
        {"cells": {"date": "9/14", "wd": "日", "loc": "刀鋒山 + Sass Rigais",
                   "tw": "走路", "dur": "18min",
                   "note": {"text": "登山口(纜車)", "link": "https://maps.app.goo.gl/x"}}},
        {"section": "移動至多洛米蒂東部"},
        {"cells": {"date": "9/18", "wd": "四", "loc": "五塔峰 Cinque Torri",
                   "tw": "汽車", "dur": "1.5hr",
                   "note": {"text": "爬升 10K / 400M", "color": "red"}}}
      ]
    }
  ]
}
```
