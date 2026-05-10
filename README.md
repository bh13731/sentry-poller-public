# Sentry Poller

Polls the [Sentry](https://sentry.io) API on a schedule, fetches errors and issues from your monitored projects, and writes them into a structured **markdown knowledge base** designed for LLM consumption.

Each issue gets its own markdown file with YAML frontmatter, full stack traces, breadcrumbs, tags, and context — giving an LLM everything it needs to understand and start fixing the bug.

## Why?

LLMs are great at fixing bugs when given the right context. This tool bridges the gap between Sentry (where errors are detected) and your AI-powered development workflow (where they get fixed). Run it on a schedule and your knowledge base stays up to date with the latest production issues.

## Quick Start

```bash
git clone https://github.com/YOUR_USERNAME/sentry-poller.git
cd sentry-poller
npm install
cp .env.example .env
# Edit .env with your Sentry token and org slug
```

### 1. Get your Sentry API token

Create an org-level auth token at **Settings > Auth Tokens** in Sentry with these scopes:
- `event:read`
- `project:read`

### 2. Discover your projects

```bash
npm run discover
```

This lists all your Sentry projects with their slugs and IDs. Pick the ones you want to monitor.

### 3. Configure projects in `projects.json`

Edit [projects.json](projects.json) — a JSON registry of the projects you want to monitor:

```json
{
  "my-api": {
    "slug": "my-api",
    "projectId": "1234567890",
    "repoName": "my-api",
    "repoPath": "~/code/my-api",
    "language": "typescript",
    "sourceRoots": ["src/"]
  }
}
```

`repoPath` supports a leading `~` for the user's home directory. Override the file location via `SENTRY_POLLER_PROJECTS_FILE`.

### 4. Poll

```bash
npm run poll
```

## CLI Options

```bash
npm run poll                          # Poll all configured projects
npm run poll -- --project my-api      # Poll a single project
npm run poll -- --dry-run             # Preview without writing files
npm run poll -- --force               # Re-fetch all issues (ignore state)
npm run poll -- --no-trigger          # Skip auto-fix dispatch
npm run discover                      # List available Sentry projects
```

## Output

```
knowledge-base/
  _index.md              # Auto-generated summary of all issues
  my-api/
    12345678.md          # One file per Sentry issue
    87654321.md
state/
  poll-state.json        # Tracks what's been fetched (dedup)
```

Each issue file contains:

- **YAML frontmatter** — issue ID, project, status, severity, timestamps
- **Stack trace** — full trace with source context lines
- **Breadcrumbs** — console logs, navigation, HTTP requests leading up to the error
- **Tags** — environment, browser, OS, release, etc.
- **Request data** — URL, headers, payload (when available)
- **Related source files** — files from the stack trace that need investigation

## Architecture

```
src/
  index.ts          # CLI entry point
  cli.ts            # Argument parsing helpers (extracted for testability)
  config.ts         # Env vars + reads projects.json at module load
  logger.ts         # Structured logger (text or NDJSON)
  types.ts          # Sentry API + internal TypeScript types
  sentry-client.ts  # HTTP client: auth, pagination, retries, rate limiting
  poller.ts         # Orchestrator: load state -> fetch -> render -> save
  state.ts          # Read/write poll-state.json, dedup logic
  renderer.ts       # Issue + event -> markdown with YAML frontmatter
  run-log.ts        # Append one JSON line per run to state/runs.jsonl
  path-mapper.ts    # Stack trace path -> repo-relative path normalization
  trigger.ts        # Optional: dispatch issues to an external workflow engine
projects.json       # Project registry
```

## Automation

### GitHub Actions (recommended)

A workflow is included at `.github/workflows/poll.yml`. It runs on a schedule, polls Sentry, and commits updated knowledge base files.

To set it up:
1. Add `SENTRY_AUTH_TOKEN` and `SENTRY_ORG_SLUG` as repository secrets
2. Adjust the cron schedule in the workflow file
3. Push to main

### Local cron (macOS launchd)

For local-only setups (e.g. when integrating with a local workflow engine):

```bash
# Create a launchd plist at ~/Library/LaunchAgents/com.sentry-poller.poll.plist
# with StartInterval set to your desired polling frequency (e.g. 7200 for 2 hours)
# and WorkingDirectory pointing to this repo.
```

## Trigger Integration (optional)

The poller can optionally dispatch error-level issues to an external workflow engine for automated fixing. Set `HURLICANE_API_URL` and `HURLICANE_TRIGGER_ENABLED=true` in your `.env`.

The trigger sends a `POST /api/workflows` with the full issue context. You can adapt `src/trigger.ts` to integrate with any CI/CD or agent system.

## Development

```bash
npm test              # Run tests
npm run test:watch    # Watch mode
npm run lint          # ESLint
npm run format        # Prettier
npm run typecheck     # tsc --noEmit
```

## Key Design Decisions

- **Zero runtime dependencies** — only Node.js 22 built-ins (`fetch`, `fs/promises`, `path`). Dev deps only.
- **Idempotent** — re-running the poller only fetches issues that have changed since the last poll.
- **Git-friendly output** — markdown files diff cleanly and can be committed to your repo.
- **LLM-optimized** — each file is self-contained with enough context to start fixing the bug.

## License

MIT
