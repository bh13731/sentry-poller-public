import type {
  SentryIssue,
  SentryEvent,
  SentryException,
  SentryBreadcrumb,
  SentryExceptionEntry,
  SentryBreadcrumbEntry,
  SentryRequestEntry,
  StackFrame,
  ProjectConfig,
} from "./types.js";
import { mapPath } from "./path-mapper.js";

const MAX_BREADCRUMBS = 50;

export function renderIssueMarkdown(
  issue: SentryIssue,
  event: SentryEvent,
  project: ProjectConfig
): string {
  const lines: string[] = [];

  // YAML frontmatter
  lines.push("---");
  lines.push(`issue_id: "${issue.id}"`);
  lines.push(`project: ${project.repoName}`);
  lines.push(`sentry_url: ${issue.permalink}`);
  lines.push(`status: ${issue.status}`);
  lines.push(`level: ${issue.level}`);
  lines.push(`first_seen: ${issue.firstSeen}`);
  lines.push(`last_seen: ${issue.lastSeen}`);
  lines.push(`event_count: ${issue.count}`);
  lines.push(`title: "${escapeYaml(issue.title)}"`);
  lines.push(`culprit: "${escapeYaml(issue.culprit)}"`);
  lines.push(`last_fetched: ${new Date().toISOString()}`);
  lines.push("---");
  lines.push("");

  // Title
  lines.push(`# ${escapeMarkdown(issue.title)}`);
  lines.push("");

  // Summary
  lines.push(`**Project:** ${project.repoName}`);
  lines.push(`**Level:** ${issue.level} | **Status:** ${issue.status}`);
  lines.push(`**First seen:** ${issue.firstSeen} | **Last seen:** ${issue.lastSeen}`);
  lines.push(`**Occurrences:** ${issue.count} | **Affected users:** ${issue.userCount}`);
  lines.push(`**Sentry link:** [View in Sentry](${issue.permalink})`);
  lines.push("");

  // Stack Trace
  const exceptions = extractExceptions(event);
  if (exceptions.length > 0) {
    lines.push("## Stack Trace");
    lines.push("");
    for (const exc of exceptions) {
      lines.push(...renderException(exc, project));
      lines.push("");
    }
  }

  // Breadcrumbs
  const breadcrumbs = extractBreadcrumbs(event);
  if (breadcrumbs.length > 0) {
    lines.push("## Breadcrumbs");
    lines.push("");
    lines.push("| Time | Category | Level | Message |");
    lines.push("|------|----------|-------|---------|");
    const recent = breadcrumbs.slice(-MAX_BREADCRUMBS);
    for (const bc of recent) {
      const time = bc.timestamp ? new Date(bc.timestamp).toISOString().slice(11, 19) : "—";
      const msg = escapeTableCell(bc.message || (bc.data?.message as string) || "—");
      lines.push(`| ${time} | ${bc.category || "—"} | ${bc.level || "—"} | ${msg} |`);
    }
    lines.push("");
  }

  // Tags
  if (event.tags && event.tags.length > 0) {
    lines.push("## Tags");
    lines.push("");
    lines.push("| Tag | Value |");
    lines.push("|-----|-------|");
    for (const tag of event.tags) {
      lines.push(`| ${escapeTableCell(tag.key)} | ${escapeTableCell(tag.value)} |`);
    }
    lines.push("");
  }

  // Event Context
  const customContexts = getCustomContexts(event);
  if (Object.keys(customContexts).length > 0) {
    lines.push("## Event Context");
    lines.push("");
    for (const [name, ctx] of Object.entries(customContexts)) {
      lines.push(`### ${name}`);
      lines.push("");
      lines.push("```json");
      lines.push(JSON.stringify(ctx, null, 2));
      lines.push("```");
      lines.push("");
    }
  }

  // Runtime Context
  const runtimeCtx = extractRuntimeContext(event);
  if (runtimeCtx.length > 0) {
    lines.push("## Runtime");
    lines.push("");
    for (const line of runtimeCtx) {
      lines.push(`- ${line}`);
    }
    lines.push("");
  }

  // Request Data
  const request = extractRequest(event);
  if (request) {
    lines.push("## Request Data");
    lines.push("");
    if (request.method && request.url) {
      lines.push(`**${request.method}** \`${request.url}\``);
    }
    if (request.query_string) {
      lines.push(`**Query:** \`${request.query_string}\``);
    }
    if (request.headers && request.headers.length > 0) {
      lines.push("");
      lines.push("**Headers:**");
      lines.push("");
      for (const [key, value] of request.headers) {
        // Redact auth-related headers
        const redacted = /auth|token|cookie|session/i.test(key) ? "[REDACTED]" : value;
        lines.push(`- \`${key}\`: \`${redacted}\``);
      }
    }
    lines.push("");
  } else {
    lines.push("## Request Data");
    lines.push("");
    lines.push("_No HTTP request data associated with this event._");
    lines.push("");
  }

  // Related Source Files
  const sourceFiles = extractSourceFiles(event, project);
  if (sourceFiles.length > 0) {
    lines.push("## Related Source Files");
    lines.push("");
    lines.push("These files appear in the stack trace and likely need investigation:");
    lines.push("");
    for (const file of sourceFiles) {
      lines.push(`- \`${file}\``);
    }
    lines.push("");
  }

  return lines.join("\n");
}

