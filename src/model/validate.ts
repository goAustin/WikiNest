// Shared model preconditions for the mutating/agentic paths. These fail FAST with a
// clear message instead of letting an unconfigured key or an incapable model reach the
// vendor and bounce back as an opaque 401/400. Two callers:
//   - runOperation (ingest/file-answer): requires a configured, tool-capable model.
//   - captureSource's image route: requires a configured, vision-capable model BEFORE
//     the OCR call (which runs before runOperation), so the check has to live here, not
//     only in runOperation.
//
// Capability defaults differ on purpose (see registry.ts ModelSpec): `tools` is absent ⇒
// capable (only flaky local models opt OUT with tools:false); `vision` is absent ⇒ NOT
// capable (vision is opt-in, declared per model).

import { DEFAULT_MODEL, isConfigured, modelById, resolveProvider } from "./registry.js";

export type Capability = "tools" | "vision";

/** Throw a clear setup error if the model's provider has no API key. */
export function assertModelConfigured(model?: string): void {
  const spec = resolveProvider(model);
  if (!isConfigured(spec)) {
    throw new Error(
      `${spec.label} is not configured — set ${spec.envKey} to use ` +
        `${model ? `model "${model}"` : "the default model"} for ingest/file-answer.`,
    );
  }
}

/** Throw a clear capability error if the model can't do `capability`. */
export function assertModelCan(model: string | undefined, capability: Capability): void {
  // A blank id means "use the default model", so check that model's capabilities.
  const effective = model || DEFAULT_MODEL;
  const spec = modelById(effective);
  if (capability === "tools") {
    // Absent ⇒ capable; only an explicit tools:false is refused.
    if (spec?.tools === false) {
      throw new Error(
        `Model "${effective}" does not support tool use — choose a tool-capable model ` +
          `for ingest/file-answer (the cloud default, or a local model registered ` +
          `tools:true — see docs/ollama-local-models.md).`,
      );
    }
    return;
  }
  // vision: absent ⇒ NOT capable (vision is opt-in per model).
  if (spec?.vision !== true) {
    throw new Error(
      `Model "${effective}" cannot read images — importing a screenshot/image needs a ` +
        `vision-capable model. Pick one of the vision importer models (e.g. GPT-5 mini ` +
        `or MiniMax M3), or import this as a PDF/text source instead.`,
    );
  }
}
