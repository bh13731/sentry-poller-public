import { writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { SentryClient } from "./sentry-client.js";
import {
  loadState,
  saveState,
  shouldFetchIssue,
  updateIssueState,
  isOlderThanLastPoll,
} from "./state.js";
import { renderIssueMarkdown, renderIndexMarkdown } from "./renderer.js";
import { triggerFixes, type TriggerConfig, type DispatchableIssue } from "./trigger.js";
import { PROJECTS, KNOWLEDGE_BASE_DIR, STATE_FILE } from "./config.js";
import type { PollState, SentryIssue } from "./types.js";

export interface PollOptions {
  projectFilter?: string;
  dryRun?: boolean;
  force?: boolean;
  noTrigger?: boolean;
  triggerConfig?: TriggerConfig;
}

export interface PollResult {
  fetched: number;
  skipped: number;
  dispatched: number;
  errors: string[];
}

export async function poll(
  client: SentryClient,
  options: PollOptions = {}
): Promise<PollResult> {
  const state = await loadState(STATE_FILE);
  const result: PollResult = { fetched: 0, skipped: 0, dispatched: 0, errors: [] };
  const newIssues: DispatchableIssue[] = [];

  const projectKeys = options.projectFilter
    ? [options.projectFilter]
    : Object.keys(PROJECTS);

  for (const projectKey of projectKeys) {
    const project = PROJECTS[projectKey];
    if (!project) {
      result.errors.push(`Unknown project: ${projectKey}`);
      continue;
    }

    console.log(`\nPolling ${projectKey}...`);

    try {
      const fetched = await pollProject(client, state, projectKey, options, result);
      newIssues.push(...fetched);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Error polling ${projectKey}: ${msg}`);
      result.errors.push(`${projectKey}: ${msg}`);
    }
  }

  // Update overall state
  state.lastRunAt = new Date().toISOString();

  if (!options.dryRun) {
    await saveState(STATE_FILE, state);
    await generateIndex(state);
  }

  // Trigger Hurlicane workflows for new error-level issues
  if (!options.dryRun && !options.noTrigger && options.triggerConfig) {
    console.log("\nTriggering Hurlicane...");
    const triggerResult = await triggerFixes(newIssues, state, options.triggerConfig);
    result.dispatched = triggerResult.dispatched;
    result.errors.push(...triggerResult.errors);

    // Save state again to persist dispatch tracking
    if (triggerResult.dispatched > 0) {
      await saveState(STATE_FILE, state);
    }
  }

  return result;
}

async function pollProject(
  client: SentryClient,
  state: PollState,
  projectKey: string,
  options: PollOptions,
  result: PollResult
): Promise<DispatchableIssue[]> {
  const project = PROJECTS[projectKey];
  const fetchedIssues: DispatchableIssue[] = [];
  let pageCount = 0;

  for await (const issues of client.listIssues(project.projectId)) {
    pageCount++;
    let allOld = true;

    for (const issue of issues) {
      const needsFetch =
        options.force || shouldFetchIssue(state, projectKey, issue.id, issue.lastSeen);

      if (!needsFetch) {
        result.skipped++;
        continue;
      }

      // Check early termination (only if not forcing)
      if (
        !options.force &&
        isOlderThanLastPoll(state, projectKey, issue.lastSeen)
      ) {
        // All remaining issues on this and subsequent pages will be older
        result.skipped++;
        continue;
      }

      allOld = false;

      if (options.dryRun) {
        console.log(`  [dry-run] Would fetch: ${issue.title} (${issue.id})`);
        result.fetched++;
        continue;
      }

      try {
        const filePath = await fetchAndRender(client, state, projectKey, issue);
        result.fetched++;
        fetchedIssues.push({ issue, projectKey, filePath });
        console.log(`  Fetched: ${issue.title} (${issue.id})`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`  Error fetching ${issue.id}: ${msg}`);
        result.errors.push(`${projectKey}/${issue.id}: ${msg}`);
      }
    }

    // Early termination: if all issues on this page were old, stop paginating
    if (allOld && !options.force && pageCount > 1) {
      console.log(`  All issues on page ${pageCount} are older than last poll, stopping.`);
      break;
    }
  }

  // Update project poll timestamp
  if (!options.dryRun) {
    if (!state.projects[projectKey]) {
      state.projects[projectKey] = {
        lastPollAt: new Date().toISOString(),
        issues: {},
      };
    }
    state.projects[projectKey].lastPollAt = new Date().toISOString();
  }

  return fetchedIssues;
}

async function fetchAndRender(
  client: SentryClient,
  state: PollState,
  projectKey: string,
  issue: SentryIssue
): Promise<string> {
  const project = PROJECTS[projectKey];
  const event = await client.getLatestEvent(issue.id);

  const markdown = renderIssueMarkdown(issue, event, project);

  const filePath = join(KNOWLEDGE_BASE_DIR, projectKey, `${issue.id}.md`);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, markdown, "utf-8");

  updateIssueState(state, projectKey, issue.id, issue.lastSeen, filePath);
  return filePath;
}

async function generateIndex(state: PollState): Promise<void> {
  const summaries = Object.keys(PROJECTS).map((projectKey) => {
    const projectState = state.projects[projectKey];
    const issues = projectState
      ? Object.entries(projectState.issues).map(([id, s]) => ({
          id,
          title: id, // We don't store titles in state; the file has them
          count: "—",
          lastSeen: s.lastSeen,
          filePath: s.filePath,
        }))
      : [];

    // Sort by lastSeen descending
    issues.sort(
      (a, b) => new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime()
    );

    return {
      projectKey,
      issueCount: issues.length,
      mostRecent: issues.length > 0 ? issues[0].lastSeen : null,
      issues,
    };
  });

  const markdown = renderIndexMarkdown(summaries);
  const indexPath = join(KNOWLEDGE_BASE_DIR, "_index.md");
  await writeFile(indexPath, markdown, "utf-8");
}

export async function discover(client: SentryClient): Promise<void> {
  console.log("Discovering Sentry projects...\n");

  const projects = await client.listProjects();

  console.log("Available projects:");
  console.log("─".repeat(60));
  for (const p of projects) {
    const monitored = PROJECTS[p.slug] ? " ✓ (monitored)" : "";
    console.log(`  ${p.slug} (ID: ${p.id}, platform: ${p.platform})${monitored}`);
  }
  console.log("");

  const configured = Object.keys(PROJECTS);
  const found = new Set(projects.map((p) => p.slug));
  const missing = configured.filter((s) => !found.has(s));

  if (missing.length > 0) {
    console.log("WARNING: These configured projects were not found in Sentry:");
    for (const s of missing) {
      console.log(`  - ${s}`);
    }
    console.log(
      "\nUpdate the slug in src/config.ts to match the Sentry project slug."
    );
  }
}
