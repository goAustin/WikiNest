// Per-topic page-type schema (Phase 7) — the low-level read/write of a vault's
// taxonomy (`<vault>/schema.json`) plus the built-in templates that seed it. A leaf
// module like collections.ts (types + node fs/path only) so the ops and prompts can
// read a vault's types without importing the Core↔UI API. Unlike collections.json
// (display-only, gitignored), schema.json shapes what the LLM writes, so it is
// TRACKED in the vault's git — a schema switch and its re-categorization undo together.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TopicSchema, TopicType } from "./types.js";

export function schemaPath(dir: string): string {
  return join(dir, "schema.json");
}

// "One summary page per ingested source" is an engine invariant (it's how raw/
// sources stay discoverable and citable), not a taxonomy choice — every schema
// keeps a `summary` type. Relabelable, not removable (readSchema re-adds it).
export const SUMMARY_TYPE: TopicType = {
  id: "summary",
  label: "Summaries",
  rule: "the condensed view of a single ingested source (one per source)",
};

const ZH_SUMMARY_TYPE: TopicType = {
  id: "summary",
  label: "摘要",
  rule: "单个导入来源的浓缩视图（每个来源一个）",
};

/** The built-in templates: the schema-switch options for existing topics. `knowledge`
 *  doubles as the fallback for vaults with no schema.json (= exactly the pre-phase-7
 *  taxonomy) and for new topics created without KNOWLEDGE elements. */
export const TEMPLATES: { id: string; label: string; types: TopicType[] }[] = [
  {
    id: "knowledge",
    label: "Knowledge",
    types: [
      { id: "concept", label: "Concepts", rule: "an idea or topic that spans sources (broader than a single entity)" },
      { id: "entity", label: "Entities", rule: "a person, place, organization, or thing referenced across sources" },
      SUMMARY_TYPE,
    ],
  },
  {
    id: "travel",
    label: "Travel",
    types: [
      { id: "location", label: "Locations", rule: "a city, region, or neighborhood the trip moves through or stays in", coords: true },
      { id: "attraction", label: "Attractions", rule: "a specific sight, activity, or place worth visiting", coords: true },
      { id: "cuisine", label: "Cuisine", rule: "a dish, food market, restaurant, or eating experience" },
      SUMMARY_TYPE,
    ],
  },
  {
    id: "message-log",
    label: "Message log",
    types: [
      { id: "person", label: "People", rule: "someone who appears in the messages" },
      { id: "event", label: "Events", rule: "a gathering, decision, or happening the messages describe" },
      { id: "note", label: "Key Notes", rule: "a key fact, commitment, or piece of information worth keeping" },
      SUMMARY_TYPE,
    ],
  },
];

export function templateById(id: string | undefined): { id: string; label: string; types: TopicType[] } {
  return TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0];
}

// A type id must be a single lowercase word: it's written as `**Type:** <Id>` in page
// bodies and matched back by classify()'s `(\w+)` capture.
const TYPE_ID = /^[a-z][a-z0-9]*$/;
const HAN = /[\u3400-\u9fff\uf900-\ufaff]/;

/** One user-defined KNOWLEDGE element from the new-topic form: the label is the
 *  sidebar group the UI shows; the optional rule is the user's "what belongs here"
 *  sentence (the agent's categorize instruction). */
export interface KnowledgeElement {
  label: string;
  rule?: string;
}

/**
 * Turn the user's KNOWLEDGE elements into the vault's schema types. ASCII labels keep
 * deriving ids from labels (lowercased, non-alphanumerics stripped — the `**Type:** <Id>`
 * word). Non-Latin labels get stable generated ids (`type1`, `type2`, …) so valid
 * Chinese labels do not collapse into the English fallback taxonomy. Rows with an
 * empty label, an unusable ASCII id, or a duplicate id/label are dropped. The engine's
 * `summary` type is always appended. Returns null when nothing valid remains, so the
 * caller can fall back to the default taxonomy.
 */
export function typesFromElements(elements: KnowledgeElement[]): TopicType[] | null {
  const out: TopicType[] = [];
  const seen = new Set<string>();
  const seenLabels = new Set<string>();
  for (const e of elements) {
    const label = (typeof e?.label === "string" ? e.label : "").trim();
    const asciiId = label.toLowerCase().replace(/[^a-z0-9]/g, "");
    const id = TYPE_ID.test(asciiId) ? asciiId : HAN.test(label) ? nextGeneratedTypeId(seen) : "";
    const labelKey = label.toLocaleLowerCase();
    if (!label || !TYPE_ID.test(id) || seen.has(id) || seenLabels.has(labelKey) || id === SUMMARY_TYPE.id) continue;
    seen.add(id);
    seenLabels.add(labelKey);
    const rule = (typeof e.rule === "string" ? e.rule : "").trim() || `a page that belongs under "${label}"`;
    out.push({ id, label, rule });
  }
  if (out.length === 0) return null;
  out.push(summaryTypeForLabels(out.map((t) => t.label)));
  return out;
}

function nextGeneratedTypeId(seen: ReadonlySet<string>): string {
  for (let i = 1; ; i++) {
    const id = `type${i}`;
    if (!seen.has(id)) return id;
  }
}

function summaryTypeForLabels(labels: string[]): TopicType {
  return labels.some((label) => HAN.test(label)) ? ZH_SUMMARY_TYPE : SUMMARY_TYPE;
}

/**
 * Read the vault's schema, normalizing away malformed rows. Missing/corrupt file or
 * no valid types ⇒ the knowledge template (zero migration for pre-phase-7 vaults).
 * The required `summary` type is re-added if a hand-edited file dropped it.
 */
export async function readSchema(dir: string): Promise<TopicSchema> {
  let types: TopicType[] = [];
  try {
    const parsed = JSON.parse(await readFile(schemaPath(dir), "utf8")) as { types?: unknown };
    const rows = Array.isArray(parsed.types) ? parsed.types : [];
    types = rows
      .filter(
        (t): t is TopicType =>
          !!t &&
          typeof (t as TopicType).id === "string" &&
          TYPE_ID.test((t as TopicType).id) &&
          typeof (t as TopicType).label === "string" &&
          typeof (t as TopicType).rule === "string",
      )
      // `coords` passes through only as an explicit true, and never on `summary` —
      // a summary is one-per-source by invariant, never a single place.
      .map((t) => ({ id: t.id, label: t.label, rule: t.rule, ...(t.coords === true && t.id !== SUMMARY_TYPE.id ? { coords: true } : {}) }));
  } catch {
    /* absent or corrupt — fall back below */
  }
  if (types.length === 0) return { types: [...templateById("knowledge").types] };
  if (!types.some((t) => t.id === SUMMARY_TYPE.id)) types.push(summaryTypeForLabels(types.map((t) => t.label)));
  return { types };
}

export async function writeSchema(dir: string, schema: TopicSchema): Promise<void> {
  await writeFile(schemaPath(dir), JSON.stringify(schema, null, 2) + "\n", "utf8");
}