function renderException(exc: SentryException, project: ProjectConfig): string[] {
  const lines: string[] = [];

  // Summary stack trace
  lines.push("```");
  lines.push(`${exc.type}: ${exc.value}`);

  if (exc.stacktrace) {
    // Sentry returns frames bottom-up; reverse for top-down display
    const frames = [...exc.stacktrace.frames].reverse();
    for (const frame of frames) {
      const { mapped, isExternal } = mapPath(frame.filename, project);
      if (isExternal) continue;
      const loc = frame.lineNo ? `:${frame.lineNo}` : "";
      const col = frame.colNo ? `:${frame.colNo}` : "";
      lines.push(`  at ${frame.function} (${mapped}${loc}${col})`);
    }
  }
  lines.push("```");

  // Detailed frames with context
  if (exc.stacktrace) {
    lines.push("");
    lines.push("### Frame Details");
    lines.push("");

    const frames = [...exc.stacktrace.frames].reverse();
    for (const frame of frames) {
      const { mapped, isExternal } = mapPath(frame.filename, project);
      if (isExternal) continue;

      const contextLines = getFrameContext(frame);
      if (contextLines.length === 0 && !frame.lineNo) continue;

      const loc = frame.lineNo ? ` line ${frame.lineNo}` : "";
      lines.push(`#### \`${mapped}\`${loc}`);
      lines.push("");

      if (contextLines.length > 0) {
        const lang = project.language === "typescript" ? "typescript" : "python";
        lines.push(`\`\`\`${lang}`);
        for (const cl of contextLines) {
          lines.push(cl);
        }
        lines.push("```");
        lines.push("");
      }
    }
  }

  return lines;
}

function getFrameContext(frame: StackFrame): string[] {
  const lines: string[] = [];

  // Use context (array of [lineNo, code] tuples) if available
  if (frame.context && frame.context.length > 0) {
    for (const [lineNo, code] of frame.context) {
      const marker = lineNo === frame.lineNo ? " >>" : "   ";
      lines.push(`${marker} ${lineNo} | ${code}`);
    }
    return lines;
  }

  // Fall back to preContext / postContext
  if (frame.preContext || frame.postContext) {
    const startLine = frame.lineNo ? frame.lineNo - (frame.preContext?.length ?? 0) : 1;
    let lineNum = startLine;

    if (frame.preContext) {
      for (const code of frame.preContext) {
        lines.push(`    ${lineNum} | ${code}`);
        lineNum++;
      }
    }

    // The error line itself — we don't have it separately, but lineNo marks it
    if (frame.lineNo) {
      lineNum = frame.lineNo + 1;
    }

    if (frame.postContext) {
      for (const code of frame.postContext) {
        lines.push(`    ${lineNum} | ${code}`);
        lineNum++;
      }
    }
  }

  return lines;
}

function extractExceptions(event: SentryEvent): SentryException[] {
  const entry = event.entries.find((e): e is SentryExceptionEntry => e.type === "exception");
  if (!entry) return [];
  return entry.data.values;
}

function extractBreadcrumbs(event: SentryEvent): SentryBreadcrumb[] {
  const entry = event.entries.find((e): e is SentryBreadcrumbEntry => e.type === "breadcrumbs");
  if (!entry) return [];
  return entry.data.values;
}

