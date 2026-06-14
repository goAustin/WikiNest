import { execFile } from "node:child_process";
import type { ExternalCapabilitiesResult, ExternalProvider, ExternalProviderCapability } from "../api/types.js";

const OPENCLI_BIN = process.env.OPENCLI_BIN?.trim() || "opencli";
const TIMEOUT_MS = 5_000;
const MAX_OUTPUT = 32_000;

interface CommandResult {
  ok: boolean;
  missing: boolean;
  output: string;
}

function runOpenCli(args: string[]): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(OPENCLI_BIN, args, { timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT }, (err, stdout, stderr) => {
      const output = `${stdout ?? ""}${stderr ?? ""}`.trim();
      if (!err) {
        resolve({ ok: true, missing: false, output });
        return;
      }
      const e = err as NodeJS.ErrnoException & { code?: string | number; killed?: boolean };
      resolve({ ok: false, missing: e.code === "ENOENT", output: output || e.message });
    });
  });
}

function shortReason(output: string): string {
  const first = output.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  return first ? first.slice(0, 240) : "command unavailable";
}

function browserAdaptersUnavailable(output: string): boolean {
  const text = output.toLowerCase();
  return (
    /browser[-\s]+backed adapters?.*unavailable/.test(text) ||
    /browser adapters?.*unavailable/.test(text) ||
    /browser.*unavailable/.test(text) ||
    /playwright.*(missing|not installed|unavailable|failed)/.test(text)
  );
}

async function providerCapability(id: ExternalProvider, label: string, args: string[]): Promise<ExternalProviderCapability | null> {
  const result = await runOpenCli(args);
  if (result.missing) return null;
  if (!result.ok) return null;
  return { id, label, available: true };
}

export async function externalCapabilities(): Promise<ExternalCapabilitiesResult> {
  const doctor = await runOpenCli(["doctor"]);
  if (doctor.missing) {
    return {
      installed: false,
      setupRequired: true,
      providers: [],
      message: "OpenCLI is not installed or not on PATH. Install OpenCLI, then restart the server.",
    };
  }

  if (!doctor.ok || browserAdaptersUnavailable(doctor.output)) {
    return {
      installed: true,
      setupRequired: true,
      providers: [],
      message: "OpenCLI is installed, but browser-backed adapters are not available. Run `opencli doctor` for setup details.",
      doctor: { ok: doctor.ok, ...(doctor.output ? { output: shortReason(doctor.output) } : {}) },
    };
  }

  const found = await Promise.all([
    providerCapability("reddit", "Reddit", ["reddit", "search", "--help"]),
    providerCapability("google", "Google", ["google", "search", "--help"]),
  ]);
  const providers = found.filter((p): p is ExternalProviderCapability => !!p);

  if (providers.length === 0) {
    return {
      installed: true,
      setupRequired: true,
      providers: [],
      message: "OpenCLI is installed, but no supported read-only search providers are available.",
      doctor: { ok: true, ...(doctor.output ? { output: shortReason(doctor.output) } : {}) },
    };
  }

  return {
    installed: true,
    setupRequired: false,
    providers,
    message: "OpenCLI external search is available for this session.",
    doctor: { ok: true },
  };
}
