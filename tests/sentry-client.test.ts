import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SentryClient } from "../src/sentry-client.js";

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

    it("stops on empty response", async () => {
      globalThis.fetch = vi.fn(async () => {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: {},
        });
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
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: {},
        });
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
        return new Response(JSON.stringify(eventData), {
          status: 200,
          headers: {},
        });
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

  describe("error handling", () => {
    it("throws on 401", async () => {
      globalThis.fetch = vi.fn(async () => {
        return new Response("Unauthorized", { status: 401 });
      }) as typeof fetch;

      const client = new SentryClient("bad-token", "test-org");
      await expect(client.getLatestEvent("123")).rejects.toThrow(
        "401 Unauthorized"
      );
    });

    it("throws on 404", async () => {
      globalThis.fetch = vi.fn(async () => {
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      const client = new SentryClient("test-token", "bad-org");
      await expect(client.getLatestEvent("123")).rejects.toThrow("404");
    });
  });
});
