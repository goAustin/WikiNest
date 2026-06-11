/* Suggested starter prompts for the chat pane.

   The provider/model lineup that used to live here is now served by the core
   (GET /api/providers, via api.getProviders) so there's a single source of truth
   and the picker knows which providers actually have an API key configured (§3.3). */

// Content-agnostic since the demo seed was removed — these must make sense
// against whatever the user has (or hasn't) ingested yet.
export const suggested = [
  "What does this topic cover so far?",
  "Summarize my most recent source",
];
