import { loadConfig, loadTriggerConfig, RUN_LOG_FILE } from "./config.js";
import { SentryClient } from "./sentry-client.js";
import { poll, discover } from "./poller.js";
import { appendRunLog, buildRunLogEntry } from "./run-log.js";
import { parseArgs, loadEnvFile, UnknownFlagError, MissingValueError } from "./cli.js";
import { log } from "./logger.js";

async function main() {
  loadEnvFile();

  let flags;
  try {
    flags = parseArgs(process.argv);
  } catch (err) {
    if (err instanceof UnknownFlagError || err instanceof MissingValueError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
  const { authToken, orgSlug } = loadConfig();
  const client = new SentryClient(authToken, orgSlug);

  if (flags.discoverMode) {
    await discover(client);
    return;
  }

  const triggerConfig = loadTriggerConfig();

  log.info("Sentry Poller starting", {
    dryRun: flags.dryRun,
    force: flags.force,
    noTrigger: flags.noTrigger,
    project: flags.project ?? null,
  });

  const startedAt = new Date();
  const result = await poll(client, {
    projectFilter: flags.project,
    dryRun: flags.dryRun,
    force: flags.force,
    noTrigger: flags.noTrigger,
    triggerConfig,
  });
  const finishedAt = new Date();
  const durationMs = finishedAt.getTime() - startedAt.getTime();

  log.info("Sentry Poller finished", {
    fetched: result.fetched,
    skipped: result.skipped,
    dispatched: result.dispatched,
    errorCount: result.errors.length,
    durationMs,
  });

  if (!flags.dryRun) {
    const entry = buildRunLogEntry({
      startedAt,
      finishedAt,
      result,
      client: client.getMetrics(),
      dryRun: flags.dryRun,
      force: flags.force,
      projectFilter: flags.project,
    });
    try {
      await appendRunLog(RUN_LOG_FILE, entry);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.warn("Failed to append run log", { error: msg });
    }
  }

  if (result.errors.length > 0) {
    for (const errMsg of result.errors) {
      log.error("Poll error", { error: errMsg });
    }
    process.exit(1);
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  log.error("Fatal error", { error: msg });
  process.exit(1);
});
