import type { ProjectConfig } from "./types.js";

// Common prefixes to strip from absolute paths
const STRIP_PREFIXES = [
  /^\/app\//,
  /^\/opt\/render\/project\/src\//,
  /^\/opt\/render\/project\//,
  /^\/home\/\w+\/\w+\//,
  /^\/var\/task\//,
  /^app:\/\/\//,
  /^\.\//,
];

// Patterns that indicate external/library code
const EXTERNAL_PATTERNS = [
  /node_modules\//,
  /site-packages\//,
  /\.venv\//,
  /venv\//,
  /^<frozen /,
  /^<module>/,
  /^internal\//,
  /^node:/,
];

export function mapPath(
  rawPath: string,
  project: ProjectConfig
): { mapped: string; isExternal: boolean } {
  if (!rawPath) return { mapped: rawPath, isExternal: false };

  // Check if this is an external/library frame
  for (const pattern of EXTERNAL_PATTERNS) {
    if (pattern.test(rawPath)) {
      return { mapped: rawPath, isExternal: true };
    }
  }

  let cleaned = rawPath;

  // Strip common absolute prefixes
  for (const prefix of STRIP_PREFIXES) {
    cleaned = cleaned.replace(prefix, "");
  }

  // For the specific project, try to match against source roots
  for (const root of project.sourceRoots) {
    const rootIdx = cleaned.indexOf(root);
    if (rootIdx !== -1) {
      cleaned = cleaned.slice(rootIdx);
      break;
    }
  }

  return { mapped: cleaned, isExternal: false };
}

export function collapseExternalFrames(
  frames: Array<{ filename: string; isExternal: boolean }>,
): string[] {
  const result: string[] = [];
  let externalCount = 0;

  for (const frame of frames) {
    if (frame.isExternal) {
      externalCount++;
    } else {
      if (externalCount > 0) {
        result.push(`[${externalCount} external frame${externalCount > 1 ? "s" : ""}]`);
        externalCount = 0;
      }
      result.push(frame.filename);
    }
  }

  if (externalCount > 0) {
    result.push(`[${externalCount} external frame${externalCount > 1 ? "s" : ""}]`);
  }

  return result;
}
