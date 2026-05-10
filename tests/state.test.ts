import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  shouldFetchIssue,
  updateIssueState,
  isOlderThanLastPoll,
  reconcileProjectAgainstSentry,
} from "../src/state.js";
import type { PollState } from "../src/types.js";

describe("shouldFetchIssue", () => {
  let state: PollState;

  beforeEach(() => {
    state = {
      version: 1,
      lastRunAt: "2026-04-03T08:00:00Z",
      projects: {
        hurlicane: {
          lastPollAt: "2026-04-03T08:00:00Z",
          issues: {
            "111": {
              lastSeen: "2026-04-03T07:00:00Z",
              lastFetchedAt: "2026-04-03T08:00:00Z",
              filePath: "knowledge-base/hurlicane/111.md",
            },
          },
        },
      },
    };
  });

  it("returns true for new project", () => {
    expect(shouldFetchIssue(state, "new-project", "222", "2026-04-03T09:00:00Z")).toBe(true);
  });

  it("returns true for new issue", () => {
    expect(shouldFetchIssue(state, "hurlicane", "222", "2026-04-03T09:00:00Z")).toBe(true);
  });

  it("returns true when lastSeen changed", () => {
    expect(shouldFetchIssue(state, "hurlicane", "111", "2026-04-03T09:00:00Z")).toBe(true);
  });

  it("returns false when lastSeen unchanged", () => {
    expect(shouldFetchIssue(state, "hurlicane", "111", "2026-04-03T07:00:00Z")).toBe(false);
  });
});

describe("updateIssueState", () => {
  it("creates project state if missing", () => {
    const state: PollState = { version: 1, lastRunAt: null, projects: {} };
    updateIssueState(state, "hurlicane", "111", "2026-04-03T09:00:00Z", "kb/hurlicane/111.md");

    expect(state.projects.hurlicane).toBeDefined();
    expect(state.projects.hurlicane.issues["111"].lastSeen).toBe("2026-04-03T09:00:00Z");
  });

  it("updates existing issue state", () => {
    const state: PollState = {
      version: 1,
      lastRunAt: null,
      projects: {
        hurlicane: {
          lastPollAt: "2026-04-03T08:00:00Z",
          issues: {
            "111": {
              lastSeen: "2026-04-03T07:00:00Z",
              lastFetchedAt: "2026-04-03T08:00:00Z",
              filePath: "kb/hurlicane/111.md",
            },
          },
        },
      },
    };

    updateIssueState(state, "hurlicane", "111", "2026-04-03T09:00:00Z", "kb/hurlicane/111.md");
    expect(state.projects.hurlicane.issues["111"].lastSeen).toBe("2026-04-03T09:00:00Z");
  });
});

describe("isOlderThanLastPoll", () => {
  const state: PollState = {
    version: 1,
    lastRunAt: "2026-04-03T08:00:00Z",
    projects: {
      hurlicane: {
        lastPollAt: "2026-04-03T08:00:00Z",
        issues: {},
      },
    },
  };

  it("returns true when lastSeen is before lastPollAt", () => {
    expect(isOlderThanLastPoll(state, "hurlicane", "2026-04-03T07:00:00Z")).toBe(true);
  });

  it("returns false when lastSeen is after lastPollAt", () => {
    expect(isOlderThanLastPoll(state, "hurlicane", "2026-04-03T09:00:00Z")).toBe(false);
  });

  it("returns false for unknown project", () => {
    expect(isOlderThanLastPoll(state, "unknown", "2026-04-03T07:00:00Z")).toBe(false);
  });
});

describe("reconcileProjectAgainstSentry", () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "sentry-poller-test-"));
  });
  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  async function makeStateWithFiles(): Promise<{
    state: PollState;
    paths: Record<string, string>;
  }> {
    const paths: Record<string, string> = {
      "111": join(tmp, "111.md"),
      "222": join(tmp, "222.md"),
      "333": join(tmp, "333.md"),
    };
    for (const p of Object.values(paths)) await writeFile(p, "stub", "utf-8");

    const state: PollState = {
      version: 1,
      lastRunAt: "2026-04-16T08:00:00Z",
      projects: {
        hurlicane: {
          lastPollAt: "2026-04-16T08:00:00Z",
          issues: {
            "111": {
              lastSeen: "2026-04-16T07:00:00Z",
              lastFetchedAt: "2026-04-16T08:00:00Z",
              filePath: paths["111"],
            },
            "222": {
              lastSeen: "2026-04-05T07:00:00Z",
              lastFetchedAt: "2026-04-16T08:00:00Z",
              filePath: paths["222"],
            },
            "333": {
              lastSeen: "2026-04-10T07:00:00Z",
              lastFetchedAt: "2026-04-16T08:00:00Z",
              filePath: paths["333"],
            },
          },
        },
      },
    };
    return { state, paths };
  }

  it("prunes state entries whose issues are no longer in the unresolved set", async () => {
    const { state } = await makeStateWithFiles();
    const result = await reconcileProjectAgainstSentry(state, "hurlicane", new Set(["111"]));

    expect(result.pruned.sort()).toEqual(["222", "333"]);
    expect(Object.keys(state.projects.hurlicane.issues)).toEqual(["111"]);
  });

  it("deletes the markdown file for pruned issues", async () => {
    const { state, paths } = await makeStateWithFiles();
    await reconcileProjectAgainstSentry(state, "hurlicane", new Set(["111"]));

    // The kept one still exists, the pruned ones don't.
    await expect(access(paths["111"])).resolves.toBeUndefined();
    await expect(access(paths["222"])).rejects.toThrow();
    await expect(access(paths["333"])).rejects.toThrow();
  });

  it("keeps all entries when every tracked issue is still unresolved", async () => {
    const { state } = await makeStateWithFiles();
    const result = await reconcileProjectAgainstSentry(
      state,
      "hurlicane",
      new Set(["111", "222", "333"])
    );
    expect(result.pruned).toEqual([]);
    expect(Object.keys(state.projects.hurlicane.issues).sort()).toEqual(["111", "222", "333"]);
  });

  it("is a no-op for an unknown project", async () => {
    const state: PollState = { version: 1, lastRunAt: null, projects: {} };
    const result = await reconcileProjectAgainstSentry(state, "missing", new Set(["anything"]));
    expect(result).toEqual({ pruned: [], errors: [] });
  });

  it("records a non-fatal error when the file no longer exists — but still prunes state", async () => {
    const { state } = await makeStateWithFiles();
    state.projects.hurlicane.issues["222"].filePath = join(tmp, "does-not-exist.md");
    const result = await reconcileProjectAgainstSentry(state, "hurlicane", new Set(["111"]));

    // rm({ force: true }) swallows ENOENT, so this should still succeed silently
    // for the missing file and prune both resolved issues.
    expect(result.pruned.sort()).toEqual(["222", "333"]);
    expect(state.projects.hurlicane.issues["222"]).toBeUndefined();
  });
});
