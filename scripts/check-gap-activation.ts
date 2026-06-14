// `pnpm check:gaps` — deterministic validation for Phase 15 gap activation.
// Covers extraction of multiple `> **Gap:**` callouts and the request draft/query
// built before any external-search provider is chosen.

import { buildGapResearchDraft, extractGapActivations } from "../ui/src/lib/gapResearch.js";

let failures = 0;
function check(label: string, cond: boolean): void {
  process.stdout.write(`${cond ? "  ok  " : "FAIL  "}${label}\n`);
  if (!cond) failures++;
}

const markdown = `# Seoul in 3 Days

**Type:** Plan

## Day 1 — Jongno

Morning plan.

> **Gap:** No dinner venue recorded for Day 1 in Jongno

## Day 2 — Hongdae

> **Tip:** Keep the afternoon flexible.

> **Gap:** Missing late-night cafe fallback.
> Prefer somewhere near transit.
`;

const gaps = extractGapActivations(markdown);
check("extracts only Gap callouts", gaps.length === 2);
check("first gap keeps text", gaps[0]?.text === "No dinner venue recorded for Day 1 in Jongno");
check("first gap keeps heading", gaps[0]?.heading === "Day 1 — Jongno");
check("multi-line gap joins text", gaps[1]?.text === "Missing late-night cafe fallback. Prefer somewhere near transit.");
check("second gap keeps heading", gaps[1]?.heading === "Day 2 — Hongdae");

const draft = buildGapResearchDraft({
  topic: "Seoul in 3 Days",
  pagePath: "wiki/plans/Seoul.md",
  heading: gaps[0]?.heading,
  gapText: gaps[0]?.text ?? "",
});
check("draft preserves active topic", draft.topic === "Seoul in 3 Days");
check("draft preserves page path", draft.context?.pagePath === "wiki/plans/Seoul.md");
check("draft preserves gap text", draft.context?.gapText === gaps[0]?.text);
check("suggested query uses section, topic, focus, and Reddit", draft.query === "Jongno Seoul dinner recommendations Reddit");

process.stdout.write(`\n${failures === 0 ? "All gap activation checks passed." : `${failures} check(s) FAILED.`}\n`);
process.exit(failures === 0 ? 0 : 1);
