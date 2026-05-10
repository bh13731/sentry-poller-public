import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("loadConfig", () => {
  it("returns authToken and orgSlug when both env vars are set", async () => {
    process.env.SENTRY_AUTH_TOKEN = "tok";
    process.env.SENTRY_ORG_SLUG = "org";

    const { loadConfig } = await import("../src/config.js");
    expect(loadConfig()).toEqual({ authToken: "tok", orgSlug: "org" });
  });

  it("throws when SENTRY_AUTH_TOKEN is missing", async () => {
    delete process.env.SENTRY_AUTH_TOKEN;
    process.env.SENTRY_ORG_SLUG = "org";

    const { loadConfig } = await import("../src/config.js");
    expect(() => loadConfig()).toThrow(/SENTRY_AUTH_TOKEN is required/);
  });

  it("throws when SENTRY_ORG_SLUG is missing", async () => {
    process.env.SENTRY_AUTH_TOKEN = "tok";
    delete process.env.SENTRY_ORG_SLUG;

    const { loadConfig } = await import("../src/config.js");
    expect(() => loadConfig()).toThrow(/SENTRY_ORG_SLUG is required/);
  });
});

describe("loadTriggerConfig", () => {
  it("uses defaults when env vars are unset", async () => {
    delete process.env.HURLICANE_API_URL;
    delete process.env.HURLICANE_TRIGGER_ENABLED;

    const { loadTriggerConfig } = await import("../src/config.js");
    expect(loadTriggerConfig()).toEqual({
      hurlicaneApiUrl: "http://localhost:3456",
      triggerEnabled: true,
    });
  });

  it("respects HURLICANE_API_URL override", async () => {
    process.env.HURLICANE_API_URL = "http://elsewhere:9000";

    const { loadTriggerConfig } = await import("../src/config.js");
    expect(loadTriggerConfig().hurlicaneApiUrl).toBe("http://elsewhere:9000");
  });

  it("disables trigger only when HURLICANE_TRIGGER_ENABLED is exactly 'false'", async () => {
    const { loadTriggerConfig } = await import("../src/config.js");

    process.env.HURLICANE_TRIGGER_ENABLED = "false";
    expect(loadTriggerConfig().triggerEnabled).toBe(false);

    process.env.HURLICANE_TRIGGER_ENABLED = "true";
    expect(loadTriggerConfig().triggerEnabled).toBe(true);

    process.env.HURLICANE_TRIGGER_ENABLED = "0";
    // Anything other than the literal string "false" leaves trigger enabled.
    expect(loadTriggerConfig().triggerEnabled).toBe(true);
  });
});
