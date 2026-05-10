import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, loadEnvFile, UnknownFlagError, MissingValueError } from "../src/cli.js";

describe("parseArgs", () => {
  it("returns defaults with no flags", () => {
    const flags = parseArgs(["node", "script"]);
    expect(flags).toEqual({
      dryRun: false,
      force: false,
      discoverMode: false,
      noTrigger: false,
      project: undefined,
    });
  });

  it("parses boolean flags", () => {
    const flags = parseArgs([
      "node",
      "script",
      "--dry-run",
      "--force",
      "--discover",
      "--no-trigger",
    ]);
    expect(flags.dryRun).toBe(true);
    expect(flags.force).toBe(true);
    expect(flags.discoverMode).toBe(true);
    expect(flags.noTrigger).toBe(true);
  });

  it("parses --project value", () => {
    const flags = parseArgs(["node", "script", "--project", "hurlicane"]);
    expect(flags.project).toBe("hurlicane");
  });

  it("throws UnknownFlagError on bad flag", () => {
    expect(() => parseArgs(["node", "script", "--frobnicate"])).toThrow(UnknownFlagError);
  });

  it("throws MissingValueError on --project without value", () => {
    expect(() => parseArgs(["node", "script", "--project"])).toThrow(MissingValueError);
  });
});

describe("loadEnvFile", () => {
  let tmpRoot: string;
  let envPath: string;
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), "envfile-test-"));
    envPath = join(tmpRoot, ".env");
  });

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true });
    process.env = { ...ORIGINAL_ENV };
  });

  it("is a no-op when the file does not exist", () => {
    delete process.env.SENTRY_TEST_VAR;
    loadEnvFile(envPath);
    expect(process.env.SENTRY_TEST_VAR).toBeUndefined();
  });

  it("loads simple KEY=VALUE pairs", async () => {
    delete process.env.SENTRY_TEST_VAR;
    delete process.env.OTHER_VAR;
    await writeFile(envPath, "SENTRY_TEST_VAR=hello\nOTHER_VAR=world\n");
    loadEnvFile(envPath);
    expect(process.env.SENTRY_TEST_VAR).toBe("hello");
    expect(process.env.OTHER_VAR).toBe("world");
  });

  it("ignores comments and blank lines", async () => {
    delete process.env.SENTRY_TEST_VAR;
    await writeFile(envPath, "# comment\n\nSENTRY_TEST_VAR=ok\n");
    loadEnvFile(envPath);
    expect(process.env.SENTRY_TEST_VAR).toBe("ok");
  });

  it("does not overwrite already-set environment variables", async () => {
    process.env.SENTRY_TEST_VAR = "from-env";
    await writeFile(envPath, "SENTRY_TEST_VAR=from-file\n");
    loadEnvFile(envPath);
    expect(process.env.SENTRY_TEST_VAR).toBe("from-env");
  });

  it("preserves '=' inside the value", async () => {
    delete process.env.SENTRY_TEST_VAR;
    await writeFile(envPath, "SENTRY_TEST_VAR=a=b=c\n");
    loadEnvFile(envPath);
    expect(process.env.SENTRY_TEST_VAR).toBe("a=b=c");
  });

  it("ignores lines with no '='", async () => {
    delete process.env.SENTRY_TEST_VAR;
    await writeFile(envPath, "garbage\nSENTRY_TEST_VAR=ok\n");
    loadEnvFile(envPath);
    expect(process.env.SENTRY_TEST_VAR).toBe("ok");
  });
});
