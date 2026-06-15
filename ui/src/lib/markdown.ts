/* Markdown → Block adapter. The core stores pages as markdown; the design's reader
   renders a structured Block[] AST with inline wikilinks and citation chips. This
   bridges the two: it parses the wiki's own conventions — `[[Wikilink]]`,
   `[Source: file#heading]`, `(wiki/Page.md)` parenthetical citation,
   `[text](wiki/Page.md)` markdown link, **bold** — plus headings and bullet
   lists, into the exact Block/InlinePart shapes the reader already knows how to
   render. All citation forms resolve to the same underlined, clickable link
   shape (`{ link, text }`) the reader renders via `[[Wikilink]]`.

   Also used to parse a streamed query answer (a plain string with the same inline
   markers) into renderable parts. */

import { inlineText } from "./gapResearch";
import type { Block, FlagTone, GapActivation, InlinePart, TripMapData, TripMapPin } from "../types";

// One scanner for all inline markers: **bold**, [[wikilink]] (opt |alias),
// [text](http…) external link, [Source: id], and a `(wiki/…|raw/…)`
// parenthetical — the form plan notes use to cite a page (and the comma-
// separated multi-cite variant, e.g. `(wiki/A.md, wiki/B.md)`). The bare
// path is also accepted as the URL half of a markdown link. Order matters
// only for overlap, and these don't overlap ([Source: …] is never followed
// by a paren).
const INLINE =
  /\*\*(.+?)\*\*|\[\[([^\]]+?)\]\]|\[([^\]]+?)\]\(((?:https?:\/\/[^)\s]+|(?:wiki|raw)\/[^,)]+))\)|\[Source:\s*([^\]]+?)\]|\(((?:wiki|raw)\/[^,)]+(?:,\s*(?:wiki|raw)\/[^,)]+)*)\)/g;

/** A `[[Name]]` (or `[[path|Alias]]`) wikilink → a link part into the wiki. */
function wikilinkPart(inner: string): InlinePart {
  const [targetRaw, aliasRaw] = inner.split("|");
  const target = targetRaw.trim();
  const text = (aliasRaw ?? targetRaw).trim();
  // Bare page names map to wiki/<Name>.md; an explicit wiki//raw/ path is kept.
  const link =
    target.startsWith("wiki/") || target.startsWith("raw/")
      ? target.endsWith(".md") ? target : `${target}.md`
      : `wiki/${target}.md`;
  return { link, text };
}

/** A `(wiki/Page.md)` or `[text](wiki/Page.md)` citation → a link part.
    The display text defaults to the path's stem (decoded for `%20` etc.) and
    is overridden by an explicit `[text]` alias when present. */
