import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { PollResult } from "./poller.js";
import type { ClientMetrics } from "./sentry-client.js";

export interface RunLogEntry {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  fetched: number;
  skipped: number;
  dispatched: number;
  errorCount: number;
  projects: Array<{
    projectKey: string;
    fetched: number;
    skipped: number;
    pagesFetched: number;
    pruned: number;
    errorCount: number;
  }>;
  client: ClientMetrics;
  dryRun: boolean;
  force: boolean;
  projectFilter: string | null;
}

export async function appendRunLog(path: string, entry: RunLogEntry): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, JSON.stringify(entry) + "\n", "utf-8");
}

export function buildRunLogEntry(args: {
  startedAt: Date;
  finishedAt: Date;
  result: PollResult;
  client: ClientMetrics;
  dryRun: boolean;
  force: boolean;
  projectFilter: string | undefined;
}): RunLogEntry {
  return {
    startedAt: args.startedAt.toISOString(),
    finishedAt: args.finishedAt.toISOString(),
    durationMs: args.finishedAt.getTime() - args.startedAt.getTime(),
    fetched: args.result.fetched,
    skipped: args.result.skipped,
    dispatched: args.result.dispatched,
    errorCount: args.result.errors.length,
    projects: args.result.projects.map((p) => ({
      projectKey: p.projectKey,
      fetched: p.fetched,
      skipped: p.skipped,
      pagesFetched: p.pagesFetched,
      pruned: p.pruned,
      errorCount: p.errors.length,
    })),
    client: args.client,
    dryRun: args.dryRun,
    force: args.force,
    projectFilter: args.projectFilter ?? null,
  };
}
