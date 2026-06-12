#!/usr/bin/env python3
"""Build a styled travel-itinerary .xlsx from a JSON spec.

This is the single source of truth for the visual style. The skill's job is to
research a trip and assemble the JSON spec; this script renders it consistently
so every plan looks polished without re-deriving colors and layout each time.

Usage:
    python build_itinerary.py --spec spec.json --out plan.xlsx
    python build_itinerary.py --list-themes        # print palettes + vibes

See references/spec_schema.md for the full spec format.
"""
import argparse
import json
import sys

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

# --- Palette set -------------------------------------------------------------
# Each theme: primary (title + header band), secondary (DAY divider band),
# tint (optional zebra stripe), highlight (warm fill for tip/recommendation
# cells). Band text color is chosen automatically by luminance, so any palette
# stays legible. Pick the one whose mood fits the destination/season.
THEMES = {
    "lavender":   {"primary": "7A5FB0", "secondary": "B4A7D6", "tint": "F3F0FA",
                   "highlight": "FFF2CC", "vibe": "Soft alpine pastels — mountains, spring, gentle or romantic trips."},
    "sakura":     {"primary": "2C2C3E", "secondary": "E84C7D", "tint": "FCEEF3",
                   "highlight": "FFF3C4", "vibe": "Navy + hot pink, high contrast — Japan, cities, energetic itineraries."},
    "ocean":      {"primary": "1F4E5F", "secondary": "2E9CB0", "tint": "EAF5F7",
                   "highlight": "FFF3C4", "vibe": "Deep teal + aqua — coasts, islands, summer, diving/beach trips."},
    "forest":     {"primary": "2D5A3D", "secondary": "4CAF7D", "tint": "EAF5EE",
                   "highlight": "FFF3C4", "vibe": "Greens — national parks, hiking, nature, eco escapes."},
    "sunset":     {"primary": "B5532A", "secondary": "F08A4B", "tint": "FCF0E8",
                   "highlight": "FFF1D6", "vibe": "Warm orange/coral — road trips, deserts, golden-hour vibes."},
    "sand":       {"primary": "8C6B4F", "secondary": "C9A87C", "tint": "F7F1E8",
                   "highlight": "FBEFD3", "vibe": "Warm neutrals — Mediterranean, Middle East, ruins, slow travel."},
    "wine":       {"primary": "5C2233", "secondary": "9C3A56", "tint": "F6EAEE",
                   "highlight": "FBE9D0", "vibe": "Burgundy — wine country, autumn, fine-dining or cultural trips."},
    "midnight":   {"primary": "1B2330", "secondary": "3A86FF", "tint": "EEF2F8",
                   "highlight": "FFF3C4", "vibe": "Dark slate + electric blue — nightlife, modern cities, business + leisure."},
    "matcha":     {"primary": "5A6B3B", "secondary": "93A85B", "tint": "F2F4E8",
                   "highlight": "FBF3D0", "vibe": "Muted olive/cream — tea regions, countryside, calm minimalist trips."},
    "coral_reef": {"primary": "16697A", "secondary": "FF7B54", "tint": "E8F2F4",
                   "highlight": "FFE3B3", "vibe": "Turquoise + coral — tropical, snorkeling, vibrant warm-weather travel."},
}

NAMED_COLORS = {  # convenient text colors for warnings / emphasis / links
    "red": "C0392B", "blue": "2A6FDB", "green": "1E8449",
    "orange": "D35400", "purple": "7A5FB0", "gray": "7F7F7F", "grey": "7F7F7F",
}

GRID = "DDDDDD"
DEFAULT_FONT = "Arial"  # Excel substitutes a CJK face automatically when needed


def _norm_hex(c):
    if not c:
        return None
    c = str(c).lstrip("#")
    if c.lower() in NAMED_COLORS:
        return NAMED_COLORS[c.lower()]
    return c.upper()


def _text_on(bg_hex):
    """Pick black or white text for readability against a background color."""
    h = _norm_hex(bg_hex)
    r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
    return "1A1A1A" if lum > 0.6 else "FFFFFF"


def _fill(hex_color):
    h = _norm_hex(hex_color)
    return PatternFill("solid", fgColor=h)


def _safe_sheet_title(title):
    bad = set('[]:*?/\\')
    cleaned = "".join(c for c in title if c not in bad).strip()
    return (cleaned or "Itinerary")[:31]