function wikiPathPart(path: string, alias?: string): InlinePart {
  let stem = path.replace(/^(?:wiki|raw)\//, "").replace(/\.md$/, "");
  try { stem = decodeURIComponent(stem); } catch { /* keep encoded form on bad input */ }
  const link = path.endsWith(".md") ? path : `${path}.md`;
  return { link, text: alias ?? stem };
}

/** Parse one line/run of text into inline parts (strings, bold, links, citations). */
export function parseInline(text: string): InlinePart[] {
  const parts: InlinePart[] = [];
  let last = 0;
  INLINE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    if (m[1] !== undefined) parts.push({ strong: m[1] });
    else if (m[2] !== undefined) parts.push(wikilinkPart(m[2]));
    else if (m[3] !== undefined) {
      const url = m[4];
      if (url.startsWith("http")) parts.push({ href: url, text: m[3] });
      else parts.push(wikiPathPart(url, m[3]));
    }
    else if (m[5] !== undefined) parts.push({ cite: m[5].trim() });
    else if (m[6] !== undefined) {
      // Multi-path parenthetical: m[0] is "(wiki/A, wiki/B, …)"; m[6] is the
      // inner content. Emit one link per path, with the literal "," separator
      // kept between them; the surrounding parens are added back since the
      // regex consumed them.
      const paths = m[6].split(/,\s*/);
      parts.push("(");
      for (let i = 0; i < paths.length; i++) {
        if (i > 0) parts.push(", ");
        parts.push(wikiPathPart(paths[i]));
      }
      parts.push(")");
    }
    last = INLINE.lastIndex;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** Split one `| a | b |` row into trimmed cell strings (outer pipes dropped). */
function tableCells(line: string): string[] {
  const inner = line.replace(/^\|/, "").replace(/\|$/, "");
  return inner.split("|").map((c) => c.trim());
}

/** A `|---|:--:|` separator row — what distinguishes a table from a stray pipe line. */
const TABLE_SEP = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/;

/** Callout keyword at the start of a blockquote: `**Tip:**` / `**Warning:**` / `**Gap:**`. */
const CALLOUT = /^\*\*(Tip|Warning|Gap)[:：]?\*\*[:：]?\s*/i;
const TONE: Record<string, FlagTone> = { tip: "tip", warning: "warn", gap: "gap" };

/** Opening fence of a trip-map block: ```map (or ```maps). */
const MAP_FENCE = /^```maps?\s*$/i;

/** Clamp a model-emitted pin coordinate into the visible canvas. */
const clamp01 = (v: number) => Math.min(0.96, Math.max(0.04, v));

/** Parse the JSON payload of a ```map fence into renderable map data.
    Returns null when the payload is malformed — the block is then dropped rather
    than rendered as raw JSON (the markdown on disk still holds it verbatim). */
function parseMapFence(payload: string): { gap?: string; maps: TripMapData[] } | null {
  try {
    const raw = JSON.parse(payload);
    const rawMaps = Array.isArray(raw) ? raw : Array.isArray(raw?.maps) ? raw.maps : [raw];
    const maps: TripMapData[] = [];
    for (const m of rawMaps) {
      if (!m || typeof m.region !== "string" || !Array.isArray(m.pins)) continue;
      const pins: TripMapPin[] = [];
      for (const p of m.pins) {
        if (!p || typeof p.title !== "string") continue;
        const x = Number(p.x), y = Number(p.y);
        // Real coordinates (Phase 9) ride along when plausible; the renderer projects
        // them and ignores x/y on those pins. Same validity rules as src/ops/coords.ts.
        const lat = Number(p.lat), lng = Number(p.lng);
        const hasGeo = Number.isFinite(lat) && Number.isFinite(lng)
          && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
        pins.push({
          n: pins.length + 1,
          x: clamp01(Number.isFinite(x) ? x : 0.5),
          y: clamp01(Number.isFinite(y) ? y : 0.5),
          ...(hasGeo ? { lat, lng } : {}),
          ...(p.kind === "stay" || p.kind === "trip" ? { kind: p.kind } : {}),
          title: p.title,
          ...(p.day != null ? { day: String(p.day) } : {}),
          ...(typeof p.sub === "string" ? { sub: p.sub } : {}),
        });
      }
      if (pins.length) maps.push({ region: m.region, note: m.note, seed: m.seed, pins });
    }
    if (!maps.length) return null;
    return { ...(typeof raw?.gap === "string" && maps.length > 1 ? { gap: raw.gap } : {}), maps };
  } catch {
    return null;
  }
}

/**
 * Convert a page's markdown into reader blocks. The page title (first `# H1`) and
 * the `**Type:**` line are dropped — both are surfaced as chrome (title + kind tag).
 * The first paragraph becomes the serif `lead`; `##`/deeper headings become `h2`;
 * runs of `-`/`*` items become a `list`; `|`-rows with a `|---|` separator become a
 * `table`; `>` blockquotes become `flag` callouts (a leading Tip: / Warning: / Gap:
 * bold keyword sets the tone); a ```map fenced JSON block becomes a `maps` trip-map
 * (Phase 8); everything else is a paragraph.
 */
export function mdToBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  let items: InlinePart[][] = [];
  let tableLines: string[] = [];
  let quote: string[] = [];
  let mapLines: string[] | null = null; // non-null while inside a ```map fence
  let leadUsed = false;
  let h1Dropped = false;
  let currentHeading: string | undefined;
  let gapCount = 0;

  const flushPara = () => {
    const text = para.join(" ").trim();
    para = [];
    if (!text) return;
    if (!leadUsed) {
      blocks.push({ t: "lead", c: parseInline(text) });
      leadUsed = true;
    } else {
      blocks.push({ t: "p", c: parseInline(text) });
    }
  };
  const flushList = () => {
    if (!items.length) return;
    blocks.push({ t: "list", c: items });
    items = [];
    leadUsed = true; // content has begun; a later paragraph isn't the lead
  };
  const flushTable = () => {
    if (!tableLines.length) return;
    const rows = tableLines;
    tableLines = [];
    // Without the |---| separator it isn't a table — fall back to paragraph text.
    if (rows.length < 2 || !TABLE_SEP.test(rows[1])) {
      para.push(...rows);
      flushPara();
      return;
    }
    const head = tableCells(rows[0]).map(parseInline);
    const body = rows.slice(2).map((r) => {
      const cells = tableCells(r).map(parseInline);
      while (cells.length < head.length) cells.push([]); // ragged row → pad to header
      return cells.slice(0, head.length);
    });
    blocks.push({ t: "table", head, rows: body });
    leadUsed = true;
  };
  const flushQuote = () => {
    if (!quote.length) return;
    const text = quote.join(" ").trim();
    quote = [];
    if (!text) return;
    const m = text.match(CALLOUT);
    const keyword = m?.[1] ?? "";
    const tone = keyword ? TONE[keyword.toLowerCase()] : undefined;
    const body = parseInline(m ? text.slice(m[0].length) : text);
    const gap: GapActivation | undefined = tone === "gap"
      ? {
          id: `gap-${++gapCount}`,
          text: inlineText(body),
          ...(currentHeading ? { heading: currentHeading } : {}),
        }
      : undefined;
    blocks.push({
      t: "flag",
      title: m ? keyword[0].toUpperCase() + keyword.slice(1).toLowerCase() : "Note",
      ...(tone ? { tone } : {}),
      ...(gap && gap.text ? { gap } : {}),
      c: body,
    });
    leadUsed = true;
  };
  const flushAll = () => {
    flushPara();
    flushList();
    flushTable();
    flushQuote();
  };

  for (const raw of lines) {
    const line = raw.trim();

    // Inside a ```map fence: accumulate raw JSON until the closing fence.
    if (mapLines !== null) {
      if (/^```\s*$/.test(line)) {
        const parsed = parseMapFence(mapLines.join("\n"));
        mapLines = null;
        if (parsed) {
          blocks.push({ t: "maps", ...parsed });
          leadUsed = true;
        }
      } else {
        mapLines.push(raw);
      }
      continue;
    }
    if (MAP_FENCE.test(line)) {
      flushAll();
      mapLines = [];
      continue;
    }

    if (!h1Dropped && /^#\s+/.test(line)) {
      h1Dropped = true;
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      flushAll();
      continue;
    }
    if (/^\*\*Type:\*\*/.test(line)) continue; // shown as the kind tag instead
    if (/^\*\*Coords:\*\*/.test(line)) continue; // surfaced as the coords chip (Phase 9)

    const heading = line.match(/^#{2,6}\s+(.+)/);
    const item = line.match(/^[-*]\s+(.+)/);
    const tableRow = line.startsWith("|");
    const quoted = line.match(/^>\s?(.*)/);

    // A run of table/quote lines ends at the first line of any other shape.
    if (tableLines.length && !tableRow) flushTable();
    if (quote.length && !quoted) flushQuote();

    if (heading) {
      flushAll();
      currentHeading = heading[1].trim();
      blocks.push({ t: "h2", c: currentHeading });
    } else if (tableRow) {
      flushPara();
      flushList();
      tableLines.push(line);
    } else if (quoted) {
      flushPara();
      flushList();
      quote.push(quoted[1]);
    } else if (item) {
      flushPara();
      items.push(parseInline(item[1].trim()));
    } else if (!line) {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line);
    }
  }
  flushAll();
  return blocks;
}

/** First paragraph of a page, trimmed for the hover-preview summary. */
export function summaryOf(markdown: string): string {
  for (const block of mdToBlocks(markdown)) {
    if (block.t === "lead" || block.t === "p") {
      const text = (Array.isArray(block.c) ? block.c : [block.c])
        .map((p) => (typeof p === "string" ? p : "text" in p ? p.text : "strong" in p ? p.strong : ""))
        .join("");
      if (text.trim()) return text.length > 140 ? text.slice(0, 137) + "…" : text;
    }
  }
  return "";
}
