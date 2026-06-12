// Phase 13 — skill packages. A skill is a folder under `skills/` with a SKILL.md
// (frontmatter `name` + trigger `description`, body = workflow instructions),
// optional `references/` docs, and `scripts/` the model never reimplements.
// Progressive disclosure: only the frontmatter rides ambiently in the plan-mode
// system prompt; the body enters context when the model commits to using the
// skill (task_skill_read). Skills are host-level, not per-topic.

import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface SkillInfo {
  /** The frontmatter `name` — what the model addresses the skill by. */
  name: string;
  /** The frontmatter trigger description, surfaced ambiently in the plan prompt. */
  description: string;
  /** Absolute path to the package folder (SKILL.md, references/, scripts/). */
  dir: string;
}

/** A file an artifact-producing tool wrote this run, collected for the query result. */
export interface ArtifactRef {
  /** Filename under the vault's `artifacts/` dir — the download id. */
  id: string;
  /** Human-facing filename (what the browser saves it as). */
  name: string;
}

/** Repo root = two levels up (`src/skills/` → repo). */
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The packages folder; overridable for tests (point at a temp dir). */
function skillsDir(): string {
  return process.env.WIKI_SKILLS_DIR ?? join(REPO_ROOT, "skills");
}

/**
 * Parse the two known frontmatter fields out of a SKILL.md. Not a YAML parser —
 * `name:` is a plain scalar and `description:` is a plain or folded (`>-`) scalar;
 * a folded value's indented continuation lines join with spaces. Returns null when
 * either field is missing (the caller skips the package).
 */
function parseFrontmatter(text: string): { name: string; description: string } | null {
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!m) return null;
  const lines = m[1].split("\n");
  const fields = new Map<string, string>();
  for (let i = 0; i < lines.length; i++) {
    const kv = /^(\w[\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    const key = kv[1];
    let value = kv[2].trim();
    if (value === ">-" || value === ">" || value === "") {
      const parts: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) parts.push(lines[++i].trim());
      value = parts.join(" ");
    }
    fields.set(key, value);
  }
  const name = fields.get("name");
  const description = fields.get("description");
  return name && description ? { name, description } : null;
}

/**
 * Scan the packages folder and return every parseable skill. A missing folder is
 * an empty list; an unparseable package is skipped with a warning, never fatal.
 */
export async function loadSkills(): Promise<SkillInfo[]> {
  const root = skillsDir();
  let entries: string[];
  try {
    entries = (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }

  const skills: SkillInfo[] = [];
  for (const entry of entries) {
    const dir = join(root, entry);
    try {
      const meta = parseFrontmatter(await readFile(join(dir, "SKILL.md"), "utf8"));
      if (!meta) throw new Error("missing name/description frontmatter");
      skills.push({ ...meta, dir });
    } catch (err) {
      console.warn(`[skills] skipping ${entry}: ${(err as Error).message}`);
    }
  }
  return skills;
}
