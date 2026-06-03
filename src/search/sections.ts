// Heading-section parsing for the BM25 index.
//
// Ported from the reference markdown_kb `parse_markdown` (`app/indexer.py`): the
// retrieval unit is a Markdown heading section, not a whole file or a fixed
// character window. A heading opens a new section and closes the previous one; a
// heading stack tracks ancestors so a deep heading carries its H1/H2 breadcrumb
// in `headingPath`. The stable `file#slug(heading)` id is the citation surface.

import { basename } from "node:path";
import { slugify, tokenize } from "./tokenize.js";

/** One retrievable heading section of a page. */
export interface Section {
  /** Stable citation id: `<file>#<slug(heading)>`, e.g. `Ada Lovelace.md#ada-lovelace`. */
  id: string;
  /** Source page filename (spaces preserved). */
  file: string;
  /** The section's own heading text. */
  heading: string;
  /** Ancestor headings inclusive of this one, e.g. ["Refund Policy", "Refund Timeline"]. */
  headingPath: string[];
  /** Body text between this heading and the next (trimmed). */
  content: string;
  /** Tokenized heading-path words + body words (drives BM25). */
  tokens: string[];
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/;

/**
 * Parse one page's text into heading sections.
 *
 * `file` is the citation/display name (filename with extension). Lines before the
 * first heading would otherwise be dropped; to avoid silently losing intro
 * content (a mitigation the reference lists), a `# <file-without-ext>` section is
 * synthesized when such content exists.
 */
export function parseMarkdown(file: string, text: string): Section[] {
  const results: Section[] = [];
  const headingStack: Array<{ level: number; text: string }> = [];
  let currentHeading: string | null = null;
  let currentPath: string[] = [];
  let contentLines: string[] = [];

  const flush = () => {
    if (currentHeading === null) return;
    const content = contentLines.join("\n").trim();
    const tokens = tokenize(currentPath.join(" ") + " " + content);
    if (tokens.length === 0) return;
    results.push({
      id: `${file}#${slugify(currentHeading)}`,
      file,
      heading: currentHeading,
      headingPath: [...currentPath],
      content,
      tokens,
    });
  };

  const lines = text.split("\n");
  for (const line of lines) {
    const match = HEADING_RE.exec(line);
    if (match) {
      flush();
      const level = match[1].length;
      const headingText = match[2];
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, text: headingText });
      currentHeading = headingText;
      currentPath = headingStack.map((h) => h.text);
      contentLines = [];
    } else if (currentHeading !== null) {
      contentLines.push(line);
    } else if (line.trim() !== "") {
      // Content before the first heading: open a synthetic file-name section so
      // the intro isn't dropped.
      const synthetic = basename(file).replace(/\.md$/i, "");
      currentHeading = synthetic;
      currentPath = [synthetic];
      contentLines = [line];
      headingStack.push({ level: 1, text: synthetic });
    }
  }

  flush();
  return results;
}
