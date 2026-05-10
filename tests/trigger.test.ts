import { describe, it, expect, vi, afterEach } from "vitest";
import { triggerFixes } from "../src/trigger.js";
import { PROJECTS } from "../src/config.js";
import type { PollState, SentryIssue } from "../src/types.js";

vi.mock("node:fs/promises", () => ({
  readFile: vi.fn(async () => "# Mock issue markdown\n\nStack trace here..."),
}));

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const makeIssue = (overrides: Partial<SentryIssue> = {}): SentryIssue => ({
  id: "111",
  shortId: "TEST-1",
  title: "TypeError: something broke",
  culprit: "src/index.ts",
  level: "error",
  status: "unresolved",
  statusDetails: {},
  firstSeen: "2026-04-01T00:00:00Z",
  lastSeen: "2026-04-03T00:00:00Z",
  count: "10",
  userCount: 1,
  project: { id: "1", name: "test", slug: "test" },
  metadata: {},
  permalink: "https://sentry.io/issues/111/",
  ...overrides,
});

const baseState: PollState = {
  version: 1,
  lastRunAt: "2026-04-03T00:00:00Z",
  projects: {
    hurlicane: {
      lastPollAt: "2026-04-03T00:00:00Z",
      issues: {
        "111": {
          lastSeen: "2026-04-03T00:00:00Z",
          lastFetchedAt: "2026-04-03T00:00:00Z",
          filePath: "knowledge-base/hurlicane/111.md",
        },
      },
    },
  },
};

const enabledConfig = {
  hurlicaneApiUrl: "http://localhost:3456",
  triggerEnabled: true,
};

function mockHurlicane(workflowId = "wf-123") {
  globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "POST") {
      return new Response(JSON.stringify({ workflow: { id: workflowId } }), { status: 201 });
    }
    // GET for reachability check
    return new Response(JSON.stringify([]), { status: 200 });
  }) as typeof fetch;
}

