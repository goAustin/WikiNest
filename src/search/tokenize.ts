// Tokenization and slugs for the BM25 knowledge-base index.
//
// Ported from the reference markdown_kb (`app/indexer.py`): same token regex,
// stop-word list, and slug rules, so behavior matches that implementation. Pure
// functions — no state.

/** Match runs of lowercase alphanumerics; everything else is a separator. */
const TOKEN_RE = /[a-z0-9]+/g;

/** Small English stop-word list (verbatim from the reference). */
export const STOP_WORDS: ReadonlySet<string> = new Set([
  "a", "an", "and", "are", "can", "do", "does", "for", "from", "how", "i",
  "is", "it", "my", "of", "the", "to", "what", "when", "which",
]);

/** Lowercase, extract `[a-z0-9]+` runs, drop stop-words. */
export function tokenize(text: string): string[] {
  const matches = text.toLowerCase().match(TOKEN_RE);
  if (!matches) return [];
  return matches.filter((t) => !STOP_WORDS.has(t));
}

/** Lowercase, collapse non-alphanumerics to `-`, trim. Empty → "section". */
export function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "section";
}
