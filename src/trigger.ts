import { readFile } from "node:fs/promises";
import { PROJECTS } from "./config.js";
import type { IssueState, PollState, SentryIssue, TriggerStatus } from "./types.js";

export interface TriggerConfig {
  hurlicaneApiUrl: string;
  triggerEnabled: boolean;
}

export interface DispatchableIssue {
  issue: SentryIssue;
  projectKey: string;
  filePath: string;
}

export interface TriggerResult {
  dispatched: number;
  skipped: number;
  errors: string[];
}

export async function triggerFixes(
  issues: DispatchableIssue[],
  state: PollState,
  config: TriggerConfig
): Promise<TriggerResult> {
  const result: TriggerResult = { dispatched: 0, skipped: 0, errors: [] };

  if (!config.triggerEnabled) {
    markIssues(
      issues,
      state,
      "skipped",
      "Trigger disabled by configuration"
    );
    console.log("  Hurlicane trigger disabled, skipping dispatch");
    return result;
  }

  const errorIssues = issues.filter((i) => i.issue.level === "error");
  const nonErrorIssues = issues.filter((i) => i.issue.level !== "error");
  markIssues(
    nonErrorIssues,
    state,
    "skipped",
    "Issue level is not eligible for Hurlicane dispatch"
  );

  if (errorIssues.length === 0) {
    console.log("  No error-level issues to dispatch");
    return result;
  }

  // Check if Hurlicane is reachable before dispatching
  const reachable = await isHurlicaneReachable(config.hurlicaneApiUrl);
  if (!reachable) {
    markIssues(
      errorIssues,
      state,
      "skipped",
      "Hurlicane API unreachable during trigger attempt"
    );
    console.warn(
      "  Hurlicane unreachable, skipping trigger. Issues will be dispatched on next poll."
    );
    return result;
  }

  for (const { issue, projectKey, filePath } of errorIssues) {
    // Skip if already dispatched
    const issueState = state.projects[projectKey]?.issues[issue.id];
    if (issueState?.dispatched) {
      updateTriggerState(
        issueState,
        "skipped",
        "Issue already dispatched in a previous poll run"
      );
      result.skipped++;
      continue;
    }

    try {
      const workflowId = await dispatchToHurlicane(
        issue,
        projectKey,
        filePath,
        config
      );

      // Update state with dispatch info
      if (issueState) {
        issueState.dispatched = true;
        issueState.dispatchedAt = new Date().toISOString();
        issueState.workflowId = workflowId;
        updateTriggerState(
          issueState,
          "dispatched",
          `Dispatched to Hurlicane workflow ${workflowId}`
        );
      }

      result.dispatched++;
      console.log(
        `  Dispatched to Hurlicane: ${issue.title} → workflow ${workflowId}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (issueState) {
        updateTriggerState(issueState, "failed", `Dispatch failed: ${msg}`);
      }
      console.error(`  Failed to dispatch ${issue.id}: ${msg}`);
      result.errors.push(`${projectKey}/${issue.id}: ${msg}`);
    }
  }

  return result;
}

function markIssues(
  issues: DispatchableIssue[],
  state: PollState,
  status: TriggerStatus,
  reason: string
): void {
  for (const { issue, projectKey } of issues) {
    const issueState = state.projects[projectKey]?.issues[issue.id];
    if (issueState) {
      updateTriggerState(issueState, status, reason);
    }
  }
}

function updateTriggerState(
  issueState: IssueState,
  status: TriggerStatus,
  reason: string
): void {
  issueState.triggerStatus = status;
  issueState.triggerDecisionAt = new Date().toISOString();
  issueState.triggerReason = reason;
}

async function dispatchToHurlicane(
  issue: SentryIssue,
  projectKey: string,
  filePath: string,
  config: TriggerConfig
): Promise<string> {
  const project = PROJECTS[projectKey];

  // Read the generated markdown for the full issue context
  const markdown = await readFile(filePath, "utf-8");

  const task = [
    "Fix the following Sentry error in the specified repository.",
    "",
    `Target project key: ${projectKey}`,
    `Target repository path: ${project.repoPath}`,
    "",
    "Guardrails:",
    `- Operate only inside ${project.repoPath}. Do not inspect, edit, or commit changes in sibling repositories.`,
    `- Use the repository checked out at ${project.repoPath} as the source of truth, even if other local repos look related.`,
    `- If you cannot find the relevant files inside ${project.repoPath}, stop and report that the issue may belong to a different repository instead of making changes elsewhere.`,
    `- Verify that any code changes and commits are scoped to ${project.repoPath} before concluding the task.`,
    "",
    "---",
    "",
    markdown,
  ].join("\n");

  const title = `Sentry fix [${projectKey}]: ${issue.title.slice(0, 80)}`;

  const response = await fetch(`${config.hurlicaneApiUrl}/api/workflows`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      task,
      title,
      workDir: project.repoPath,
      maxCycles: 5,
      useWorktree: true,
      implementerModel: "claude-opus-4-6",
      reviewerModel: "codex",
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Hurlicane API error ${response.status}: ${body}`);
  }

  const data = (await response.json()) as { workflow: { id: string } };
  return data.workflow.id;
}

async function isHurlicaneReachable(apiUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${apiUrl}/api/workflows`, {
      method: "GET",
      signal: AbortSignal.timeout(3000),
    });
    return response.ok;
  } catch {
    return false;
  }
}
