import { describe, it, expect } from "vitest";
import { renderIssueMarkdown, renderIndexMarkdown } from "../src/renderer.js";
import type { SentryIssue, SentryEvent, ProjectConfig } from "../src/types.js";
import issueFixture from "./fixtures/issue.json";
import eventFixture from "./fixtures/event.json";

const testProject: ProjectConfig = {
  slug: "hurlicane",
  projectId: "1111111111111111",
  repoName: "hurlicane",
  repoPath: "/tmp/hurlicane",
  language: "typescript",
  sourceRoots: ["src/client/", "src/server/", "src/shared/"],
};

describe("renderIssueMarkdown", () => {
  it("generates valid frontmatter", () => {
    const md = renderIssueMarkdown(
      issueFixture as unknown as SentryIssue,
      eventFixture as unknown as SentryEvent,
      testProject
    );

    expect(md).toMatch(/^---\n/);
    expect(md).toContain('issue_id: "123456789"');
    expect(md).toContain("project: hurlicane");
    expect(md).toContain("status: unresolved");
    expect(md).toContain("level: error");
    expect(md).toContain("event_count: 42");
  });

  it("includes the issue title as H1", () => {
    const md = renderIssueMarkdown(
      issueFixture as unknown as SentryIssue,
      eventFixture as unknown as SentryEvent,
      testProject
    );

    expect(md).toContain("# TypeError: Cannot read properties of undefined (reading 'id')");
  });

  it("includes stack trace with mapped paths", () => {
    const md = renderIssueMarkdown(
      issueFixture as unknown as SentryIssue,
      eventFixture as unknown as SentryEvent,
      testProject
    );

    // Should strip /app/ prefix
    expect(md).toContain("src/server/orchestrator/WorkflowManager.ts");
    expect(md).toContain("src/server/orchestrator/AgentRunner.ts");
    // Should NOT include node:child_process (external)
    expect(md).not.toContain("at ChildProcess");
  });

  it("includes frame details with context lines", () => {
    const md = renderIssueMarkdown(
      issueFixture as unknown as SentryIssue,
      eventFixture as unknown as SentryEvent,
      testProject
    );

    expect(md).toContain("### Frame Details");
    expect(md).toContain("const nextPhaseId = result.id;");
    expect(md).toContain("this.workflowManager.handlePhaseComplete");
  });

  it("includes breadcrumbs table", () => {
    const md = renderIssueMarkdown(
      issueFixture as unknown as SentryIssue,
      eventFixture as unknown as SentryEvent,
      testProject
    );

    expect(md).toContain("## Breadcrumbs");
    expect(md).toContain("| Time | Category | Level | Message |");
    expect(md).toContain("[workflow] Starting phase: implement cycle 3");
    expect(md).toContain("POST /api/workflows/abc123/advance");
  });

  it("includes tags table", () => {
    const md = renderIssueMarkdown(
      issueFixture as unknown as SentryIssue,
      eventFixture as unknown as SentryEvent,
      testProject
    );

    expect(md).toContain("## Tags");
    expect(md).toContain("| environment | production |");
    expect(md).toContain("| agent_id | agent-1 |");
    expect(md).toContain("| workflow_id | wf-abc123 |");
  });

  it("includes custom event context", () => {
    const md = renderIssueMarkdown(
      issueFixture as unknown as SentryIssue,
      eventFixture as unknown as SentryEvent,
      testProject
    );

    expect(md).toContain("## Event Context");
    expect(md).toContain("### workflow");
    expect(md).toContain('"agent_id": "agent-1"');
  });

  it("includes runtime context", () => {
    const md = renderIssueMarkdown(
      issueFixture as unknown as SentryIssue,
      eventFixture as unknown as SentryEvent,
      testProject
    );

    expect(md).toContain("## Runtime");
    expect(md).toContain("**node:** 22.4.0");
    expect(md).toContain("**OS:** macOS 15.3");
  });

  it("includes related source files", () => {
    const md = renderIssueMarkdown(
      issueFixture as unknown as SentryIssue,
      eventFixture as unknown as SentryEvent,
      testProject
    );

    expect(md).toContain("## Related Source Files");
    expect(md).toContain("src/server/orchestrator/WorkflowManager.ts");
  });

  it("includes sentry link", () => {
    const md = renderIssueMarkdown(
      issueFixture as unknown as SentryIssue,
      eventFixture as unknown as SentryEvent,
      testProject
    );

    expect(md).toContain("[View in Sentry]");
    expect(md).toContain("https://sentry.io/organizations/test-org/issues/123456789/");
  });
});

describe("renderIndexMarkdown", () => {
  it("generates summary table", () => {
    const md = renderIndexMarkdown([
      {
        projectKey: "hurlicane",
        issueCount: 2,
        mostRecent: "2026-04-03T08:15:00Z",
        issues: [
          {
            id: "123",
            title: "Test Error",
            count: "10",
            lastSeen: "2026-04-03T08:15:00Z",
            filePath: "knowledge-base/hurlicane/123.md",
          },
        ],
      },
      {
        projectKey: "other-project",
        issueCount: 0,
        mostRecent: null,
        issues: [],
      },
    ]);

    expect(md).toContain("# Sentry Knowledge Base");
    expect(md).toContain("| hurlicane | 2 |");
    expect(md).toContain("| other-project | 0 |");
  });
});
