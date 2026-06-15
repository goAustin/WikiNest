// `pnpm check:opencli` — deterministic validation for Phase 15's OpenCLI connector.
// Covers fixed command construction, shell-like query rejection, and normalization
// against representative Reddit/Google JSON shapes. Does not require OpenCLI.

import { buildOpenCliSearchCommand, normalizeOpenCliResults } from "../src/external/opencli.js";
import { cardsFromModelJson } from "../src/external/synthesis.js";
import { buildExternalResearchTranscript, revisePromptForExternalResearch } from "../src/external/writeback.js";

let failures = 0;
function check(label: string, cond: boolean): void {
  process.stdout.write(`${cond ? "  ok  " : "FAIL  "}${label}\n`);
  if (!cond) failures++;
}

function throws(label: string, fn: () => unknown): void {
  let ok = false;
  try { fn(); } catch { ok = true; }
  check(label, ok);
}

const reddit = buildOpenCliSearchCommand({ provider: "reddit", query: "Jongno Seoul dinner", limit: 5 });
check("reddit search command is allowlisted argv", reddit.args.join("\0") === ["reddit", "search", "Jongno Seoul dinner", "--limit", "5", "-f", "json", "--window", "background"].join("\0"));
const google = buildOpenCliSearchCommand({ provider: "google", query: "Jongno Seoul dinner", limit: 99 });
check("google search command clamps limit", google.args.includes("10"));
check("google search command opens in background", google.args.slice(-2).join(" ") === "--window background");
const xiaohongshu = buildOpenCliSearchCommand({ provider: "xiaohongshu", query: "Jongno Seoul dinner", limit: 3 });
check("xiaohongshu search command is allowlisted argv", xiaohongshu.args.join("\0") === ["xiaohongshu", "search", "Jongno Seoul dinner", "--limit", "3", "-f", "json", "--window", "background"].join("\0"));
const bilibili = buildOpenCliSearchCommand({ provider: "bilibili", query: "Jongno Seoul dinner", limit: 2 });
check("bilibili search command is allowlisted argv", bilibili.args.join("\0") === ["bilibili", "search", "Jongno Seoul dinner", "--limit", "2", "-f", "json", "--window", "background"].join("\0"));
throws("unsupported provider rejected", () => buildOpenCliSearchCommand({ provider: "bing" as never, query: "x", limit: 1 }));
throws("shell separator rejected", () => buildOpenCliSearchCommand({ provider: "reddit", query: "dinner; rm -rf .", limit: 1 }));
throws("subshell syntax rejected", () => buildOpenCliSearchCommand({ provider: "reddit", query: "dinner $(whoami)", limit: 1 }));

const redditResults = normalizeOpenCliResults("reddit", {
  results: [{
    title: "Dinner in Jongno",
    permalink: "/r/koreatravel/comments/abc/dinner/",
    subreddit: "koreatravel",
    author: "traveler",
    score: 42,
    num_comments: 11,
    created_utc: 1710000000,
    selftext: "Try a BBQ place near Jongno 3-ga.",
  }],
});
check("reddit result normalizes title", redditResults[0]?.title === "Dinner in Jongno");
check("reddit permalink becomes absolute", redditResults[0]?.url === "https://www.reddit.com/r/koreatravel/comments/abc/dinner/");
check("reddit metadata normalizes", redditResults[0]?.sourceLabel === "r/koreatravel" && redditResults[0]?.comments === 11);

const googleResults = normalizeOpenCliResults("google", [
  { title: "Jongno restaurants", link: "https://example.com/jongno", displayLink: "example.com", snippet: "A list of dinner options." },
]);
check("google result normalizes URL", googleResults[0]?.url === "https://example.com/jongno");
check("google source label normalizes", googleResults[0]?.sourceLabel === "example.com");

const xiaohongshuResults = normalizeOpenCliResults("xiaohongshu", [
  { title: "Jongno dinner note", url: "https://www.xiaohongshu.com/explore/abc", author: "local", likes: 12, published_at: "2026-06-01", description: "Dinner note." },
]);
check("xiaohongshu result normalizes URL", xiaohongshuResults[0]?.url === "https://www.xiaohongshu.com/explore/abc");
check("xiaohongshu metadata normalizes", xiaohongshuResults[0]?.sourceLabel === "Xiaohongshu" && xiaohongshuResults[0]?.score === 12 && xiaohongshuResults[0]?.createdAt === "2026-06-01");

const bilibiliResults = normalizeOpenCliResults("bilibili", [
  { title: "Jongno dinner video", url: "https://www.bilibili.com/video/BV123", author: "creator", score: 88 },
]);
check("bilibili result normalizes URL", bilibiliResults[0]?.url === "https://www.bilibili.com/video/BV123");
check("bilibili source label normalizes", bilibiliResults[0]?.sourceLabel === "Bilibili");

const cards = cardsFromModelJson({
  cards: [{
    title: "Jongno BBQ option",
    fit: "Works for the Day 1 dinner gap.",
    evidence: "One Reddit thread and one web result mention dinner options in Jongno.",
    confidence: "medium",
    caveats: ["Reddit is user-generated."],
    sourceIndexes: [0, 1],
  }],
}, [...redditResults, ...googleResults]);
check("model JSON becomes recommendation card", cards[0]?.title === "Jongno BBQ option");
check("card preserves source metadata", cards[0]?.sources[0]?.url === redditResults[0]?.url && cards[0]?.sources[1]?.url === googleResults[0]?.url);
check("card preserves confidence", cards[0]?.confidence === "medium");

const fileReq = {
  topic: "topic-seoul",
  topicName: "Seoul in 3 Days",
  provider: "reddit" as const,
  query: "Jongno Seoul dinner",
  context: {
    pagePath: "wiki/plans/Seoul in 3 Days.md",
    heading: "Day 1 — Jongno",
    gapText: "No dinner venue recorded for Day 1 in Jongno",
  },
  cards,
};
const transcript = buildExternalResearchTranscript(fileReq, "2026-06-14T12:00:00.000Z");
check("writeback transcript marks external approval", transcript.includes("Externally researched, user-approved source"));
check("writeback transcript uses display topic", transcript.includes("- Topic: Seoul in 3 Days"));
check("writeback transcript keeps gap context", transcript.includes("No dinner venue recorded for Day 1 in Jongno"));
check("writeback transcript keeps query and timestamp", transcript.includes("Jongno Seoul dinner") && transcript.includes("2026-06-14T12:00:00.000Z"));
check("writeback transcript keeps source URL", transcript.includes("https://www.reddit.com/r/koreatravel/comments/abc/dinner/"));
check("writeback transcript includes raw metadata JSON", transcript.includes("Raw normalized metadata") && transcript.includes('"provider": "reddit"'));
check(
  "writeback revise prompt uses plan revision wording",
  revisePromptForExternalResearch(fileReq) === "Revise the Seoul in 3 Days plan using the newly filed Day 1 Jongno dinner research.",
);

process.stdout.write(`\n${failures === 0 ? "All OpenCLI connector checks passed." : `${failures} check(s) FAILED.`}\n`);
process.exit(failures === 0 ? 0 : 1);
