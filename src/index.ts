import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadConfig, loadTriggerConfig } from "./config.js";
import { SentryClient } from "./sentry-client.js";
import { poll, discover } from "./poller.js";

// Load .env file if it exists (simple implementation, no dotenv dep)
function loadEnvFile(): void {
  try {
    const envPath = resolve(process.cwd(), ".env");
    const content = readFileSync(envPath, "utf-8");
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
  } catch {
    // .env file not found, that's fine
  }
}

function parseArgs(argv: string[]) {
  const args = argv.slice(2);
  const flags = {
    dryRun: false,
    force: false,
    discoverMode: false,
    noTrigger: false,
    project: undefined as string | undefined,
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
      case "--project":
        flags.project = args[++i];
        break;
      default:
        console.error(`Unknown flag: ${args[i]}`);
        process.exit(1);
    }
  }

  return flags;
}

async function main() {
  loadEnvFile();

  const flags = parseArgs(process.argv);
  const { authToken, orgSlug } = loadConfig();
  const client = new SentryClient(authToken, orgSlug);

  if (flags.discoverMode) {
    await discover(client);
    return;
  }

  const triggerConfig = loadTriggerConfig();

  console.log("Sentry Poller starting...");
  if (flags.dryRun) console.log("  (dry run — no files will be written)");
  if (flags.force) console.log("  (force mode — re-fetching all issues)");
  if (flags.noTrigger) console.log("  (trigger disabled — no Hurlicane dispatch)");
  if (flags.project) console.log(`  (filtering to project: ${flags.project})`);

  const result = await poll(client, {
    projectFilter: flags.project,
    dryRun: flags.dryRun,
    force: flags.force,
    noTrigger: flags.noTrigger,
    triggerConfig,
  });

  console.log("\n─── Results ───");
  console.log(`  Fetched: ${result.fetched}`);
  console.log(`  Skipped: ${result.skipped}`);
  console.log(`  Dispatched: ${result.dispatched}`);
  if (result.errors.length > 0) {
    console.log(`  Errors (${result.errors.length}):`);
    for (const err of result.errors) {
      console.log(`    - ${err}`);
    }
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
