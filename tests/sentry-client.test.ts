import { describe, it, expect, vi, afterEach } from "vitest";
import { SentryClient } from "../src/sentry-client.js";

const noSleep = () => Promise.resolve();

describe("SentryClient", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe("listIssues", () => {
    it("yields pages of issues", async () => {
      const page1 = [{ id: "1", title: "Error 1" }];
      const page2 = [{ id: "2", title: "Error 2" }];

      let callCount = 0;
      globalThis.fetch = vi.fn(async () => {
        callCount++;
        if (callCount === 1) {
          return new Response(JSON.stringify(page1), {
            status: 200,
            headers: {
              Link: '<url>; rel="next"; results="true"; cursor="next-cursor"',
            },
          });
        }
        return new Response(JSON.stringify(page2), {
          status: 200,
          headers: {
            Link: '<url>; rel="next"; results="false"; cursor=""',
          },
        });
      }) as typeof fetch;

      const client = new SentryClient("test-token", "test-org");
      const pages: unknown[][] = [];

      for await (const page of client.listIssues("test-project")) {
        pages.push(page);
      }

      expect(pages).toHaveLength(2);
      expect(pages[0]).toEqual(page1);
      expect(pages[1]).toEqual(page2);
    });

    it("forwards cursor to subsequent requests", async () => {
      const fetchSpy = vi.fn(async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes("cursor=next-cursor")) {
          return new Response(JSON.stringify([{ id: "2" }]), { status: 200 });
        }
        return new Response(JSON.stringify([{ id: "1" }]), {
          status: 200,
          headers: {
            Link: '<url>; rel="next"; results="true"; cursor="next-cursor"',
          },
        });
      });
      globalThis.fetch = fetchSpy as typeof fetch;

      const client = new SentryClient("t", "o");
      const ids: string[] = [];
      for await (const page of client.listIssues("p")) {
        for (const issue of page) ids.push(issue.id);
      }
      expect(ids).toEqual(["1", "2"]);
      const secondCall = String(fetchSpy.mock.calls[1][0]);
      expect(secondCall).toContain("cursor=next-cursor");
    });

    it("stops on empty response", async () => {
      globalThis.fetch = vi.fn(async () => {
        return new Response(JSON.stringify([]), { status: 200, headers: {} });
      }) as typeof fetch;

      const client = new SentryClient("test-token", "test-org");
      const pages: unknown[][] = [];

      for await (const page of client.listIssues("test-project")) {
        pages.push(page);
      }

      expect(pages).toHaveLength(0);
    });

    it("sends auth header", async () => {
      globalThis.fetch = vi.fn(async () => {
        return new Response(JSON.stringify([]), { status: 200, headers: {} });
      }) as typeof fetch;

      const client = new SentryClient("my-secret-token", "test-org");
      for await (const _ of client.listIssues("test-project")) {
        // consume
      }

      expect(globalThis.fetch).toHaveBeenCalledWith(
        expect.stringContaining("/organizations/test-org/issues/"),
        expect.objectContaining({
          headers: { Authorization: "Bearer my-secret-token" },
        })
      );
    });
  });

  describe("getLatestEvent", () => {
    it("returns the event data", async () => {
      const eventData = { eventID: "evt-1", title: "Test Error" };
      globalThis.fetch = vi.fn(async () => {
        return new Response(JSON.stringify(eventData), { status: 200, headers: {} });
      }) as typeof fetch;

      const client = new SentryClient("test-token", "test-org");
      const result = await client.getLatestEvent("123");

      expect(result).toEqual(eventData);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        expect.stringContaining("/issues/123/events/latest/"),
        expect.any(Object)
      );
    });
  });

  describe("listProjects", () => {
    it("paginates and concatenates", async () => {
      let callCount = 0;
      globalThis.fetch = vi.fn(async () => {
        callCount++;
        if (callCount === 1) {
          return new Response(JSON.stringify([{ slug: "a" }]), {
            status: 200,
            headers: { Link: '<url>; rel="next"; results="true"; cursor="c2"' },
          });
        }
        return new Response(JSON.stringify([{ slug: "b" }]), { status: 200 });
      }) as typeof fetch;

      const client = new SentryClient("t", "o");
      const projects = await client.listProjects();
      expect(projects.map((p) => p.slug)).toEqual(["a", "b"]);
    });
  });

  describe("error handling", () => {
    it("throws on 401 without retrying", async () => {
      const fetchSpy = vi.fn(async () => new Response("Unauthorized", { status: 401 }));
      globalThis.fetch = fetchSpy as typeof fetch;

      const client = new SentryClient("bad-token", "test-org", { sleep: noSleep });
      await expect(client.getLatestEvent("123")).rejects.toThrow("401 Unauthorized");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("throws on 404 without retrying", async () => {
      const fetchSpy = vi.fn(async () => new Response("Not Found", { status: 404 }));
      globalThis.fetch = fetchSpy as typeof fetch;

      const client = new SentryClient("test-token", "bad-org", { sleep: noSleep });
      await expect(client.getLatestEvent("123")).rejects.toThrow("404");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("throws on a non-retryable 4xx without retrying", async () => {
      const fetchSpy = vi.fn(async () => new Response("Bad Request", { status: 400 }));
      globalThis.fetch = fetchSpy as typeof fetch;

      const client = new SentryClient("t", "o", { sleep: noSleep });
      await expect(client.getLatestEvent("123")).rejects.toThrow(/400/);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("retry behavior", () => {
    it("retries on 429 then succeeds, honoring Retry-After", async () => {
      let calls = 0;
      const fetchSpy = vi.fn(async () => {
        calls++;
        if (calls === 1) {
          return new Response("rate limited", {
            status: 429,
            headers: { "Retry-After": "0" },
          });
        }
        return new Response(JSON.stringify({ id: "1" }), { status: 200 });
      });
      globalThis.fetch = fetchSpy as typeof fetch;

      const sleepSpy = vi.fn(async () => undefined);
      const client = new SentryClient("t", "o", { sleep: sleepSpy });

      const result = await client.getLatestEvent("1");
      expect(result).toEqual({ id: "1" });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(sleepSpy).toHaveBeenCalledTimes(1);
      expect(sleepSpy).toHaveBeenCalledWith(0);

      const metrics = client.getMetrics();
      expect(metrics.rateLimitHits).toBe(1);
      expect(metrics.retriedRequests).toBe(1);
    });

    it("falls back to exponential backoff when Retry-After is absent", async () => {
      let calls = 0;
      globalThis.fetch = vi.fn(async () => {
        calls++;
        if (calls < 3) return new Response("rate limited", { status: 429 });
        return new Response(JSON.stringify({ id: "1" }), { status: 200 });
      }) as typeof fetch;

      const sleepSpy = vi.fn(async () => undefined);
      const client = new SentryClient("t", "o", {
        sleep: sleepSpy,
        baseBackoffMs: 100,
      });

      await client.getLatestEvent("1");
      // Two retries → two sleeps at 100, 200 ms (base * 2^(attempt-1)).
      expect(sleepSpy).toHaveBeenCalledTimes(2);
      expect(sleepSpy.mock.calls.map((c) => c[0])).toEqual([100, 200]);
    });

    it("gives up after exhausting retries on 429", async () => {
      const fetchSpy = vi.fn(async () => new Response("rate limited", { status: 429 }));
      globalThis.fetch = fetchSpy as typeof fetch;

      const client = new SentryClient("t", "o", { sleep: noSleep, maxRetries: 2 });
      await expect(client.getLatestEvent("1")).rejects.toThrow(/Rate limited after 2 retries/);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("retries on 503 then succeeds", async () => {
      let calls = 0;
      globalThis.fetch = vi.fn(async () => {
        calls++;
        if (calls === 1) return new Response("oh no", { status: 503 });
        return new Response(JSON.stringify({ id: "1" }), { status: 200 });
      }) as typeof fetch;

      const client = new SentryClient("t", "o", { sleep: noSleep });
      const result = await client.getLatestEvent("1");
      expect(result).toEqual({ id: "1" });
      expect(client.getMetrics().retriedRequests).toBe(1);
    });

    it("gives up after exhausting retries on 5xx", async () => {
      const fetchSpy = vi.fn(async () => new Response("boom", { status: 502 }));
      globalThis.fetch = fetchSpy as typeof fetch;

      const client = new SentryClient("t", "o", { sleep: noSleep, maxRetries: 2 });
      await expect(client.getLatestEvent("1")).rejects.toThrow(/502 .* after 2 retries/);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("retries on a network error (fetch throws) then succeeds", async () => {
      let calls = 0;
      globalThis.fetch = vi.fn(async () => {
        calls++;
        if (calls === 1) throw new TypeError("ENETUNREACH");
        return new Response(JSON.stringify({ id: "1" }), { status: 200 });
      }) as typeof fetch;

      const client = new SentryClient("t", "o", { sleep: noSleep });
      const result = await client.getLatestEvent("1");
      expect(result).toEqual({ id: "1" });
      expect(client.getMetrics().retriedRequests).toBe(1);
    });

    it("rethrows the last network error with cause attached", async () => {
      const original = new TypeError("ENETUNREACH");
      globalThis.fetch = vi.fn(async () => {
        throw original;
      }) as typeof fetch;

      const client = new SentryClient("t", "o", { sleep: noSleep, maxRetries: 2 });
      await expect(client.getLatestEvent("1")).rejects.toMatchObject({
        message: expect.stringContaining("Network error"),
        cause: original,
      });
    });
  });
});
