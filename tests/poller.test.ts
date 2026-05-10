import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SentryIssue, SentryEvent, SentryProject, ProjectConfig } from "../src/types.js";

// We must redirect KNOWLEDGE_BASE_DIR and STATE_FILE per test. The mock factory
// runs once at import time, but the getters dereference `ctx.*` on every read,
// so each beforeEach can swap in a fresh tmp dir.

const hoisted = vi.hoisted(() => {
  const fakeProject: ProjectConfig = {
    slug: "proj-a",
    projectId: "111",
    repoName: "proj-a",
    repoPath: "/tmp/proj-a",
    language: "typescript",
    sourceRoots: [{ from: "src/", to: "src/" }],
  };
  return {
    fakeProject,
    ctx: { tmpRoot: "", stateFile: "", kbDir: "" },
  };
});

const ctx = hoisted.ctx;

vi.mock("../src/config.js", () => {
  return {
    PROJECTS: { "proj-a": hoisted.fakeProject },
    get KNOWLEDGE_BASE_DIR() {
      return hoisted.ctx.kbDir;
    },
    get STATE_FILE() {
      return hoisted.ctx.stateFile;
    },
    get RUN_LOG_FILE() {
      return join(hoisted.ctx.tmpRoot, "runs.jsonl");
    },
    SENTRY_API_BASE: "https://sentry.io/api/0",
  };
});

import { poll, discover } from "../src/poller.js";

function makeIssue(overrides: Partial<SentryIssue> = {}): SentryIssue {
  return {
    id: "111",
    shortId: "PROJ-A-1",
    title: "TypeError: boom",
    culprit: "src/x.ts",
    level: "error",
    status: "unresolved",
    statusDetails: {},
    firstSeen: "2026-04-01T00:00:00Z",
    lastSeen: "2026-05-01T00:00:00Z",
    count: "5",
    userCount: 1,
    project: { id: "111", name: "proj-a", slug: "proj-a" },
    metadata: { type: "TypeError", value: "boom" },
    permalink: "https://sentry.io/x/111/",
    ...overrides,
  };
}

function makeEvent(): SentryEvent {
  return {
    id: "evt-1",
    eventID: "evt-1",
    dateCreated: "2026-05-01T00:00:00Z",
    title: "TypeError: boom",
    platform: "javascript",
    tags: [],
    contexts: {},
    entries: [],
  } as unknown as SentryEvent;
}

interface FakeClientOptions {
  issuesByProject?: Record<string, SentryIssue[][]>;
  eventsById?: Record<string, SentryEvent>;
  unresolvedIdsByProject?: Record<string, Set<string>>;
  projects?: SentryProject[];
  failGetEvent?: boolean;
  failReconcile?: boolean;
}

function makeFakeClient(opts: FakeClientOptions = {}) {
  return {
    listIssues: async function* (projectId: string) {
      const pages = opts.issuesByProject?.[projectId] ?? [];
      for (const page of pages) {
        if (page.length === 0) return;
        yield page;
      }
    },
    getLatestEvent: async (issueId: string) => {
      if (opts.failGetEvent) throw new Error(`event-fetch-failed-${issueId}`);
      return opts.eventsById?.[issueId] ?? makeEvent();
    },
    listAllUnresolvedIssueIds: async (projectId: string) => {
      if (opts.failReconcile) throw new Error("reconcile-failed");
      return opts.unresolvedIdsByProject?.[projectId] ?? new Set<string>();
    },
    listProjects: async () => opts.projects ?? [],
    getMetrics: () => ({ totalRequests: 0, rateLimitHits: 0, retriedRequests: 0 }),
  };
}

beforeEach(async () => {
  ctx.tmpRoot = await mkdtemp(join(tmpdir(), "poller-test-"));
  ctx.stateFile = join(ctx.tmpRoot, "poll-state.json");
  ctx.kbDir = join(ctx.tmpRoot, "knowledge-base");
});

