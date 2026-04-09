import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { PollState, IssueState } from "./types.js";

const EMPTY_STATE: PollState = {
  version: 1,
  lastRunAt: null,
  projects: {},
};

export async function loadState(path: string): Promise<PollState> {
  try {
    const raw = await readFile(path, "utf-8");
    const parsed = JSON.parse(raw) as PollState;
    if (parsed.version !== 1) {
      console.warn(`Unknown state version ${parsed.version}, starting fresh`);
      return { ...EMPTY_STATE };
    }
    return parsed;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { ...EMPTY_STATE };
    }
    throw err;
  }
}

export async function saveState(
  path: string,
  state: PollState
): Promise<void> {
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

export function updateIssueState(
  state: PollState,
  projectKey: string,
  issueId: string,
  lastSeen: string,
  filePath: string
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
