import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createLogger, type LogLevel } from "../src/logger.js";

const FIXED_NOW = "2026-05-09T12:00:00.000Z";

interface Captured {
  line: string;
  level: LogLevel;
}

function capture() {
  const out: Captured[] = [];
  return {
    out,
    write: (line: string, level: LogLevel) => out.push({ line, level }),
    now: () => FIXED_NOW,
  };
}

describe("logger (text format)", () => {
  it("formats a bare info line", () => {
    const cap = capture();
    const log = createLogger({ format: "text", write: cap.write, now: cap.now });
    log.info("hello");
    expect(cap.out).toEqual([{ line: "[info] hello", level: "info" }]);
  });

  it("appends meta as key=value pairs", () => {
    const cap = capture();
    const log = createLogger({ format: "text", write: cap.write, now: cap.now });
    log.warn("rate limited", { project: "p1", attempt: 2 });
    expect(cap.out[0].line).toBe("[warn] rate limited project=p1 attempt=2");
  });

  it("quotes meta string values containing whitespace", () => {
    const cap = capture();
    const log = createLogger({ format: "text", write: cap.write, now: cap.now });
    log.info("issue", { title: "TypeError: boom" });
    expect(cap.out[0].line).toBe('[info] issue title="TypeError: boom"');
  });

  it("merges child meta with call-site meta (call-site wins)", () => {
    const cap = capture();
    const log = createLogger({ format: "text", write: cap.write, now: cap.now });
    const child = log.child({ project: "p1", attempt: 0 });
    child.warn("retry", { attempt: 2 });
    expect(cap.out[0].line).toBe("[warn] retry project=p1 attempt=2");
  });

  it("routes warn and error to the error stream", () => {
    const cap = capture();
    const log = createLogger({ format: "text", write: cap.write, now: cap.now });
    log.info("i");
    log.warn("w");
    log.error("e");
    expect(cap.out.map((c) => c.level)).toEqual(["info", "warn", "error"]);
  });
});

describe("logger (json format)", () => {
  it("emits NDJSON with ts, level, msg, and meta", () => {
    const cap = capture();
    const log = createLogger({ format: "json", write: cap.write, now: cap.now });
    log.info("hello", { project: "p1" });
    const parsed = JSON.parse(cap.out[0].line);
    expect(parsed).toEqual({
      ts: FIXED_NOW,
      level: "info",
      msg: "hello",
      project: "p1",
    });
  });

  it("includes child meta", () => {
    const cap = capture();
    const log = createLogger({ format: "json", write: cap.write, now: cap.now });
    const child = log.child({ project: "p1" });
    child.error("boom", { code: 500 });
    const parsed = JSON.parse(cap.out[0].line);
    expect(parsed.project).toBe("p1");
    expect(parsed.code).toBe(500);
    expect(parsed.level).toBe("error");
  });

  it("never includes meta for an empty meta + empty child", () => {
    const cap = capture();
    const log = createLogger({ format: "json", write: cap.write, now: cap.now });
    log.info("hello");
    const parsed = JSON.parse(cap.out[0].line);
    expect(parsed).toEqual({ ts: FIXED_NOW, level: "info", msg: "hello" });
  });
});

describe("logger level filter", () => {
  it("drops info when level is warn", () => {
    const cap = capture();
    const log = createLogger({ format: "text", level: "warn", write: cap.write, now: cap.now });
    log.info("i");
    log.warn("w");
    expect(cap.out.map((c) => c.line)).toEqual(["[warn] w"]);
  });

  it("drops info and warn when level is error", () => {
    const cap = capture();
    const log = createLogger({ format: "text", level: "error", write: cap.write, now: cap.now });
    log.info("i");
    log.warn("w");
    log.error("e");
    expect(cap.out.map((c) => c.line)).toEqual(["[error] e"]);
  });
});

describe("logger env defaults", () => {
  const ORIG = { ...process.env };

  beforeEach(() => {
    delete process.env.SENTRY_POLLER_LOG_FORMAT;
    delete process.env.SENTRY_POLLER_LOG_LEVEL;
  });

  afterEach(() => {
    process.env = { ...ORIG };
  });

  it("respects SENTRY_POLLER_LOG_FORMAT=json", () => {
    process.env.SENTRY_POLLER_LOG_FORMAT = "json";
    const cap = capture();
    const log = createLogger({ write: cap.write, now: cap.now });
    log.info("hello");
    expect(() => JSON.parse(cap.out[0].line)).not.toThrow();
  });

  it("respects SENTRY_POLLER_LOG_LEVEL=warn", () => {
    process.env.SENTRY_POLLER_LOG_LEVEL = "warn";
    const cap = capture();
    const log = createLogger({ write: cap.write, now: cap.now });
    log.info("dropped");
    log.warn("kept");
    expect(cap.out.map((c) => c.line)).toEqual(["[warn] kept"]);
  });

  it("falls back to text format when LOG_FORMAT is unrecognized", () => {
    process.env.SENTRY_POLLER_LOG_FORMAT = "yaml";
    const cap = capture();
    const log = createLogger({ write: cap.write, now: cap.now });
    log.info("hello");
    expect(cap.out[0].line).toBe("[info] hello");
  });

  it("re-reads env on each call so loadEnvFile() after import takes effect", () => {
    // Construct the logger BEFORE setting the env var — mirrors the real flow
    // where `export const log` evaluates at module-load and `loadEnvFile()`
    // runs later inside main().
    const cap = capture();
    const log = createLogger({ write: cap.write, now: cap.now });
    log.info("first");
    expect(cap.out[0].line).toBe("[info] first");

    // Now set what loadEnvFile would have set:
    process.env.SENTRY_POLLER_LOG_FORMAT = "json";
    process.env.SENTRY_POLLER_LOG_LEVEL = "warn";

    log.info("dropped-by-level");
    log.warn("kept-as-json");

    expect(cap.out).toHaveLength(2);
    const parsed = JSON.parse(cap.out[1].line);
    expect(parsed.level).toBe("warn");
    expect(parsed.msg).toBe("kept-as-json");
  });
});
