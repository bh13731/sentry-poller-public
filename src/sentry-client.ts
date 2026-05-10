import { SENTRY_API_BASE } from "./config.js";
import type { SentryIssue, SentryEvent, SentryProject } from "./types.js";

const MAX_RETRIES = 3;
const BASE_BACKOFF_MS = 1000;

interface ListIssuesOptions {
  query?: string;
  sort?: string;
  cursor?: string;
}

export interface ClientMetrics {
  totalRequests: number;
  rateLimitHits: number;
  retriedRequests: number;
}

export interface SentryClientOptions {
  // Mostly an injection seam for tests; production callers should leave this
  // as the default real-time sleeper.
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  baseBackoffMs?: number;
}

export class SentryClient {
  private authToken: string;
  private orgSlug: string;
  private metrics: ClientMetrics = {
    totalRequests: 0,
    rateLimitHits: 0,
    retriedRequests: 0,
  };
  private sleep: (ms: number) => Promise<void>;
  private maxRetries: number;
  private baseBackoffMs: number;

  constructor(authToken: string, orgSlug: string, options: SentryClientOptions = {}) {
    this.authToken = authToken;
    this.orgSlug = orgSlug;
    this.sleep = options.sleep ?? defaultSleep;
    this.maxRetries = options.maxRetries ?? MAX_RETRIES;
    this.baseBackoffMs = options.baseBackoffMs ?? BASE_BACKOFF_MS;
  }

  getMetrics(): ClientMetrics {
    return { ...this.metrics };
  }

  private backoffMs(attempt: number): number {
    return this.baseBackoffMs * Math.pow(2, attempt - 1);
  }

  private async request<T>(path: string): Promise<{ data: T; linkHeader: string | null }> {
    const url = `${SENTRY_API_BASE}${path}`;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      if (attempt > 1) this.metrics.retriedRequests++;
      this.metrics.totalRequests++;

      let response: Response;
      try {
        response = await fetch(url, {
          headers: { Authorization: `Bearer ${this.authToken}` },
        });
      } catch (err) {
        // Network errors are typically transient: DNS hiccup, TLS reset,
        // upstream proxy. Retry with backoff; on the last attempt rethrow
        // with a clearer message and the original error attached as cause.
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt === this.maxRetries) {
          throw new Error(`Network error on ${path} after ${this.maxRetries} attempts: ${msg}`, {
            cause: err,
          });
        }
        console.warn(`Network error on ${path} (attempt ${attempt}/${this.maxRetries}): ${msg}`);
        await this.sleep(this.backoffMs(attempt));
        continue;
      }

      if (response.status === 429) {
        this.metrics.rateLimitHits++;
        if (attempt === this.maxRetries) {
          throw new Error(`Rate limited after ${this.maxRetries} retries on ${path}`);
        }
        const retryAfter = response.headers.get("Retry-After");
        const waitMs = retryAfter ? parseInt(retryAfter, 10) * 1000 : this.backoffMs(attempt);
        console.warn(
          `Rate limited (429). Retrying in ${waitMs}ms (attempt ${attempt}/${this.maxRetries})`
        );
        await this.sleep(waitMs);
        continue;
      }

      // Auth and not-found are deterministic; retrying won't help.
      if (response.status === 401) {
        throw new Error("Sentry API returned 401 Unauthorized. Check your SENTRY_AUTH_TOKEN.");
      }
      if (response.status === 404) {
        throw new Error(
          `Sentry API returned 404 for ${path}. Check your SENTRY_ORG_SLUG and project slugs.`
        );
      }

      // 5xx is transient; retry until we exhaust attempts.
      if (response.status >= 500 && response.status < 600) {
        if (attempt === this.maxRetries) {
          const body = await response.text().catch(() => "");
          throw new Error(
            `Sentry API ${response.status} on ${path} after ${this.maxRetries} retries: ${body}`
          );
        }
        const waitMs = this.backoffMs(attempt);
        console.warn(
          `Sentry API ${response.status} on ${path}. Retrying in ${waitMs}ms (attempt ${attempt}/${this.maxRetries})`
        );
        await this.sleep(waitMs);
        continue;
      }

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`Sentry API error ${response.status} on ${path}: ${body}`);
      }

      const data = (await response.json()) as T;
      const linkHeader = response.headers.get("Link");
      return { data, linkHeader };
    }

    throw new Error(`Failed after ${this.maxRetries} retries on ${path}`);
  }

  private parseNextCursor(linkHeader: string | null): string | null {
    if (!linkHeader) return null;

    // Sentry Link header format:
    // <url>; rel="previous"; results="false"; cursor="...",
    // <url>; rel="next"; results="true"; cursor="..."
    const parts = linkHeader.split(",");
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.includes('rel="next"') && trimmed.includes('results="true"')) {
        const cursorMatch = trimmed.match(/cursor="([^"]+)"/);
        if (cursorMatch) return cursorMatch[1];
      }
    }
    return null;
  }

  async *listIssues(
    projectId: string,
    options: ListIssuesOptions = {}
  ): AsyncGenerator<SentryIssue[]> {
    const query = options.query ?? "is:unresolved";
    const sort = options.sort ?? "date";
    let cursor = options.cursor ?? undefined;

    while (true) {
      const params = new URLSearchParams({
        query,
        sort,
        project: projectId,
      });
      if (cursor) params.set("cursor", cursor);

      const path = `/organizations/${this.orgSlug}/issues/?${params}`;
      const { data, linkHeader } = await this.request<SentryIssue[]>(path);

      if (data.length === 0) break;

      yield data;

      const nextCursor = this.parseNextCursor(linkHeader);
      if (!nextCursor) break;
      cursor = nextCursor;
    }
  }

  /**
   * List ALL currently-unresolved issue IDs for a project across every page.
   *
   * Unlike `listIssues` (which callers page through and may break early), this
   * walks the full result set so callers can reconcile local state against
   * Sentry's truth — any locally-tracked issue not in this set has been
   * resolved or ignored upstream.
   */
  async listAllUnresolvedIssueIds(projectId: string): Promise<Set<string>> {
    const ids = new Set<string>();
    for await (const page of this.listIssues(projectId, { query: "is:unresolved" })) {
      for (const issue of page) ids.add(issue.id);
    }
    return ids;
  }

  async getLatestEvent(issueId: string): Promise<SentryEvent> {
    const path = `/organizations/${this.orgSlug}/issues/${issueId}/events/latest/`;
    const { data } = await this.request<SentryEvent>(path);
    return data;
  }

  async listProjects(): Promise<SentryProject[]> {
    const allProjects: SentryProject[] = [];
    let cursor: string | undefined;

    while (true) {
      const params = new URLSearchParams();
      if (cursor) params.set("cursor", cursor);

      const path = `/organizations/${this.orgSlug}/projects/?${params}`;
      const { data, linkHeader } = await this.request<SentryProject[]>(path);

      allProjects.push(...data);

      const nextCursor = this.parseNextCursor(linkHeader);
      if (!nextCursor) break;
      cursor = nextCursor;
    }

    return allProjects;
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
