# Sentry Poller

Polls the Sentry API on a schedule, fetches errors/issues from monitored projects, and writes them into a markdown knowledge base for LLM consumption.

## Quick Start

```bash
./scripts/setup.sh          # One-time: configure git hooks
npm install                 # Install dependencies
npm run discover            # Discover Sentry project slugs (first time only)
npm run poll                # Poll all projects and generate knowledge base
```

> **Polling is automated.** `.github/workflows/poll.yml` runs the poller on GitHub Actions and commits the result directly to `main`. Don't run `npm run poll` locally unless debugging — local runs generate `knowledge-base/*.md` and `state/poll-state.json` changes that diverge from the canonical copies on `origin/main`. If you do run it locally, `git restore knowledge-base/ state/` and `git clean -f knowledge-base/` afterwards to discard the artifacts.

## Architecture

```
src/
  index.ts          # CLI entry: --dry-run, --project, --force, --discover
  cli.ts            # Argument parsing helpers (extracted for testability)
  config.ts         # Env var loading; reads projects.json at module load
  logger.ts         # Structured logger (text or NDJSON output)
  types.ts          # Sentry API + internal TypeScript interfaces
  sentry-client.ts  # HTTP client: auth, pagination, retries, rate limiting
  poller.ts         # Orchestrator: projects run in parallel via Promise.all
  state.ts          # Read/write poll-state.json, dedup + reconcile logic
  renderer.ts       # Issue + event → markdown with YAML frontmatter
  run-log.ts        # Append one JSON line per run to state/runs.jsonl
  path-mapper.ts    # Stack trace path → repo-relative path normalization
  trigger.ts        # Optional dispatch to external workflow engine
projects.json       # Project registry (slug, projectId, repoPath, sourceRoots)
knowledge-base/     # Generated markdown output (committed)
  _index.md         # Auto-generated summary (level + title + events + last seen)
  {project}/        # One dir per monitored project
    {issue-id}.md   # One file per Sentry issue
state/
  poll-state.json   # Polling state (committed, tracks lastSeen per issue)
  runs.jsonl        # One JSON line per poll run — duration + per-project stats
```

## Project Registry

Source of truth is [projects.json](projects.json). Each entry maps a project key to its Sentry slug, project ID, local repo path, language, and source roots for stack-trace path normalization. `repoPath` supports leading `~` expansion. Override the file location via `SENTRY_POLLER_PROJECTS_FILE`.

## Environment Variables

Managed via `.env` file. See `.env.example` for the full list.

| Variable | Required | Description |
|----------|----------|-------------|
| `SENTRY_AUTH_TOKEN` | Yes | Org-level token with `event:read`, `project:read` scopes |
| `SENTRY_ORG_SLUG` | Yes | Org slug from Sentry URLs (not numeric ID) |
| `SENTRY_POLLER_LOG_FORMAT` | No | `text` (default) or `json` (NDJSON for log shippers) |
| `SENTRY_POLLER_LOG_LEVEL` | No | `info` (default), `warn`, or `error` |

## Testing

```bash
make test           # or: npm test
npm run test:watch  # watch mode
npm run lint        # eslint
npm run typecheck   # tsc --noEmit
```

## Git Workflow (enforced by hooks)

**Never commit or push directly to `main`.** Three layers of protection enforce this:

1. **Claude Code hook** blocks Edit/Write on main (`.claude/settings.json` → `scripts/guard-branch.sh`)
2. **Git pre-commit hook** blocks `git commit` on main (`.githooks/pre-commit`)
3. **Git pre-push hook** blocks `git push` on main (`.githooks/pre-push`)

### Workflow

1. `git checkout -b descriptive-branch-name` — create a branch **before any edits**
2. Make changes, run tests (`make test`)
3. `git add <specific files>` — **never use `git add -A`** (risks committing `.claude/worktrees/`, `.env`, etc.)
4. `git commit` then `git push -u origin <branch>` then `gh pr create`
5. Wait for review/merge

## Key Conventions

- **Zero runtime deps**: Only Node 22 built-in `fetch`, `fs/promises`, `path`. Dev deps only.
- **Secrets**: Never hardcode. Use `.env`. Never commit `.env`.
- **Staging**: Always `git add <specific files>`. Never `git add -A` or `git add .`.
- **Branches**: Always work on a feature branch. Main is protected at 3 levels.