afterEach(async () => {
  await rm(ctx.tmpRoot, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("poll()", () => {
  it("fetches issues, writes markdown, and persists state", async () => {
    const issue = makeIssue({ id: "111" });
    const client = makeFakeClient({
      issuesByProject: { "111": [[issue]] },
      unresolvedIdsByProject: { "111": new Set(["111"]) },
    });

    const result = await poll(client as any);

    expect(result.fetched).toBe(1);
    expect(result.errors).toEqual([]);
    expect(result.projects).toHaveLength(1);
    expect(result.projects[0].pagesFetched).toBe(1);

    const md = await readFile(join(ctx.kbDir, "proj-a", "111.md"), "utf-8");
    expect(md).toContain("TypeError: boom");

    const state = JSON.parse(await readFile(ctx.stateFile, "utf-8"));
    expect(state.projects["proj-a"].issues["111"].title).toBe("TypeError: boom");
    expect(state.lastRunAt).toBeDefined();

    const indexMd = await readFile(join(ctx.kbDir, "_index.md"), "utf-8");
    expect(indexMd).toContain("proj-a");
  });

  it("does not write state or markdown in dry-run mode", async () => {
    const client = makeFakeClient({
      issuesByProject: { "111": [[makeIssue()]] },
    });

    const result = await poll(client as any, { dryRun: true });

    expect(result.fetched).toBe(1);
    await expect(readFile(ctx.stateFile, "utf-8")).rejects.toThrow();
    await expect(readFile(join(ctx.kbDir, "proj-a", "111.md"), "utf-8")).rejects.toThrow();
  });

  it("skips already-fetched issues unless --force", async () => {
    await mkdir(ctx.tmpRoot, { recursive: true });
    await writeFile(
      ctx.stateFile,
      JSON.stringify({
        version: 1,
        lastRunAt: "2026-05-01T00:00:00Z",
        projects: {
          "proj-a": {
            lastPollAt: "2026-05-01T00:00:00Z",
            issues: {
              "111": {
                lastSeen: "2026-05-01T00:00:00Z",
                lastFetchedAt: "2026-05-01T00:00:00Z",
                filePath: join(ctx.kbDir, "proj-a", "111.md"),
              },
            },
          },
        },
      })
    );

    const issue = makeIssue();
    const client = makeFakeClient({
      issuesByProject: { "111": [[issue]] },
      unresolvedIdsByProject: { "111": new Set(["111"]) },
    });

    const noForce = await poll(client as any);
    expect(noForce.fetched).toBe(0);
    expect(noForce.skipped).toBeGreaterThanOrEqual(1);

    const forced = await poll(client as any, { force: true });
    expect(forced.fetched).toBe(1);
  });

  it("contains per-project errors in stats and continues", async () => {
    const client = makeFakeClient({
      issuesByProject: { "111": [[makeIssue()]] },
      unresolvedIdsByProject: { "111": new Set(["111"]) },
      failGetEvent: true,
    });

    const result = await poll(client as any);

    expect(result.fetched).toBe(0);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.errors[0]).toContain("event-fetch-failed");
    expect(JSON.parse(await readFile(ctx.stateFile, "utf-8")).lastRunAt).toBeDefined();
  });

  it("reports an Unknown project error for an invalid projectFilter", async () => {
    const client = makeFakeClient();

    const result = await poll(client as any, { projectFilter: "no-such" });

    expect(result.errors.some((e) => e.includes("Unknown project: no-such"))).toBe(true);
    expect(result.fetched).toBe(0);
  });

  it("captures reconcile errors in stats without aborting the run", async () => {
    const client = makeFakeClient({
      issuesByProject: { "111": [[makeIssue()]] },
      failReconcile: true,
    });

    const result = await poll(client as any);

    expect(result.fetched).toBe(1);
    expect(result.errors.some((e) => e.includes("reconcile"))).toBe(true);
  });

  it("prunes locally-tracked issues no longer unresolved upstream", async () => {
    await writeFile(
      ctx.stateFile,
      JSON.stringify({
        version: 1,
        lastRunAt: null,
        projects: {
          "proj-a": {
            lastPollAt: "2026-04-01T00:00:00Z",
            issues: {
              "111": {
                lastSeen: "2026-04-01T00:00:00Z",
                lastFetchedAt: "2026-04-01T00:00:00Z",
                filePath: join(ctx.kbDir, "proj-a", "111.md"),
              },
              "222": {
                lastSeen: "2026-04-01T00:00:00Z",
                lastFetchedAt: "2026-04-01T00:00:00Z",
                filePath: join(ctx.kbDir, "proj-a", "222.md"),
              },
            },
          },
        },
      })
    );

    const client = makeFakeClient({
      issuesByProject: { "111": [[]] },
      unresolvedIdsByProject: { "111": new Set(["111"]) },
    });

    const result = await poll(client as any);
    expect(result.projects[0].pruned).toBe(1);

    const state = JSON.parse(await readFile(ctx.stateFile, "utf-8"));
    expect(state.projects["proj-a"].issues["111"]).toBeDefined();
    expect(state.projects["proj-a"].issues["222"]).toBeUndefined();
  });

  it("does not call triggerFixes when noTrigger is true", async () => {
    const client = makeFakeClient({
      issuesByProject: { "111": [[makeIssue()]] },
      unresolvedIdsByProject: { "111": new Set(["111"]) },
    });

    const result = await poll(client as any, {
      noTrigger: true,
      triggerConfig: { hurlicaneApiUrl: "http://nope", triggerEnabled: true },
    });
    expect(result.dispatched).toBe(0);
  });
});

describe("discover()", () => {
  it("lists projects and surfaces missing-from-Sentry warning", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const client = makeFakeClient({
      projects: [{ id: "999", slug: "other", platform: "node" } as SentryProject],
    });

    await discover(client as any);

    const output = logSpy.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(output).toContain("other");
    expect(output).toContain("WARNING");
    expect(output).toContain("proj-a");
  });

  it("flags monitored projects when they appear in Sentry", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const client = makeFakeClient({
      projects: [{ id: "111", slug: "proj-a", platform: "node" } as SentryProject],
    });

    await discover(client as any);

    const output = logSpy.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(output).toContain("monitored");
  });
});
