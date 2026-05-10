#!/bin/sh
# Guard script for Claude Code PreToolUse hook.
# Blocks Edit/Write operations when the TARGET FILE's repository is on main/master.
# Exit 0 = allow, exit 2 = block with message on stderr.
#
# The hook receives the tool call as JSON on stdin (Claude Code convention).
# We extract tool_input.file_path and check the git branch of the repo that
# contains that file, rather than the session CWD. This lets cross-repo edits
# (e.g. sentry-poller session editing hurlicane files) work correctly — the
# guard only fires when the file being edited lives in a repo on main.

input="$(cat)"

# Extract file_path from the JSON input. Prefer jq if available; fall back to
# a simple sed/grep that handles the common flat-string case.
if command -v jq >/dev/null 2>&1; then
  file_path="$(printf '%s' "$input" | jq -r '.tool_input.file_path // empty' 2>/dev/null)"
else
  file_path="$(printf '%s' "$input" | sed -n 's/.*"file_path"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n1)"
fi

# If we couldn't find a file_path (unexpected tool shape), fall back to CWD.
if [ -z "$file_path" ]; then
  target_dir="$PWD"
else
  # Use the file's directory if the file exists, otherwise its parent.
  if [ -d "$file_path" ]; then
    target_dir="$file_path"
  else
    target_dir="$(dirname "$file_path")"
  fi
fi

# When writing a new nested path (e.g. repo/new/subdir/file.md), target_dir may
# not exist yet. Walk up to the nearest existing ancestor so `git -C` can still
# resolve the enclosing repo — otherwise an expired path falls through to the
# "not a git repo → allow" branch and silently bypasses the guard.
while [ -n "$target_dir" ] && [ ! -d "$target_dir" ]; do
  parent="$(dirname "$target_dir")"
  if [ "$parent" = "$target_dir" ]; then
    break
  fi
  target_dir="$parent"
done

# Resolve the branch of the repo containing target_dir. If not in a git repo,
# allow the operation (nothing to guard).
branch="$(git -C "$target_dir" rev-parse --abbrev-ref HEAD 2>/dev/null)"
if [ -z "$branch" ]; then
  exit 0
fi

if [ "$branch" = "main" ] || [ "$branch" = "master" ]; then
  repo_root="$(git -C "$target_dir" rev-parse --show-toplevel 2>/dev/null)"
  echo "BLOCKED: $(basename "$repo_root") is on $branch. Create a feature branch first:" >&2
  echo "  git -C $repo_root checkout -b <descriptive-branch-name>" >&2
  exit 2
fi

exit 0
