import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { PollState } from "./types.js";

function emptyState(): PollState {
  return {
    version: 1,
    lastRunAt: null,
    projects: {},
  };
}

export async function loadState(path: string): Promise<PollState> {
  try {
    const raw = await readFile(path, "utf-8");
    const parsed = JSON.parse(raw) as PollState;
    if (parsed.version !== 1) {
      console.warn(`Unknown state version ${parsed.version}, starting fresh`);
      return emptyState();
    }
    return parsed;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return emptyState();
    }
    throw err;
  }
}

export async function saveState(path: string, state: PollState): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(state, null, 2) + "\n", "utf-8");
}

export function shouldFetchIssue(
  state: PollState,
  projectKey: string,
  issueId: string,
  lastSeen: string
): boolean {
  const projectState = state.projects[projectKey];
  if (!projectState) return true;

  const issueState = projectState.issues[issueId];
  if (!issueState) return true;

  // Re-fetch if lastSeen has changed (new events since last fetch)
  return issueState.lastSeen !== lastSeen;
}

export interface IssueSnapshot {
  title: string;
  level: string;
  count: string;
}

export function updateIssueState(
  state: PollState,
  projectKey: string,
  issueId: string,
  lastSeen: string,
  filePath: string,
  snapshot?: IssueSnapshot
): void {
  if (!state.projects[projectKey]) {
    state.projects[projectKey] = {
      lastPollAt: new Date().toISOString(),
      issues: {},
    };
  }

  state.projects[projectKey].issues[issueId] = {
    lastSeen,
    lastFetchedAt: new Date().toISOString(),
    filePath,
    ...(snapshot ?? {}),
    triggerStatus: "pending",
    triggerDecisionAt: new Date().toISOString(),
    triggerReason: "Fetched and awaiting trigger evaluation",
  };
}

export function isOlderThanLastPoll(
  state: PollState,
  projectKey: string,
  lastSeen: string
): boolean {
  const projectState = state.projects[projectKey];
  if (!projectState) return false;

  return new Date(lastSeen) < new Date(projectState.lastPollAt);
}

export interface ReconcileResult {
  pruned: string[];
  errors: Array<{ issueId: string; error: string }>;
}

/**
 * Prune state entries whose issues are no longer in Sentry's `is:unresolved`
 * set for this project. These are issues that have been resolved or ignored
 * upstream; keeping their markdown files around makes `_index.md` misleading.
 *
 * Removes the state entry and deletes the corresponding markdown file.
 * Returns the list of pruned issue IDs and any file-delete errors (non-fatal).
 */
export async function reconcileProjectAgainstSentry(
  state: PollState,
  projectKey: string,
  unresolvedIssueIds: Set<string>
): Promise<ReconcileResult> {
  const projectState = state.projects[projectKey];
  const result: ReconcileResult = { pruned: [], errors: [] };
  if (!projectState) return result;

  for (const [issueId, issueState] of Object.entries(projectState.issues)) {
    if (unresolvedIssueIds.has(issueId)) continue;

    // Best-effort delete the markdown file; failure is logged but not fatal.
    try {
      await rm(issueState.filePath, { force: true });
    } catch (err) {
      result.errors.push({
        issueId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    delete projectState.issues[issueId];
    result.pruned.push(issueId);
  }

  return result;
}
