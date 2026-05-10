import { writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { SentryClient } from "./sentry-client.js";
import {
  loadState,
  saveState,
  shouldFetchIssue,
  updateIssueState,
  isOlderThanLastPoll,
  reconcileProjectAgainstSentry,
} from "./state.js";
import { renderIssueMarkdown, renderIndexMarkdown } from "./renderer.js";
import { triggerFixes, type TriggerConfig, type DispatchableIssue } from "./trigger.js";
import { PROJECTS, KNOWLEDGE_BASE_DIR, STATE_FILE } from "./config.js";
import { log, type LogLevel, type LogMeta } from "./logger.js";
import type { PollState, ProjectConfig, SentryIssue } from "./types.js";

export interface PollOptions {
  projectFilter?: string;
  dryRun?: boolean;
  force?: boolean;
  noTrigger?: boolean;
  triggerConfig?: TriggerConfig;
}

export interface ProjectRunStats {
  projectKey: string;
  fetched: number;
  skipped: number;
  pagesFetched: number;
  pruned: number;
  errors: string[];
}

export interface PollResult {
  fetched: number;
  skipped: number;
  dispatched: number;
  errors: string[];
  projects: ProjectRunStats[];
}

// A simple per-project buffer so parallel projects don't interleave their
// log output into each other. Records are kept structured (level + msg + meta)
// and only formatted at flush time, so JSON-format runs stay machine-readable.
interface BufferedRecord {
  level: LogLevel;
  msg: string;
  meta?: LogMeta;
}

class ProjectLogger {
  private records: BufferedRecord[] = [];
  constructor(private projectKey: string) {
    this.records.push({ level: "info", msg: `Polling ${projectKey}` });
  }
  log(msg: string, meta?: LogMeta): void {
    this.records.push({ level: "info", msg, meta });
  }
  warn(msg: string, meta?: LogMeta): void {
    this.records.push({ level: "warn", msg, meta });
  }
  error(msg: string, meta?: LogMeta): void {
    this.records.push({ level: "error", msg, meta });
  }
  flush(): void {
    const child = log.child({ project: this.projectKey });
    for (const r of this.records) {
      child[r.level](r.msg, r.meta);
    }
  }
}

export async function poll(client: SentryClient, options: PollOptions = {}): Promise<PollResult> {
  const state = await loadState(STATE_FILE);
  const newIssues: DispatchableIssue[] = [];

  const projectKeys = options.projectFilter ? [options.projectFilter] : Object.keys(PROJECTS);

  // Run all projects in parallel. Each returns its own stats + any new issues
  // ready for trigger dispatch. Per-project errors are contained in stats.
  const perProject = await Promise.all(
    projectKeys.map((projectKey) => runProject(client, state, projectKey, options))
  );

  const result: PollResult = {
    fetched: 0,
    skipped: 0,
    dispatched: 0,
    errors: [],
    projects: [],
  };
  for (const stats of perProject) {
    stats.logger.flush();
    result.fetched += stats.stats.fetched;
    result.skipped += stats.stats.skipped;
    result.errors.push(...stats.stats.errors);
    result.projects.push(stats.stats);
    newIssues.push(...stats.fetchedIssues);
  }

  // Update overall state
  state.lastRunAt = new Date().toISOString();

  if (!options.dryRun) {
    await saveState(STATE_FILE, state);
    await generateIndex(state);
  }

  // Trigger Hurlicane workflows for new error-level issues
  if (!options.dryRun && !options.noTrigger && options.triggerConfig) {
    log.info("Triggering Hurlicane");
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

interface ProjectRunOutcome {
  stats: ProjectRunStats;
  fetchedIssues: DispatchableIssue[];
  logger: ProjectLogger;
}

async function runProject(
  client: SentryClient,
  state: PollState,
  projectKey: string,
  options: PollOptions
): Promise<ProjectRunOutcome> {
  const logger = new ProjectLogger(projectKey);
  const stats: ProjectRunStats = {
    projectKey,
    fetched: 0,
    skipped: 0,
    pagesFetched: 0,
    pruned: 0,
    errors: [],
  };
  const fetchedIssues: DispatchableIssue[] = [];

  const project = PROJECTS[projectKey];
  if (!project) {
    stats.errors.push(`Unknown project: ${projectKey}`);
    return { stats, fetchedIssues, logger };
  }

  try {
    await pollProject(client, state, projectKey, project, options, stats, fetchedIssues, logger);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`Error polling ${projectKey}: ${msg}`);
    stats.errors.push(`${projectKey}: ${msg}`);
  }

  // Reconcile local state against Sentry's current is:unresolved set.
  if (!options.dryRun) {
    try {
      const unresolvedIds = await client.listAllUnresolvedIssueIds(project.projectId);
      const reconcileResult = await reconcileProjectAgainstSentry(state, projectKey, unresolvedIds);
      stats.pruned = reconcileResult.pruned.length;
      if (reconcileResult.pruned.length > 0) {
        logger.log(
          `  Pruned ${reconcileResult.pruned.length} resolved/ignored issue(s) from state`
        );
      }
      for (const e of reconcileResult.errors) {
        logger.warn(`  Could not delete file for ${e.issueId}: ${e.error}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`  Reconcile error for ${projectKey}: ${msg}`);
      stats.errors.push(`${projectKey} reconcile: ${msg}`);
    }
  }

  return { stats, fetchedIssues, logger };
}

async function pollProject(
  client: SentryClient,
  state: PollState,
  projectKey: string,
  project: ProjectConfig,
  options: PollOptions,
  stats: ProjectRunStats,
  fetchedIssues: DispatchableIssue[],
  logger: ProjectLogger
): Promise<void> {
  let pageCount = 0;

  for await (const issues of client.listIssues(project.projectId)) {
    pageCount++;
    stats.pagesFetched = pageCount;
    let allOld = true;

    for (const issue of issues) {
      const needsFetch =
        options.force || shouldFetchIssue(state, projectKey, issue.id, issue.lastSeen);

      if (!needsFetch) {
        stats.skipped++;
        continue;
      }

      // Check early termination (only if not forcing)
      if (!options.force && isOlderThanLastPoll(state, projectKey, issue.lastSeen)) {
        // All remaining issues on this and subsequent pages will be older
        stats.skipped++;
        continue;
      }

      allOld = false;

      if (options.dryRun) {
        logger.log(`  [dry-run] Would fetch: ${issue.title} (${issue.id})`);
        stats.fetched++;
        continue;
      }

      try {
        const filePath = await fetchAndRender(client, state, projectKey, project, issue);
        stats.fetched++;
        fetchedIssues.push({ issue, projectKey, filePath });
        logger.log(`  Fetched: ${issue.title} (${issue.id})`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.error(`  Error fetching ${issue.id}: ${msg}`);
        stats.errors.push(`${projectKey}/${issue.id}: ${msg}`);
      }
    }

    // Early termination: if all issues on this page were old, stop paginating
    if (allOld && !options.force && pageCount > 1) {
      logger.log(`  All issues on page ${pageCount} are older than last poll, stopping.`);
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
}

async function fetchAndRender(
  client: SentryClient,
  state: PollState,
  projectKey: string,
  project: ProjectConfig,
  issue: SentryIssue
): Promise<string> {
  const event = await client.getLatestEvent(issue.id);

  const markdown = renderIssueMarkdown(issue, event, project);

  const filePath = join(KNOWLEDGE_BASE_DIR, projectKey, `${issue.id}.md`);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, markdown, "utf-8");

  updateIssueState(state, projectKey, issue.id, issue.lastSeen, filePath, {
    title: issue.title,
    level: issue.level,
    count: issue.count,
  });
  return filePath;
}

async function generateIndex(state: PollState): Promise<void> {
  const summaries = Object.keys(PROJECTS).map((projectKey) => {
    const projectState = state.projects[projectKey];
    const issues = projectState
      ? Object.entries(projectState.issues).map(([id, s]) => ({
          id,
          title: s.title ?? id,
          level: s.level,
          count: s.count ?? "—",
          lastSeen: s.lastSeen,
          filePath: s.filePath,
        }))
      : [];

    // Sort by lastSeen descending
    issues.sort((a, b) => new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime());

    return {
      projectKey,
      issueCount: issues.length,
      mostRecent: issues.length > 0 ? issues[0].lastSeen : null,
      issues,
    };
  });

  const markdown = renderIndexMarkdown(summaries);
  const indexPath = join(KNOWLEDGE_BASE_DIR, "_index.md");
  await mkdir(dirname(indexPath), { recursive: true });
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
    console.log("\nUpdate the slug in projects.json to match the Sentry project slug.");
  }
}
