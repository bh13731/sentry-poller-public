// ============================================================
// Sentry API response types
// ============================================================

export interface SentryIssue {
  id: string;
  shortId: string;
  title: string;
  culprit: string;
  level: string;
  status: string;
  statusDetails: Record<string, unknown>;
  firstSeen: string;
  lastSeen: string;
  count: string;
  userCount: number;
  project: {
    id: string;
    name: string;
    slug: string;
  };
  metadata: {
    type?: string;
    value?: string;
    filename?: string;
    function?: string;
    title?: string;
  };
  permalink: string;
}

export interface SentryEvent {
  eventID: string;
  id: string;
  title: string;
  message: string;
  dateCreated: string;
  context: Record<string, unknown>;
  contexts: Record<string, SentryContextValue>;
  entries: SentryEventEntry[];
  tags: SentryTag[];
  user?: SentryUser;
  sdk?: { name: string; version: string };
  request?: SentryRequest;
  release?: { version: string } | null;
}

export interface SentryContextValue {
  type?: string;
  [key: string]: unknown;
}

export type SentryEventEntry =
  | SentryExceptionEntry
  | SentryBreadcrumbEntry
  | SentryRequestEntry
  | SentryMessageEntry;

export interface SentryExceptionEntry {
  type: "exception";
  data: {
    values: SentryException[];
  };
}

export interface SentryBreadcrumbEntry {
  type: "breadcrumbs";
  data: {
    values: SentryBreadcrumb[];
  };
}

export interface SentryRequestEntry {
  type: "request";
  data: SentryRequest;
}

export interface SentryMessageEntry {
  type: "message";
  data: {
    message: string;
    params?: string[];
    formatted?: string;
  };
}

export interface SentryException {
  type: string;
  value: string;
  module?: string;
  mechanism?: {
    type: string;
    handled: boolean;
    description?: string;
  };
  stacktrace?: {
    frames: StackFrame[];
  };
}

export interface StackFrame {
  filename: string;
  absPath?: string;
  function: string;
  module?: string;
  lineNo: number | null;
  colNo: number | null;
  context?: Array<[number, string]>;
  preContext?: string[];
  postContext?: string[];
  inApp: boolean;
  vars?: Record<string, unknown>;
}

export interface SentryBreadcrumb {
  type?: string;
  category: string;
  level: string;
  message?: string;
  timestamp: string;
  data?: Record<string, unknown>;
}

export interface SentryTag {
  key: string;
  value: string;
}

export interface SentryUser {
  id?: string;
  email?: string;
  username?: string;
  ip_address?: string;
}

export interface SentryRequest {
  url?: string;
  method?: string;
  headers?: Array<[string, string]>;
  data?: unknown;
  query_string?: string;
  env?: Record<string, string>;
}

export interface SentryProject {
  id: string;
  slug: string;
  name: string;
  platform: string | null;
  dateCreated: string;
  status: string;
}

// ============================================================
// Internal types
// ============================================================

export interface ProjectConfig {
  slug: string;
  projectId: string;
  repoName: string;
  repoPath: string;
  language: "typescript" | "python";
  sourceRoots: string[];
}

export interface PollState {
  version: 1;
  lastRunAt: string | null;
  projects: Record<string, ProjectPollState>;
}

export interface ProjectPollState {
  lastPollAt: string;
  issues: Record<string, IssueState>;
}

export type TriggerStatus = "pending" | "skipped" | "dispatched" | "failed";

export interface IssueState {
  lastSeen: string;
  lastFetchedAt: string;
  filePath: string;
  // Snapshot of the issue when last fetched — used to render `_index.md`
  // without re-reading every issue file. Optional so older state files
  // (which didn't carry these) still load cleanly.
  title?: string;
  level?: string;
  count?: string;
  dispatched?: boolean;
  dispatchedAt?: string;
  workflowId?: string;
  triggerStatus?: TriggerStatus;
  triggerDecisionAt?: string;
  triggerReason?: string;
}