function extractRequest(event: SentryEvent): SentryEvent["request"] {
  // Check top-level request first
  if (event.request) return event.request;

  // Fall back to entries
  const entry = event.entries.find((e): e is SentryRequestEntry => e.type === "request");
  return entry?.data ?? undefined;
}

function getCustomContexts(event: SentryEvent): Record<string, Record<string, unknown>> {
  if (!event.contexts) return {};

  // Filter out standard contexts, keep custom ones
  const standardContexts = new Set([
    "os",
    "browser",
    "device",
    "runtime",
    "app",
    "gpu",
    "trace",
    "response",
  ]);

  const custom: Record<string, Record<string, unknown>> = {};
  for (const [key, value] of Object.entries(event.contexts)) {
    if (!standardContexts.has(key) && typeof value === "object" && value) {
      const { type: _type, ...rest } = value;
      if (Object.keys(rest).length > 0) {
        custom[key] = rest;
      }
    }
  }
  return custom;
}

function extractRuntimeContext(event: SentryEvent): string[] {
  const lines: string[] = [];

  if (event.contexts?.runtime) {
    const rt = event.contexts.runtime;
    if (rt.name && rt.version) {
      lines.push(`**${rt.name}:** ${rt.version}`);
    }
  }

  if (event.contexts?.os) {
    const os = event.contexts.os;
    if (os.name) {
      const version = os.version ? ` ${os.version}` : "";
      const kernelVersion = os.kernel_version ? ` (${os.kernel_version})` : "";
      lines.push(`**OS:** ${os.name}${version}${kernelVersion}`);
    }
  }

  if (event.contexts?.browser) {
    const br = event.contexts.browser;
    if (br.name) {
      const version = br.version ? ` ${br.version}` : "";
      lines.push(`**Browser:** ${br.name}${version}`);
    }
  }

  return lines;
}

function extractSourceFiles(event: SentryEvent, project: ProjectConfig): string[] {
  const files = new Map<string, number[]>();

  const exceptions = extractExceptions(event);
  for (const exc of exceptions) {
    if (!exc.stacktrace) continue;
    for (const frame of exc.stacktrace.frames) {
      const { mapped, isExternal } = mapPath(frame.filename, project);
      if (isExternal) continue;
      if (!files.has(mapped)) files.set(mapped, []);
      if (frame.lineNo) files.get(mapped)!.push(frame.lineNo);
    }
  }

  return Array.from(files.entries()).map(([file, lineNos]) => {
    if (lineNos.length === 0) return file;
    const unique = [...new Set(lineNos)].sort((a, b) => a - b);
    return `${file} (line${unique.length > 1 ? "s" : ""} ${unique.join(", ")})`;
  });
}

export function renderIndexMarkdown(
  projectSummaries: Array<{
    projectKey: string;
    issueCount: number;
    mostRecent: string | null;
    issues: Array<{
      id: string;
      title: string;
      count: string;
      lastSeen: string;
      filePath: string;
      level?: string;
    }>;
  }>
): string {
  const lines: string[] = [];

  lines.push("# Sentry Knowledge Base");
  lines.push("");
  lines.push(`_Last updated: ${new Date().toISOString()}_`);
  lines.push("");

  // Summary table
  lines.push("## Summary");
  lines.push("");
  lines.push("| Project | Open Issues | Most Recent |");
  lines.push("|---------|-------------|-------------|");
  for (const ps of projectSummaries) {
    lines.push(`| ${ps.projectKey} | ${ps.issueCount} | ${ps.mostRecent ?? "—"} |`);
  }
  lines.push("");

  // Issues per project
  lines.push("## Issues");
  lines.push("");
  for (const ps of projectSummaries) {
    if (ps.issues.length === 0) continue;
    lines.push(`### ${ps.projectKey}`);
    lines.push("");
    lines.push("| Level | Title | Events | Last seen |");
    lines.push("|-------|-------|--------|-----------|");
    for (const issue of ps.issues) {
      const level = issue.level ?? "—";
      const titleCell = `[${escapeTableCell(issue.title)}](${issue.filePath})`;
      lines.push(`| ${level} | ${titleCell} | ${issue.count} | ${issue.lastSeen} |`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

function escapeYaml(s: string): string {
  return s.replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function escapeMarkdown(s: string): string {
  return s.replace(/[[\]]/g, "\\$&");
}

function escapeTableCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ");
}
