// task_geocode — verified coordinates for ONE physical place via the OpenCage
// adapter (Phase 11). The split that keeps lookups honest: the MODEL supplies the
// disambiguating context (it has the source / page in front of it), the GEOCODER
// supplies the numbers, and the result is a ready-to-paste `**Coords:**` line so
// the model copies rather than transcribes. Registered only when OPENCAGE_API_KEY
// is set (runOperation), and only write-mode prompts mention it — the read-only
// query/plan paths never look anything up.

import { geocode } from "../../geo/geocode.js";
import type { Tool } from "./types.js";

export const geocodeTool: Tool = {
  name: "task_geocode",
  description:
    "Look up verified coordinates for ONE physical place via the OpenCage geocoder. " +
    "Always include disambiguating locality in the query — \"place, city, country\" " +
    "(e.g. \"Namsan, Seoul, South Korea\"), never a bare name. Returns a ready-to-paste " +
    "**Coords:** line (decimals already match the lookup's precision) plus the matched " +
    "address; verify the match is the intended place. If it reports no confident match, " +
    "omit the Coords line — do not guess from memory.",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "The place with locality context, e.g. \"Alhambra, Granada, Spain\"",
      },
    },
    required: ["query"],
    additionalProperties: false,
  },
  isReadOnly: true,
  isMutating: false,
  // OpenCage's free tier allows 1 request/second — serialize lookups.
  isConcurrencySafe: () => false,

  async validateInput(input: unknown) {
    const query = (input as { query?: unknown })?.query;
    if (typeof query !== "string" || !query.trim()) {
      return { valid: false, message: "query must be a non-empty string" };
    }
    return { valid: true };
  },

  async checkPermissions() {
    return { behavior: "allow" };
  },

  async call(input: unknown, _ctx, signal) {
    const query = (input as { query: string }).query.trim();
    try {
      const hit = await geocode(query, signal);
      if (!hit) {
        return {
          content:
            `No confident match for "${query}" — omit the Coords line for this place ` +
            `(do not guess from memory).`,
          isError: false,
        };
      }
      return {
        content:
          `**Coords:** ${hit.lat}, ${hit.lng}\n` +
          `(matched: ${hit.formatted} · confidence ${hit.confidence}/10 — if this is not ` +
          `the intended place, omit the line)`,
        isError: false,
      };
    } catch (err) {
      return { content: (err as Error).message, isError: true };
    }
  },
};
