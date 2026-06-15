# Phase 15 — OpenCLI Gap Research

## Summary

Add a read-only external research flow that helps fill explicit wiki gaps, using
OpenCLI as the v1 acquisition layer. For the "Seoul in 3 Days" example, a Day 1
dinner Gap can trigger an approved OpenCLI search against Reddit, Google,
Xiaohongshu, or Bilibili, show
ranked recommendation cards, and let the user file selected findings back as a
normal raw source plus wiki summary.

The original plan is not patched automatically. After filing, the user can revise
or regenerate the plan through the existing plan flow using the newly added wiki
knowledge.

## Functional Modules

### 1. Gap Activation Module

- Detect actionable `> **Gap:** ...` callouts in rendered Plan pages and plan chat
  turns.
- Add a contextual action on each Gap, such as `Research this gap`.
- Build a structured research request from the gap text plus local context:
  - active topic
  - current page or plan path when available
  - day or section heading, such as `Day 1 — Jongno`
  - gap text, such as `No dinner venue recorded for Day 1 in Jongno`
  - user-visible suggested query, such as `Jongno Seoul dinner recommendations Reddit`

### 2. Consent And Capability Module

- Use session-level consent: before the first external search in a chat session,
  ask the user to enable external search for that session.
- Show available providers from OpenCLI capability checks:
  - `reddit`
  - `google`, if `opencli google search` is installed and available
  - `xiaohongshu`, if `opencli xiaohongshu search` is installed and available
  - `bilibili`, if `opencli bilibili search` is installed and available
- If OpenCLI is missing or `opencli doctor` indicates browser-backed adapters are
  unavailable, show a setup message instead of attempting search.
- External search remains explicitly user-triggered; no automatic background
  searching.

### 3. OpenCLI Connector Module

- Add a server-side connector that shells out to `opencli` with bounded, JSON-only
  commands.
- V1 supported commands:
  - Reddit search: `opencli reddit search <query> --limit <n> -f json`
  - Reddit thread expansion: `opencli reddit read <post-url-or-id> --depth 2 -f json`
  - Google search: `opencli google search <query> --limit <n> -f json`, only if
    present in the OpenCLI registry
  - Xiaohongshu search: `opencli xiaohongshu search <query> --limit <n> -f json`,
    only if present in the OpenCLI registry
  - Bilibili search: `opencli bilibili search <query> --limit <n> -f json`, only if
    present in the OpenCLI registry
- Normalize command output into a common `ExternalSearchResult` shape:
  - `provider`
  - `title`
  - `url`
  - `sourceLabel`
  - `author`
  - `score`
  - `comments`
  - `createdAt`
  - `snippet`
  - `raw`
- Enforce guardrails:
  - fixed command allowlist only
  - timeout per command
  - max result count
  - no write/action OpenCLI commands
  - cancellation via the existing SSE abort pattern

### 4. Recommendation Synthesis Module

- Given normalized search results, ask the selected model to produce
  recommendation cards.
- Cards include:
  - venue or topic title
  - why it fits the gap
  - evidence summary
  - source links
  - confidence label: `low`, `medium`, or `high`
  - caveat if the source is user-generated or weakly verified
- The model may summarize and rank, but source URLs and retrieval metadata are
  preserved from the connector.
- For the Seoul example, cards might be "Jongno Korean BBQ option", "Gwangjang
  Market dinner fallback", or "Ikseon-dong casual dinner area", depending on
  results.

### 5. Review UI Module

- Present recommendation cards below the Gap.
- Let the user select one or more cards for filing.
- Include a compact evidence drawer per card with source links and snippets.
- Primary actions:
  - `File selected findings`
  - `Search again`
  - `Dismiss`
- Do not show a markdown diff in v1.

### 6. Writeback / Ingest Module

- On `File selected findings`, create a temporary markdown research transcript
  containing:
  - original gap context
  - query strings
  - providers
  - retrieval timestamp
  - selected recommendation cards
  - source URLs and snippets
  - raw normalized metadata
- Feed that markdown into the existing ingest path so the system stores:
  - immutable raw source under `raw/`
  - a normal wiki summary page
  - index and log updates
  - one undoable git commit
- The filed summary should clearly mark the material as externally researched and
  user-approved.
- The original plan remains unchanged. The UI should offer a follow-up action:
  `Revise plan with new research`.

### 7. Plan Revision Flow

- Reuse existing plan mode.
- Suggested follow-up prompt after filing:
  - `Revise the Seoul in 3 Days plan using the newly filed Day 1 Jongno dinner research.`
- The grounding contract remains unchanged: plan facts must cite wiki pages, so
  the new summary becomes the citeable source.
- Filing the revised plan continues to use the existing `fileAnswer(..., mode:
  "plan")` path.

## Public Interfaces / Types

Add server/client types equivalent to:

```ts
type ExternalProvider = "reddit" | "google" | "xiaohongshu" | "bilibili";

interface ExternalSearchRequest {
  topic: string;
  provider: ExternalProvider;
  query: string;
  context?: {
    pagePath?: string;
    heading?: string;
    gapText?: string;
  };
  limit?: number;
}

interface ExternalSearchResult {
  provider: ExternalProvider;
  title: string;
  url: string;
  sourceLabel?: string;
  author?: string;
  score?: number;
  comments?: number;
  createdAt?: string;
  snippet?: string;
  raw: unknown;
}

interface RecommendationCard {
  id: string;
  title: string;
  fit: string;
  evidence: string;
  confidence: "low" | "medium" | "high";
  caveats: string[];
  sources: ExternalSearchResult[];
}
```

Add API endpoints:

- `GET /api/external/capabilities`
- `POST /api/external/search` as SSE or JSON, returning results plus
  recommendation cards
- `POST /api/external/file` as SSE, ingesting selected cards as a raw source plus
  wiki summary

## Test Plan

- Unit test Gap extraction from plan markdown with multiple `Gap` callouts.
- Unit test OpenCLI command construction rejects unsupported providers, command
  names, and shell-like query injection.
- Unit test normalization for Reddit search/read JSON fixtures.
- API test: missing OpenCLI returns a capability/setup response, not a crash.
- API test: external search is read-only and does not touch wiki files.
- API test: filing selected findings creates one undoable ingest commit with raw
  source, wiki summary, index update, and log entry.
- UI test: Gap action opens cards, session consent gates first search, selected
  cards can be filed, and follow-up revise action appears.
- Regression test: normal query, plan generation, and existing `File into wiki`
  behavior remain unchanged.

## Assumptions

- V1 uses OpenCLI only; no native Reddit API or separate browser automation.
- Consent is session-scoped after the first explicit approval.
- Writeback stores external findings as `raw/` plus a normal wiki summary, not as
  a direct patch to the original plan.
- Gap closure happens through a separate plan revision/regeneration step.
- Recommendation cards are sufficient review for v1; no diff preview is required.
