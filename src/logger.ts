// Tiny zero-dep logger. Emits one line per call.
//
// Format is selected via SENTRY_POLLER_LOG_FORMAT:
//   text (default) — human-readable: "[level] message {key=value...}"
//   json           — NDJSON: {"ts":"...","level":"...","msg":"...","..meta"}
//
// Level filtering via SENTRY_POLLER_LOG_LEVEL (info|warn|error). Default info.

export type LogLevel = "info" | "warn" | "error";

export type LogMeta = Record<string, unknown>;

export interface Logger {
  info(msg: string, meta?: LogMeta): void;
  warn(msg: string, meta?: LogMeta): void;
  error(msg: string, meta?: LogMeta): void;
  child(meta: LogMeta): Logger;
}

export interface LoggerOptions {
  format?: "text" | "json";
  level?: LogLevel;
  // Injection seam — defaults to process.stdout.write / process.stderr.write.
  // Tests pass capture buffers; production code never touches this.
  write?: (line: string, level: LogLevel) => void;
  // Defaults to () => new Date().toISOString(); tests can pin time.
  now?: () => string;
}

const LEVEL_RANK: Record<LogLevel, number> = { info: 0, warn: 1, error: 2 };

function defaultWrite(line: string, level: LogLevel): void {
  const stream = level === "info" ? process.stdout : process.stderr;
  stream.write(line + "\n");
}

function defaultNow(): string {
  return new Date().toISOString();
}

function resolveFormat(): "text" | "json" {
  const env = process.env.SENTRY_POLLER_LOG_FORMAT?.toLowerCase();
  return env === "json" ? "json" : "text";
}

function resolveLevel(): LogLevel {
  const env = process.env.SENTRY_POLLER_LOG_LEVEL?.toLowerCase();
  if (env === "warn" || env === "error") return env;
  return "info";
}

function formatText(level: LogLevel, msg: string, meta: LogMeta | undefined): string {
  if (!meta || Object.keys(meta).length === 0) {
    return `[${level}] ${msg}`;
  }
  const parts = Object.entries(meta).map(([k, v]) => `${k}=${formatValue(v)}`);
  return `[${level}] ${msg} ${parts.join(" ")}`;
}

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return String(v);
  if (typeof v === "string") {
    // Quote when the value contains whitespace so text logs stay parseable.
    return /\s/.test(v) ? JSON.stringify(v) : v;
  }
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

export function createLogger(options: LoggerOptions = {}): Logger {
  // Resolve format/level lazily so the shared `log` instance below picks up
  // SENTRY_POLLER_LOG_FORMAT / SENTRY_POLLER_LOG_LEVEL set by loadEnvFile()
  // *after* this module has loaded. Tests pin both via options and skip env.
  const getFormat: () => "text" | "json" =
    options.format !== undefined ? () => options.format! : resolveFormat;
  const getLevel: () => LogLevel =
    options.level !== undefined ? () => options.level! : resolveLevel;
  const write = options.write ?? defaultWrite;
  const now = options.now ?? defaultNow;

  function emit(level: LogLevel, msg: string, meta: LogMeta | undefined, baseMeta: LogMeta) {
    if (LEVEL_RANK[level] < LEVEL_RANK[getLevel()]) return;
    const merged = meta ? { ...baseMeta, ...meta } : baseMeta;
    const line =
      getFormat() === "json"
        ? JSON.stringify({ ts: now(), level, msg, ...merged })
        : formatText(level, msg, Object.keys(merged).length === 0 ? undefined : merged);
    write(line, level);
  }

  function build(baseMeta: LogMeta): Logger {
    return {
      info(msg, meta) {
        emit("info", msg, meta, baseMeta);
      },
      warn(msg, meta) {
        emit("warn", msg, meta, baseMeta);
      },
      error(msg, meta) {
        emit("error", msg, meta, baseMeta);
      },
      child(extra) {
        return build({ ...baseMeta, ...extra });
      },
    };
  }

  return build({});
}

// A shared default logger for callers that don't need to customize.
export const log: Logger = createLogger();
