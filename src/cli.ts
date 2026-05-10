import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface CliFlags {
  dryRun: boolean;
  force: boolean;
  discoverMode: boolean;
  noTrigger: boolean;
  project: string | undefined;
}

export class UnknownFlagError extends Error {
  constructor(public flag: string) {
    super(`Unknown flag: ${flag}`);
    this.name = "UnknownFlagError";
  }
}

export class MissingValueError extends Error {
  constructor(public flag: string) {
    super(`Missing value for ${flag}`);
    this.name = "MissingValueError";
  }
}

export function parseArgs(argv: string[]): CliFlags {
  const args = argv.slice(2);
  const flags: CliFlags = {
    dryRun: false,
    force: false,
    discoverMode: false,
    noTrigger: false,
    project: undefined,
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--dry-run":
        flags.dryRun = true;
        break;
      case "--force":
        flags.force = true;
        break;
      case "--discover":
        flags.discoverMode = true;
        break;
      case "--no-trigger":
        flags.noTrigger = true;
        break;
      case "--project": {
        const value = args[++i];
        if (value === undefined) throw new MissingValueError("--project");
        flags.project = value;
        break;
      }
      default:
        throw new UnknownFlagError(args[i]);
    }
  }

  return flags;
}

// Minimal .env parser. No quoting or escape handling; matches what the
// previous inline implementation did. process.env keys already set in the
// environment win — file values do not override.
export function loadEnvFile(envPath?: string): void {
  const path = envPath ?? resolve(process.cwd(), ".env");
  let content: string;
  try {
    content = readFileSync(path, "utf-8");
  } catch {
    return;
  }
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const value = trimmed.slice(eqIdx + 1).trim();
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}