describe("triggerFixes", () => {
  it("dispatches error-level issues to Hurlicane", async () => {
    mockHurlicane("wf-abc");

    const state: PollState = JSON.parse(JSON.stringify(baseState));

    const result = await triggerFixes(
      [
        {
          issue: makeIssue(),
          projectKey: "hurlicane",
          filePath: "knowledge-base/hurlicane/111.md",
        },
      ],
      state,
      enabledConfig
    );

    expect(result.dispatched).toBe(1);
    expect(result.errors).toHaveLength(0);
    expect(state.projects.hurlicane.issues["111"].triggerStatus).toBe("dispatched");
    expect(state.projects.hurlicane.issues["111"].triggerReason).toContain("wf-abc");
  });

  it("skips warning-level issues", async () => {
    mockHurlicane();

    const state: PollState = JSON.parse(JSON.stringify(baseState));

    const result = await triggerFixes(
      [
        {
          issue: makeIssue({ level: "warning" }),
          projectKey: "hurlicane",
          filePath: "knowledge-base/hurlicane/111.md",
        },
      ],
      state,
      enabledConfig
    );

    expect(result.dispatched).toBe(0);
    expect(state.projects.hurlicane.issues["111"].triggerStatus).toBe("skipped");
    expect(state.projects.hurlicane.issues["111"].triggerReason).toContain("not eligible");
  });

  it("skips already-dispatched issues", async () => {
    mockHurlicane();

    const state: PollState = JSON.parse(JSON.stringify(baseState));
    state.projects.hurlicane.issues["111"].dispatched = true;

    const result = await triggerFixes(
      [
        {
          issue: makeIssue(),
          projectKey: "hurlicane",
          filePath: "knowledge-base/hurlicane/111.md",
        },
      ],
      state,
      enabledConfig
    );

    expect(result.dispatched).toBe(0);
    expect(result.skipped).toBe(1);
    expect(state.projects.hurlicane.issues["111"].triggerStatus).toBe("skipped");
    expect(state.projects.hurlicane.issues["111"].triggerReason).toContain("already dispatched");
  });

  it("skips when trigger is disabled", async () => {
    const state: PollState = JSON.parse(JSON.stringify(baseState));

    const result = await triggerFixes(
      [
        {
          issue: makeIssue(),
          projectKey: "hurlicane",
          filePath: "knowledge-base/hurlicane/111.md",
        },
      ],
      state,
      { ...enabledConfig, triggerEnabled: false }
    );

    expect(result.dispatched).toBe(0);
    expect(state.projects.hurlicane.issues["111"].triggerStatus).toBe("skipped");
    expect(state.projects.hurlicane.issues["111"].triggerReason).toContain("disabled");
  });

  it("handles Hurlicane being unreachable gracefully", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;

    const state: PollState = JSON.parse(JSON.stringify(baseState));

    const result = await triggerFixes(
      [
        {
          issue: makeIssue(),
          projectKey: "hurlicane",
          filePath: "knowledge-base/hurlicane/111.md",
        },
      ],
      state,
      enabledConfig
    );

    expect(result.dispatched).toBe(0);
    expect(result.errors).toHaveLength(0);
    expect(state.projects.hurlicane.issues["111"].triggerStatus).toBe("skipped");
    expect(state.projects.hurlicane.issues["111"].triggerReason).toContain("unreachable");
  });

  it("updates state with dispatch info on success", async () => {
    mockHurlicane("wf-xyz");

    const state: PollState = JSON.parse(JSON.stringify(baseState));

    await triggerFixes(
      [
        {
          issue: makeIssue(),
          projectKey: "hurlicane",
          filePath: "knowledge-base/hurlicane/111.md",
        },
      ],
      state,
      enabledConfig
    );

    const issueState = state.projects.hurlicane.issues["111"];
    expect(issueState.dispatched).toBe(true);
    expect(issueState.workflowId).toBe("wf-xyz");
    expect(issueState.dispatchedAt).toBeDefined();
    expect(issueState.triggerStatus).toBe("dispatched");
  });

  it("sends repo-scoped guardrails in the Hurlicane workflow payload", async () => {
    let payload: Record<string, unknown> | null = null;

    globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") {
        payload = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ workflow: { id: "wf-guardrails" } }), { status: 201 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as typeof fetch;

    const state: PollState = JSON.parse(JSON.stringify(baseState));

    await triggerFixes(
      [
        {
          issue: makeIssue(),
          projectKey: "hurlicane",
          filePath: "knowledge-base/hurlicane/111.md",
        },
      ],
      state,
      enabledConfig
    );

    const repoPath = PROJECTS.hurlicane.repoPath;
    expect(payload).not.toBeNull();
    expect(payload?.workDir).toBe(repoPath);
    expect(payload?.title).toBe("Sentry fix [hurlicane]: TypeError: something broke");
    expect(String(payload?.task)).toContain("Target project key: hurlicane");
    expect(String(payload?.task)).toContain(`Target repository path: ${repoPath}`);
    expect(String(payload?.task)).toContain(
      "Do not inspect, edit, or commit changes in sibling repositories."
    );
    expect(String(payload?.task)).toContain(
      `If you cannot find the relevant files inside ${repoPath}`
    );
  });

  it("persists dispatch failures on the issue state", async () => {
    globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") {
        return new Response("boom", { status: 500 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as typeof fetch;

    const state: PollState = JSON.parse(JSON.stringify(baseState));

    const result = await triggerFixes(
      [
        {
          issue: makeIssue(),
          projectKey: "hurlicane",
          filePath: "knowledge-base/hurlicane/111.md",
        },
      ],
      state,
      enabledConfig
    );

    expect(result.dispatched).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(state.projects.hurlicane.issues["111"].triggerStatus).toBe("failed");
    expect(state.projects.hurlicane.issues["111"].triggerReason).toContain("Dispatch failed");
  });
});
