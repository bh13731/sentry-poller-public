import { describe, it, expect } from "vitest";
import { mapPath, collapseExternalFrames } from "../src/path-mapper.js";
import type { ProjectConfig } from "../src/types.js";

const tsProject: ProjectConfig = {
  slug: "myapp",
  projectId: "1000000000000001",
  repoName: "myapp",
  repoPath: "/tmp/myapp",
  language: "typescript",
  sourceRoots: ["src/client/", "src/server/", "src/shared/"],
};

const pyProject: ProjectConfig = {
  slug: "myapi",
  projectId: "1000000000000002",
  repoName: "myapi",
  repoPath: "/tmp/myapi",
  language: "python",
  sourceRoots: ["lib/", "routes/", "dashboard_services/"],
};

describe("mapPath", () => {
  it("strips /app/ prefix from TypeScript paths", () => {
    const result = mapPath("/app/src/server/orchestrator/WorkflowManager.ts", tsProject);
    expect(result.mapped).toBe("src/server/orchestrator/WorkflowManager.ts");
    expect(result.isExternal).toBe(false);
  });

  it("strips /opt/render/project/src/ from Python paths", () => {
    const result = mapPath(
      "/opt/render/project/src/lib/sentry.py",
      pyProject
    );
    expect(result.mapped).toBe("lib/sentry.py");
    expect(result.isExternal).toBe(false);
  });

  it("detects node_modules as external", () => {
    const result = mapPath("node_modules/express/lib/router.js", tsProject);
    expect(result.isExternal).toBe(true);
  });

  it("detects site-packages as external", () => {
    const result = mapPath(
      "/usr/lib/python3.11/site-packages/flask/app.py",
      pyProject
    );
    expect(result.isExternal).toBe(true);
  });

  it("detects node: built-ins as external", () => {
    const result = mapPath("node:child_process", tsProject);
    expect(result.isExternal).toBe(true);
  });

  it("strips ./ prefix", () => {
    const result = mapPath("./src/server/index.ts", tsProject);
    expect(result.mapped).toBe("src/server/index.ts");
    expect(result.isExternal).toBe(false);
  });

  it("handles empty path", () => {
    const result = mapPath("", tsProject);
    expect(result.mapped).toBe("");
    expect(result.isExternal).toBe(false);
  });
});

describe("collapseExternalFrames", () => {
  it("collapses consecutive external frames", () => {
    const result = collapseExternalFrames([
      { filename: "app.ts", isExternal: false },
      { filename: "node_modules/a.js", isExternal: true },
      { filename: "node_modules/b.js", isExternal: true },
      { filename: "handler.ts", isExternal: false },
    ]);

    expect(result).toEqual([
      "app.ts",
      "[2 external frames]",
      "handler.ts",
    ]);
  });

  it("handles single external frame", () => {
    const result = collapseExternalFrames([
      { filename: "app.ts", isExternal: false },
      { filename: "node_modules/a.js", isExternal: true },
      { filename: "handler.ts", isExternal: false },
    ]);

    expect(result).toEqual([
      "app.ts",
      "[1 external frame]",
      "handler.ts",
    ]);
  });

  it("handles trailing external frames", () => {
    const result = collapseExternalFrames([
      { filename: "app.ts", isExternal: false },
      { filename: "node_modules/a.js", isExternal: true },
    ]);

    expect(result).toEqual(["app.ts", "[1 external frame]"]);
  });
});
