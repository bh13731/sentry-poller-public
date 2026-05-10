import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { ProjectConfig } from "./types.js";

export function loadConfig() {
  const authToken = process.env.SENTRY_AUTH_TOKEN;
  const orgSlug = process.env.SENTRY_ORG_SLUG;

  if (!authToken) {
    throw new Error("SENTRY_AUTH_TOKEN is required. Set it in .env or via Doppler.");
  }
  if (!orgSlug) {
    throw new Error("SENTRY_ORG_SLUG is required. Set it in .env or via Doppler.");
  }

  return { authToken, orgSlug };
}

export function loadTriggerConfig() {
  return {
    hurlicaneApiUrl: process.env.HURLICANE_API_URL || "http://localhost:3456",
    triggerEnabled: process.env.HURLICANE_TRIGGER_ENABLED !== "false",
  };
}

// Expand a leading `~` in a path to the user's home dir. Leaves other paths
// (absolute or relative) untouched.
function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return resolve(homedir(), p.slice(2));
  return p;
}

function loadProjects(): Record<string, ProjectConfig> {
  const path = process.env.SENTRY_POLLER_PROJECTS_FILE ?? resolve(process.cwd(), "projects.json");

  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to read projects file at ${path}: ${msg}\n` +
        `Create a projects.json (see projects.example.json if present) or set SENTRY_POLLER_PROJECTS_FILE.`,
      { cause: err }
    );
  }

  let parsed: Record<string, ProjectConfig>;
  try {
    parsed = JSON.parse(raw) as Record<string, ProjectConfig>;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in ${path}: ${msg}`, { cause: err });
  }

  const out: Record<string, ProjectConfig> = {};
  for (const [key, project] of Object.entries(parsed)) {
    out[key] = { ...project, repoPath: expandHome(project.repoPath) };
  }
  return out;
}

export const PROJECTS: Record<string, ProjectConfig> = loadProjects();

export const SENTRY_API_BASE = "https://sentry.io/api/0";
export const KNOWLEDGE_BASE_DIR = "knowledge-base";
export const STATE_FILE = "state/poll-state.json";
export const RUN_LOG_FILE = "state/runs.jsonl";
