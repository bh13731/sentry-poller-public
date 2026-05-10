import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendRunLog, buildRunLogEntry } from "../src/run-log.js";
import type { PollResult } from "../src/poller.js";
import type { ClientMetrics } from "../src/sentry-client.js";

const sampleResult: PollResult = {
  fetched: 3,
  skipped: 5,
  dispatched: 1,
  errors: ["proj/111: boom"],
  projects: [
    {
      projectKey: "proj-a",
      fetched: 3,
      skipped: 5,
      pagesFetched: 2,
      pruned: 1,
      errors: ["proj/111: boom"],
    },
  ],
};

const sampleMetrics: ClientMetrics = {
  totalRequests: 12,
  rateLimitHits: 0,
  retriedRequests: 1,
};

describe("buildRunLogEntry", () => {
  it("computes durationMs from start/finish dates", () => {
    const startedAt = new Date("2026-05-01T12:00:00.000Z");
    const finishedAt = new Date("2026-05-01T12:00:01.500Z");

    const entry = buildRunLogEntry({
      startedAt,
      finishedAt,
      result: sampleResult,
      client: sampleMetrics,
      dryRun: false,
      force: false,
      projectFilter: undefined,
    });

    expect(entry.durationMs).toBe(1500);
    expect(entry.startedAt).toBe("2026-05-01T12:00:00.000Z");
    expect(entry.finishedAt).toBe("2026-05-01T12:00:01.500Z");
  });

  it("flattens errors to a count and per-project errorCount", () => {
    const entry = buildRunLogEntry({
      startedAt: new Date(),
      finishedAt: new Date(),
      result: sampleResult,
      client: sampleMetrics,
      dryRun: false,
      force: false,
      projectFilter: undefined,
    });

    expect(entry.errorCount).toBe(1);
    expect(entry.projects[0].errorCount).toBe(1);
    // No raw error strings — those stay in the result, not the run log.

    expect((entry as any).errors).toBeUndefined();
  });

  it("normalizes projectFilter undefined → null", () => {
    const entry = buildRunLogEntry({
      startedAt: new Date(),
      finishedAt: new Date(),
      result: sampleResult,
      client: sampleMetrics,
      dryRun: true,
      force: true,
      projectFilter: undefined,
    });
    expect(entry.projectFilter).toBeNull();
    expect(entry.dryRun).toBe(true);
    expect(entry.force).toBe(true);
  });

  it("preserves projectFilter when given", () => {
    const entry = buildRunLogEntry({
      startedAt: new Date(),
      finishedAt: new Date(),
      result: sampleResult,
      client: sampleMetrics,
      dryRun: false,
      force: false,
      projectFilter: "proj-a",
    });
    expect(entry.projectFilter).toBe("proj-a");
  });
});

describe("appendRunLog", () => {
  let tmpRoot: string;
  let logPath: string;

  beforeEach(async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), "runlog-test-"));
    logPath = join(tmpRoot, "nested", "runs.jsonl");
  });

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true });
  });

  it("creates the parent directory if missing and writes one JSON line", async () => {
    const entry = buildRunLogEntry({
      startedAt: new Date("2026-05-01T00:00:00Z"),
      finishedAt: new Date("2026-05-01T00:00:01Z"),
      result: sampleResult,
      client: sampleMetrics,
      dryRun: false,
      force: false,
      projectFilter: undefined,
    });

    await appendRunLog(logPath, entry);

    const content = await readFile(logPath, "utf-8");
    expect(content.endsWith("\n")).toBe(true);
    const parsed = JSON.parse(content.trim());
    expect(parsed.durationMs).toBe(1000);
    expect(parsed.fetched).toBe(3);
  });

  it("appends additional lines without truncating prior content", async () => {
    const base = {
      startedAt: new Date(),
      finishedAt: new Date(),
      result: sampleResult,
      client: sampleMetrics,
      dryRun: false,
      force: false,
      projectFilter: undefined,
    };

    await appendRunLog(logPath, buildRunLogEntry(base));
    await appendRunLog(logPath, buildRunLogEntry(base));

    const content = await readFile(logPath, "utf-8");
    const lines = content.trim().split("\n");
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });
});
