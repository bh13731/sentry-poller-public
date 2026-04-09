import { SENTRY_API_BASE } from "./config.js";
import type {
  SentryIssue,
  SentryEvent,
  SentryProject,
} from "./types.js";

const MAX_RETRIES = 3;

interface ListIssuesOptions {
  query?: string;
  sort?: string;
  cursor?: string;
}

interface PaginationResult<T> {
  data: T[];
  nextCursor: string | null;
}

export class SentryClient {
  private authToken: string;
  private orgSlug: string;

  constructor(authToken: string, orgSlug: string) {
    this.authToken = authToken;
    this.orgSlug = orgSlug;
  }

  private async request<T>(
    path: string,
    retries = MAX_RETRIES
  ): Promise<{ data: T; linkHeader: string | null }> {
    const url = `${SENTRY_API_BASE}${path}`;

    for (let attempt = 1; attempt <= retries; attempt++) {
      const response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${this.authToken}`,
        },
      });

      if (response.status === 429) {
        const retryAfter = response.headers.get("Retry-After");
        const waitMs = retryAfter
          ? parseInt(retryAfter, 10) * 1000
          : 5000 * attempt;
        console.warn(
          `Rate limited (429). Retrying in ${waitMs}ms (attempt ${attempt}/${retries})`
        );
        if (attempt === retries) {
          throw new Error(`Rate limited after ${retries} retries on ${path}`);
        }
        await sleep(waitMs);
        continue;
      }

      if (response.status === 401) {
        throw new Error(
          "Sentry API returned 401 Unauthorized. Check your SENTRY_AUTH_TOKEN."
        );
      }

      if (response.status === 404) {
        throw new Error(
          `Sentry API returned 404 for ${path}. Check your SENTRY_ORG_SLUG and project slugs.`
        );
      }

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(
          `Sentry API error ${response.status} on ${path}: ${body}`
        );
      }

      const data = (await response.json()) as T;
      const linkHeader = response.headers.get("Link");
      return { data, linkHeader };
    }

    throw new Error(`Failed after ${retries} retries on ${path}`);
  }

  private parseNextCursor(linkHeader: string | null): string | null {
    if (!linkHeader) return null;

    // Sentry Link header format:
    // <url>; rel="previous"; results="false"; cursor="...",
    // <url>; rel="next"; results="true"; cursor="..."
    const parts = linkHeader.split(",");
    for (const part of parts) {
      const trimmed = part.trim();
      if (
        trimmed.includes('rel="next"') &&
        trimmed.includes('results="true"')
      ) {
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
