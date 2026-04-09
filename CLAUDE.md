# Sentry Poller

Polls the Sentry API on a schedule, fetches errors/issues from monitored projects, and writes them into a markdown knowledge base for LLM consumption.

## Quick Start

```bash
npm install                 # Install dependencies
npm run discover            # Discover Sentry project slugs (first time only)
npm run poll                # Poll all projects and generate knowledge base
```

## Architecture

```
src/
  index.ts          # CLI entry: --dry-run, --project, --force, --discover
  config.ts         # Env var loading + project registry
  types.ts          # Sentry API + internal TypeScript interfaces
  sentry-client.ts  # HTTP client: auth, pagination, rate limiting
  poller.ts         # Orchestrator: load state -> fetch -> render -> save
  state.ts          # Read/write poll-state.json, dedup logic
  renderer.ts       # Issue + event -> markdown with YAML frontmatter
  path-mapper.ts    # Stack trace path -> repo-relative path normalization
  trigger.ts        # Optional dispatch to external workflow engine
knowledge-base/     # Generated markdown output (committed)
  _index.md         # Auto-generated summary
  {project}/        # One dir per monitored project
    {issue-id}.md   # One file per Sentry issue
state/
  poll-state.json   # Polling state (committed, tracks lastSeen per issue)
```

## Environment Variables

Managed via `.env` file. See `.env.example` for the full list.

| Variable | Required | Description |
|----------|----------|-------------|
| `SENTRY_AUTH_TOKEN` | Yes | Org-level token with `event:read`, `project:read` scopes |
| `SENTRY_ORG_SLUG` | Yes | Org slug from Sentry URLs (not numeric ID) |

## Testing

```bash
npm test            # or: make test
npm run test:watch  # watch mode
```

## Key Conventions

- **Zero runtime deps**: Only Node 22 built-in `fetch`, `fs/promises`, `path`. Dev deps only.
- **Secrets**: Never hardcode. Use `.env`. Never commit `.env`.
