import type { ProjectConfig } from "./types.js";

export function loadConfig() {
  const authToken = process.env.SENTRY_AUTH_TOKEN;
  const orgSlug = process.env.SENTRY_ORG_SLUG;

  if (!authToken) {
    throw new Error(
      "SENTRY_AUTH_TOKEN is required. Set it in .env or via Doppler."
    );
  }
  if (!orgSlug) {
    throw new Error(
      "SENTRY_ORG_SLUG is required. Set it in .env or via Doppler."
    );
  }

  return { authToken, orgSlug };
}

export function loadTriggerConfig() {
  return {
    hurlicaneApiUrl: process.env.HURLICANE_API_URL || "http://localhost:3456",
    triggerEnabled: process.env.HURLICANE_TRIGGER_ENABLED !== "false",
  };
}

/**
 * Project registry — add your Sentry projects here.
 *
 * Each entry maps a project key to its Sentry slug, project ID,
 * local repo path, language, and source roots for stack trace
 * path normalization.
 *
 * Example:
 *   "my-api": {
 *     slug: "my-api",
 *     projectId: "1234567890",
 *     repoName: "my-api",
 *     repoPath: "/path/to/my-api",
 *     language: "typescript",
 *     sourceRoots: ["src/"],
 *   },
 */
export const PROJECTS: Record<string, ProjectConfig> = {
  // Add your projects here. Run `npm run discover` to find your
  // Sentry project slugs and IDs.
};

export const SENTRY_API_BASE = "https://sentry.io/api/0";
export const KNOWLEDGE_BASE_DIR = "knowledge-base";
export const STATE_FILE = "state/poll-state.json";
