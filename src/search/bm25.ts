// BM25 index over heading sections.
//
// Ported from the reference markdown_kb `app/indexer.py` (BM25 scoring, heading
// boost, JSON persistence), but the reference's module-level globals are wrapped
// in a `KbIndex` class so the corpus + stats travel together and are testable.

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseMarkdown, type Section } from "./sections.js";
import { tokenize } from "./tokenize.js";

/** Special pages that are orientation/meta, not retrievable content. */
const EXCLUDED_FILES = new Set(["index.md", "log.md"]);

export interface IndexStats {
  files_indexed: number;
  sections_indexed: number;
  avg_doc_len: number;
  doc_freq: Record<string, number>;
}

export interface IndexPayload {
  sections: Section[];
  stats: IndexStats;
}

export interface RankedSection {
  section: Section;
  score: number;
}

const K1 = 1.5;
const B = 0.75;

export class KbIndex {
  sections: Section[] = [];
  private docFreq = new Map<string, number>();
  private avgDocLen = 0;
  filesIndexed = 0;

  /** Build the index from every non-excluded `*.md` page in `wikiDir`. */
  async build(wikiDir: string): Promise<{ filesIndexed: number; sectionsIndexed: number }> {
    const entries = await readdir(wikiDir, { withFileTypes: true });
    const files = entries
      .filter((e) => e.isFile() && e.name.endsWith(".md") && !EXCLUDED_FILES.has(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));

    this.sections = [];
    for (const file of files) {
      const text = await readFile(join(wikiDir, file), "utf8");
      this.sections.push(...parseMarkdown(file, text));
    }
    this.rebuildStats();
    return { filesIndexed: this.filesIndexed, sectionsIndexed: this.sections.length };
  }

  /** Recompute document frequencies, average length, and distinct-file count. */
  rebuildStats(): void {
    this.docFreq = new Map();
    let totalLen = 0;
    const fileSet = new Set<string>();
    for (const section of this.sections) {
      fileSet.add(section.file);
      totalLen += section.tokens.length;
      for (const term of new Set(section.tokens)) {
        this.docFreq.set(term, (this.docFreq.get(term) ?? 0) + 1);
      }
    }
    this.filesIndexed = fileSet.size;
    this.avgDocLen = this.sections.length > 0 ? totalLen / this.sections.length : 0;
  }

  /** Standard BM25 plus a +0.5 boost per query token that hits the heading path. */
  bm25Score(queryTokens: string[], section: Section): number {
    if (queryTokens.length === 0 || section.tokens.length === 0) return 0;
    const n = Math.max(this.sections.length, 1);
    const dl = section.tokens.length;
    const normDl = dl / Math.max(this.avgDocLen, 1);

    const termFreq = new Map<string, number>();
    for (const t of section.tokens) termFreq.set(t, (termFreq.get(t) ?? 0) + 1);

    let score = 0;
    for (const term of queryTokens) {
      const df = this.docFreq.get(term) ?? 0;
      if (df === 0) continue;
      const tf = termFreq.get(term) ?? 0;
      if (tf === 0) continue;
      const idf = Math.log((n - df + 0.5) / (df + 0.5) + 1);
      score += (idf * (tf * (K1 + 1))) / (tf + K1 * (1 - B + B * normDl));
    }

    const headingTokens = new Set(tokenize(section.headingPath.join(" ")));
    const querySet = new Set(queryTokens);
    let overlap = 0;
    for (const t of querySet) if (headingTokens.has(t)) overlap += 1;
    score += 0.5 * overlap;
    return score;
  }

  /** Top-`k` sections by score, dropping anything that scores 0. */
  search(query: string, k = 3): RankedSection[] {
    const queryTokens = tokenize(query);
    const ranked = this.sections.map((section) => ({
      section,
      score: this.bm25Score(queryTokens, section),
    }));
    ranked.sort((a, b) => b.score - a.score);
    return ranked.slice(0, k).filter((r) => r.score > 0);
  }

  // ---- persistence ----------------------------------------------------------

  toPayload(): IndexPayload {
    return {
      sections: this.sections,
      stats: {
        files_indexed: this.filesIndexed,
        sections_indexed: this.sections.length,
        avg_doc_len: this.avgDocLen,
        doc_freq: Object.fromEntries(this.docFreq),
      },
    };
  }

  async save(indexPath: string): Promise<void> {
    await mkdir(join(indexPath, ".."), { recursive: true });
    await writeFile(indexPath, JSON.stringify(this.toPayload(), null, 2), "utf8");
  }

  static fromPayload(payload: IndexPayload): KbIndex {
    const idx = new KbIndex();
    idx.sections = (payload.sections ?? []).map((s) => ({
      id: s.id,
      file: s.file,
      heading: s.heading,
      headingPath: [...(s.headingPath ?? [])],
      content: s.content ?? "",
      tokens: [...(s.tokens ?? [])],
    }));
    idx.rebuildStats();
    return idx;
  }

  /** Load a persisted index. Returns null if the file does not exist. */
  static async load(indexPath: string): Promise<KbIndex | null> {
    let raw: string;
    try {
      raw = await readFile(indexPath, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
    return KbIndex.fromPayload(JSON.parse(raw) as IndexPayload);
  }
}
