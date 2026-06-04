/* Markdown → Block adapter. The core stores pages as markdown; the design's reader
   renders a structured Block[] AST with inline wikilinks and citation chips. This
   bridges the two: it parses the wiki's own conventions — `[[Wikilink]]`,
   `[Source: file#heading]`, **bold** — plus headings and bullet lists, into the
   exact Block/InlinePart shapes the reader already knows how to render.

   Also used to parse a streamed query answer (a plain string with the same inline
   markers) into renderable parts. */

import type { Block, InlinePart } from "../types";

// One scanner for all inline markers: **bold**, [[wikilink]] (opt |alias),
// [Source: id]. Order matters only for overlap, and these don't overlap.
const INLINE = /\*\*(.+?)\*\*|\[\[([^\]]+?)\]\]|\[Source:\s*([^\]]+?)\]/g;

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
    else if (m[3] !== undefined) parts.push({ cite: m[3].trim() });
    last = INLINE.lastIndex;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/**
 * Convert a page's markdown into reader blocks. The page title (first `# H1`) and
 * the `**Type:**` line are dropped — both are surfaced as chrome (title + kind tag).
 * The first paragraph becomes the serif `lead`; `##`/deeper headings become `h2`;
 * runs of `-`/`*` items become a `list`; everything else is a paragraph.
 */
export function mdToBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  let items: InlinePart[][] = [];
  let leadUsed = false;
  let h1Dropped = false;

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

  for (const raw of lines) {
    const line = raw.trim();
    if (!h1Dropped && /^#\s+/.test(line)) {
      h1Dropped = true;
      continue;
    }
    if (/^\*\*Type:\*\*/.test(line)) continue; // shown as the kind tag instead

    const heading = line.match(/^#{2,6}\s+(.+)/);
    const item = line.match(/^[-*]\s+(.+)/);

    if (heading) {
      flushPara();
      flushList();
      blocks.push({ t: "h2", c: heading[1].trim() });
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
  flushPara();
  flushList();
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