def build(spec, out_path):
    theme_name = spec.get("theme", "sakura")
    theme = THEMES.get(theme_name, THEMES["sakura"])
    columns = spec["columns"]
    ncols = len(columns)
    use_stripe = bool(spec.get("stripe", False))
    base_font = spec.get("font", DEFAULT_FONT)

    wb = Workbook()
    ws = wb.active
    ws.title = _safe_sheet_title(spec.get("sheet_title", spec.get("title", "Itinerary")))
    ws.sheet_view.showGridLines = False

    thin = Side(style="thin", color=GRID)
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    last_col = get_column_letter(ncols)
    r = 1

    # --- Title banner --------------------------------------------------------
    title = spec.get("title", "")
    if title:
        ws.merge_cells(f"A{r}:{last_col}{r}")
        c = ws.cell(row=r, column=1, value=title)
        c.fill = _fill(theme["primary"])
        c.font = Font(name=base_font, bold=True, size=16, color=_text_on(theme["primary"]))
        c.alignment = Alignment(horizontal="left", vertical="center", indent=1)
        ws.row_dimensions[r].height = 34
        r += 1

    # --- Column header row ----------------------------------------------------
    header_row = r
    for i, col in enumerate(columns, start=1):
        c = ws.cell(row=r, column=i, value=col.get("label", ""))
        c.fill = _fill(theme["primary"])
        c.font = Font(name=base_font, bold=True, size=11, color=_text_on(theme["primary"]))
        c.alignment = Alignment(horizontal=col.get("align", "left"),
                                vertical="center", wrap_text=True)
        c.border = border
        ws.column_dimensions[get_column_letter(i)].width = col.get("width", 16)
    ws.row_dimensions[r].height = 24
    r += 1

    col_keys = [col["key"] for col in columns]
    col_align = {col["key"]: col.get("align", "left") for col in columns}
    col_fmt = {col["key"]: col.get("number_format") for col in columns}
    cost_cols = [col["key"] for col in columns if col.get("number_format")]
    data_start = r
    stripe_idx = 0

    def render_cell(cell, value, key):
        """Render one data cell from a scalar or a styled-object value."""
        fill = None
        font_color = "1A1A1A"
        bold = False
        underline = None
        text = value
        if isinstance(value, dict):
            text = value.get("text", value.get("link", ""))
            if value.get("highlight"):
                fill = _fill(theme["highlight"])
                font_color = "5A4500"
            if value.get("color"):
                font_color = _norm_hex(value["color"])
            if value.get("bold"):
                bold = True
            link = value.get("link")
            if link:
                cell.hyperlink = link
                font_color = NAMED_COLORS["blue"]
                underline = "single"
                if not value.get("text"):
                    text = link
        cell.value = text
        if fill:
            cell.fill = fill
        cell.font = Font(name=base_font, size=10, bold=bold,
                         color=font_color, underline=underline)
        cell.alignment = Alignment(horizontal=col_align.get(key, "left"),
                                   vertical="top", wrap_text=True)
        if col_fmt.get(key) and isinstance(text, (int, float)):
            cell.number_format = col_fmt[key]
        cell.border = border

    for day in spec.get("days", []):
        # DAY divider band
        ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=ncols)
        label = day.get("label", "")
        heading = day.get("heading", "")
        band_text = label if not heading else f"{label}\u2002\u2002{heading}" if label else heading
        c = ws.cell(row=r, column=1, value=band_text)
        c.fill = _fill(theme["secondary"])
        c.font = Font(name=base_font, bold=True, size=12, color=_text_on(theme["secondary"]))
        c.alignment = Alignment(horizontal="left", vertical="center", indent=1)
        for cc in range(1, ncols + 1):  # border across the merged band
            ws.cell(row=r, column=cc).border = border
        ws.row_dimensions[r].height = 26
        r += 1

        for row in day.get("rows", []):
            if "section" in row:  # light in-day sub-divider
                ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=ncols)
                c = ws.cell(row=r, column=1, value=row["section"])
                c.fill = _fill(theme["tint"])
                c.font = Font(name=base_font, bold=True, size=10,
                              italic=True, color=_norm_hex(theme["secondary"]))
                c.alignment = Alignment(horizontal="left", vertical="center", indent=1)
                for cc in range(1, ncols + 1):
                    ws.cell(row=r, column=cc).border = border
                r += 1
                continue
            cells = row.get("cells", {})
            stripe_on = use_stripe and (stripe_idx % 2 == 1)
            for i, key in enumerate(col_keys, start=1):
                cell = ws.cell(row=r, column=i)
                render_cell(cell, cells.get(key, ""), key)
                if stripe_on and cell.fill.fgColor.rgb in (None, "00000000"):
                    cell.fill = _fill(theme["tint"])
            stripe_idx += 1
            r += 1

        if day.get("spacer_after", True):
            r += 1  # blank breathing room between days

    # --- Optional totals row for numeric cost columns ------------------------
    if spec.get("show_totals") and cost_cols:
        data_end = r - 1
        first_key = col_keys[0]
        tc = ws.cell(row=r, column=1, value=spec.get("totals_label", "TOTAL"))
        tc.font = Font(name=base_font, bold=True, size=10, color="1A1A1A")
        tc.alignment = Alignment(horizontal="left", vertical="center", indent=1)
        tc.border = border
        for i, key in enumerate(col_keys, start=1):
            if i == 1:
                continue
            cell = ws.cell(row=r, column=i)
            if key in cost_cols:
                letter = get_column_letter(i)
                cell.value = f"=SUM({letter}{data_start}:{letter}{data_end})"
                cell.number_format = col_fmt[key]
                cell.font = Font(name=base_font, bold=True, size=10, color="1A1A1A")
                cell.alignment = Alignment(horizontal=col_align.get(key, "right"), vertical="center")
            cell.border = border
        ws.row_dimensions[r].height = 22

    ws.freeze_panes = ws.cell(row=header_row + 1, column=1)
    wb.save(out_path)
    return out_path


def list_themes():
    print("Available themes (pick the mood that fits the trip):\n")
    for name, t in THEMES.items():
        print(f"  {name:<12} #{t['primary']} / #{t['secondary']} / tip #{t['highlight']}")
        print(f"  {'':<12} {t['vibe']}\n")


def main():
    ap = argparse.ArgumentParser(description="Build a styled travel itinerary .xlsx")
    ap.add_argument("--spec", help="Path to JSON spec file")
    ap.add_argument("--out", help="Output .xlsx path")
    ap.add_argument("--list-themes", action="store_true", help="List palettes and exit")
    args = ap.parse_args()

    if args.list_themes:
        list_themes()
        return
    if not args.spec or not args.out:
        ap.error("--spec and --out are required (or use --list-themes)")

    with open(args.spec, encoding="utf-8") as f:
        spec = json.load(f)
    path = build(spec, args.out)
    print(f"Wrote {path}  (theme: {spec.get('theme', 'sakura')}, "
          f"{len(spec.get('days', []))} day blocks)")


if __name__ == "__main__":
    main()
