import { describe, it, expect, beforeEach } from "vitest";
import {
  shouldFetchIssue,
  updateIssueState,
  isOlderThanLastPoll,
} from "../src/state.js";
import type { PollState } from "../src/types.js";

describe("shouldFetchIssue", () => {
  let state: PollState;

  beforeEach(() => {
    state = {
      version: 1,
      lastRunAt: "2026-04-03T08:00:00Z",
      projects: {
        myapp: {
          lastPollAt: "2026-04-03T08:00:00Z",
          issues: {
            "111": {
              lastSeen: "2026-04-03T07:00:00Z",
              lastFetchedAt: "2026-04-03T08:00:00Z",
              filePath: "knowledge-base/myapp/111.md",
            },
          },
        },
      },
    };
  });

  it("returns true for new project", () => {
    expect(shouldFetchIssue(state, "new-project", "222", "2026-04-03T09:00:00Z")).toBe(
      true
    );
  });

  it("returns true for new issue", () => {
    expect(shouldFetchIssue(state, "myapp", "222", "2026-04-03T09:00:00Z")).toBe(
      true
    );
  });

  it("returns true when lastSeen changed", () => {
    expect(
      shouldFetchIssue(state, "myapp", "111", "2026-04-03T09:00:00Z")
    ).toBe(true);
  });

  it("returns false when lastSeen unchanged", () => {
    expect(
      shouldFetchIssue(state, "myapp", "111", "2026-04-03T07:00:00Z")
    ).toBe(false);
  });
});

describe("updateIssueState", () => {
  it("creates project state if missing", () => {
    const state: PollState = { version: 1, lastRunAt: null, projects: {} };
    updateIssueState(state, "myapp", "111", "2026-04-03T09:00:00Z", "kb/myapp/111.md");

    expect(state.projects.myapp).toBeDefined();
    expect(state.projects.myapp.issues["111"].lastSeen).toBe(
      "2026-04-03T09:00:00Z"
    );
  });

  it("updates existing issue state", () => {
    const state: PollState = {
      version: 1,
      lastRunAt: null,
      projects: {
        myapp: {
          lastPollAt: "2026-04-03T08:00:00Z",
          issues: {
            "111": {
              lastSeen: "2026-04-03T07:00:00Z",
              lastFetchedAt: "2026-04-03T08:00:00Z",
              filePath: "kb/myapp/111.md",
            },
          },
        },
      },
    };

    updateIssueState(state, "myapp", "111", "2026-04-03T09:00:00Z", "kb/myapp/111.md");
    expect(state.projects.myapp.issues["111"].lastSeen).toBe(
      "2026-04-03T09:00:00Z"
    );
  });
});

describe("isOlderThanLastPoll", () => {
  const state: PollState = {
    version: 1,
    lastRunAt: "2026-04-03T08:00:00Z",
    projects: {
      myapp: {
        lastPollAt: "2026-04-03T08:00:00Z",
        issues: {},
      },
    },
  };

  it("returns true when lastSeen is before lastPollAt", () => {
    expect(isOlderThanLastPoll(state, "myapp", "2026-04-03T07:00:00Z")).toBe(
      true
    );
  });

  it("returns false when lastSeen is after lastPollAt", () => {
    expect(isOlderThanLastPoll(state, "myapp", "2026-04-03T09:00:00Z")).toBe(
      false
    );
  });

  it("returns false for unknown project", () => {
    expect(isOlderThanLastPoll(state, "unknown", "2026-04-03T07:00:00Z")).toBe(
      false
    );
  });
});
