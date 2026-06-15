# Deepseek v4 Pro Testing Manual: Xiaohongshu and Bilibili OpenCLI Providers

## Scope

This manual is for validating the "Research this gap" external-search provider expansion from Reddit/Google to:

- `xiaohongshu`
- `bilibili`

OpenCLI reference: <https://github.com/jackwener/opencli>

The code path under test is intentionally read-only. It should only run OpenCLI `search` commands, normalize JSON results, synthesize recommendation cards, and optionally file user-selected findings through the existing wiki ingest flow.

## Current Local Observation

Observed on 2026-06-15:

- `opencli doctor` passed: daemon running, extension connected, connectivity OK.
- Sandboxed live searches failed with `BROWSER_CONNECT`.
- Unsandboxed Xiaohongshu searches returned valid JSON but no results:
  - `opencli xiaohongshu search "Jongno Seoul dinner" --limit 1 -f json --window background` -> `[]`
  - `opencli xiaohongshu search "首尔 美食" --limit 1 -f json --window background` -> `[]`
- Unsandboxed Bilibili searches failed:
  - `opencli bilibili search "Jongno Seoul dinner" --limit 1 -f json --window background`
  - `opencli bilibili search "首尔 美食" --limit 1 -f json --window background`
  - Error: `TypeError: Failed to fetch`

Treat these observations as environment-specific. The implementation should still be tested with a network/session where both platforms are reachable.

## Files To Inspect

- `src/external/opencli.ts`
- `src/api/server.ts`
- `src/api/types.ts`
- `ui/src/api/client.ts`
- `ui/src/types.ts`
- `scripts/check-opencli-connector.ts`
- `scripts/e2e-gap-research.ts`
- `docs/phase-15-opencli-gap-research.md`

## Preflight

Run:

```bash
opencli --version
opencli doctor
opencli xiaohongshu search --help
opencli bilibili search --help
```

Expected:

- OpenCLI is installed.
- Browser Bridge daemon and extension are connected.
- `xiaohongshu search <query>` supports `--limit`, `-f json`, and `--window background`.
- `bilibili search <query>` supports `--limit`, `-f json`, and `--window background`.

If either help command fails, the app should not show that provider in the "Available providers" list.

## Deterministic Tests

Run:

```bash
npm run check:opencli
npm run check:api
npm run typecheck
```

Expected:

- `check:opencli` passes command construction checks for all four providers.
- Unsupported providers such as `bing` are rejected.
- Shell-like query syntax is rejected.
- Xiaohongshu and Bilibili fixture results normalize into `ExternalSearchResult`.
- `check:api` passes existing API boundary checks.
- `typecheck` passes with the expanded `ExternalProvider` union.

## Live OpenCLI Provider Tests

Use queries likely to produce platform-native results:

```bash
opencli xiaohongshu search "首尔 美食" --limit 3 -f json --window background
opencli xiaohongshu search "上海 咖啡" --limit 3 -f json --window background
opencli bilibili search "首尔 美食" --limit 3 -f json --window background
opencli bilibili search "上海 咖啡" --limit 3 -f json --window background
```

Expected successful shape:

- Command exits `0`.
- Output is valid JSON.
- Output is either an array or an object containing rows under a key such as `results`, `items`, `data`, `rows`, or `children`.
- Each useful row has a title-like field and a URL-like field.

Acceptable but degraded result:

- Xiaohongshu exits `0` and returns `[]`. The app should show `Found 0 xiaohongshu results.` and should not crash.

Failure to investigate:

- Bilibili exits nonzero with `TypeError: Failed to fetch`.
- OpenCLI reports `BROWSER_CONNECT`.
- Command hangs longer than the app's 15 second search timeout.
- Command returns non-JSON output when `-f json` is set.

For platform failures, rerun with trace:

```bash
opencli xiaohongshu search "首尔 美食" --limit 3 -f json --window background --trace retain-on-failure
opencli bilibili search "首尔 美食" --limit 3 -f json --window background --trace retain-on-failure
```

## App-Level Manual Test

1. Start the API server:

   ```bash
   npm run serve
   ```

2. Start the UI in another terminal:

   ```bash
   cd ui
   VITE_API_URL=http://localhost:8787 npm run dev
   ```

3. Open the UI and navigate to a plan page containing a `> **Gap:** ...` callout.

4. Click `Research this gap`.

5. Click `Enable external search`.

6. Confirm provider buttons include:

   - Reddit
   - Google
   - Xiaohongshu
   - Bilibili

   Only providers whose `opencli <provider> search --help` succeeds should appear.

7. Enter a Chinese query such as `首尔 美食`.

8. Click `Xiaohongshu`.

9. Click `Bilibili`.

Expected:

- The browser stays on LLM-Wiki or refocuses to it after OpenCLI work.
- Each selected provider sends exactly one external search request.
- The UI shows either recommendation cards, zero-result feedback, or a readable `Search failed: ...` message.
- No console errors appear.
- No wiki files are modified until the user selects recommendation cards and clicks `File selected findings`.

## Filing Test

Only run this if at least one provider returns usable results and recommendation cards are generated.

1. Select one or more recommendation cards.
2. Click `File selected findings`.
3. Confirm a raw transcript and wiki summary are created.
4. Confirm the transcript includes:
   - original gap context
   - provider id
   - query
   - retrieval timestamp
   - selected cards
   - source URLs
   - raw normalized metadata
5. Confirm the UI offers `Revise plan with new research`.
6. Confirm one undoable git commit is created.

## Potential Issues

- `BROWSER_CONNECT`: Browser Bridge or daemon state differs between `doctor` and browser-backed adapter execution. Restart the daemon, confirm Chrome extension connectivity, and retry outside sandboxed shells.
- `TypeError: Failed to fetch`: The platform request failed inside the browser context. This may be platform blocking, regional network access, login/session state, CORS-like browser behavior, or adapter drift.
- Empty JSON array: The adapter reached the platform but found no parseable results. Retry with Chinese queries and broader terms before treating it as a provider outage.
- Non-JSON output: The connector expects `-f json`; any banner, login prompt, or traceback will surface as `OpenCLI returned non-JSON output`.
- Provider missing from UI: The capability check only shows providers whose `opencli <provider> search --help` exits successfully.
- Search times out: The server caps live OpenCLI search at 15 seconds. Slow platform pages may need OpenCLI adapter fixes rather than a longer app timeout.
- Login wall or bot checks: Xiaohongshu and Bilibili may require an authenticated or warmed browser session even for read-only search.
- Sparse recommendation cards: Search results can normalize successfully but the selected LLM may fail synthesis. The UI should surface `Recommendation synthesis failed: ...` without losing raw results.
- Filing failure after successful search: Check model/API key configuration, because filing selected findings uses the existing ingest path and selected research model.

## Acceptance Criteria

- The app accepts exactly these external providers: `reddit`, `google`, `xiaohongshu`, `bilibili`.
- Capability checks are read-only and use only `opencli <provider> search --help`.
- Search commands are argv-only, JSON-only, bounded by limit, and pass `--window background`.
- Unsupported provider ids still return `unsupported external provider`.
- Xiaohongshu/Bilibili failures produce readable UI errors, not crashes.
- Successful platform results preserve source URLs and raw metadata through recommendation cards and filed transcripts.
