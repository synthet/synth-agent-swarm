---
type: Lessons Learned
title: Lessons Learned — synthet-agent-swarm
description: Agent capability matrix, Windows PATH/MCP-reload gotcha, and review-only safety conventions for the external-CLI orchestrator.
resource: docs/LESSONS_LEARNED.md
tags: [lessons, agent, mcp, codex, antigravity, okf]
timestamp: 2026-06-16T00:00:00Z
okf_version: 0.1
---

# Lessons Learned — synthet-agent-swarm

Distilled from agent session history (Claude Code + Cursor). This MCP server
detects and runs external CLI sub-agents (Codex, Antigravity, Claude) for
**review-only** work.

## Historical capability matrix (superseded)

The table below records an early implementation, not current availability. Claude now executes through `claude -p` or an installed ACP adapter. Use [api.md](api.md) and `swarm_search` for the current six-harness contract. The [2026-10-22 log review](harness-log-review-2026-10-22.md) distinguishes process status, parsed votes, image access and actual agreement.
Detection reported three agents, but they are **not** equally runnable:

| Agent  | Mode      | Runnable | Notes |
|--------|-----------|----------|-------|
| codex  | `exec`    | Yes      | codex-cli (e.g. 0.134.0) |
| antigravity | `prompt`  | Yes      | Antigravity CLI (`agy`) |
| claude | `print`   | **No**   | **detection-only** in v0.1 |

**Why claude is read-only:** in v0.1 the Claude CLI is wired for *detection*
only — it's recognized and version-probed but not driven as an executing
sub-agent. Codex (`exec`) and Antigravity (`prompt`) are the review workhorses. Don't
assume "detected" means "runnable"; check the mode/runnable column.

ACP support for these CLIs is recorded in [acp-harness-matrix.md](acp-harness-matrix.md). v0.1 still runs Codex through `exec` and Antigravity through print mode.

## Windows PATH fix is required for MCP detection
Sub-agent detection over MCP depends on a **Windows PATH fix** so the CLIs are
discoverable from the MCP server's environment. Without it, otherwise-installed
CLIs won't be detected. The fix is live over MCP — after building/installing it,
**reload each project's MCP** (e.g. image-scoring-pipeline has a separate MCP
entry) so every project picks up the same build. A stale MCP process keeps the
old PATH and won't see the agents.

## Review-only safety conventions (Cursor-mined)
- Runs are **review-only**: Codex/Antigravity via MCP `run_subagent` with
  `allowWrites: false`. The orchestrator is for second opinions, not edits.
- Outputs land in the **consumer repo's `.agent-runs/`** (gitignored).
- **Never pass secrets, `secrets.json`, or a full `config.json`** in task
  payloads.
- Integration: Cursor user MCP `synthet-agent-swarm`, or a project `cli-review`
  key.

## Structured output differs by harness (2026-12-06)
Every jev-like tool now sends one strict JSON Schema per request, and the enforcement behind it differs by harness:
- `ant` (`output_config.format`) is the only grammar-constrained path. A short `max_tokens` still truncates mid-object (`stop_reason: max_tokens`), so that is a typed `truncated` failure.
- `claude -p --json-schema` validates after generation and retries through a `StructuredOutput` tool. It works with `--tools ""`. A `success` subtype without `structured_output` is not an answer.
- `codex exec --output-schema` is OpenAI strict mode. It rejects a schema without `additionalProperties: false` with `invalid_json_schema` (exit 1). `-o` writes the final message to a file, which is cleaner than scraping stdout.
- `agy --json-schema` takes a path and returns `structured_output` in its envelope.
- Cursor's `agent` has no schema flag. On Windows, `agent` may resolve to Grok's `agent.exe`, whose help *does* show `--json-schema`; don't trust that help for Cursor.
- In December 2026 Cursor's own updater began pointing `agent` at a merged Cursor and Grok CLI (`grok 2.0.25 [unified]`), signed in with cursor.com. It and the older Cursor CLI both read the prompt from stdin when `-p` has none, and both accept `--mode=ask`. Only the merged one has `--prompt-file`.

Keep schemas index-only (`q0`, `o0`) with every property required. That fits every provider's strict subset and lets the schema cache hit by shape. Validate every reply locally anyway, and fail closed rather than repair.

## Usage
Drive live reviews with `/swarm`: `swarm_search`, then `swarm_run` or `swarm_panel`. The older `/check-subagents`, `/run-codex-review`,
`/run-antigravity-review`, and `/run-subagent-review` commands are compatibility stubs. See backend
[`docs/technical/EXTERNAL_CLI_REVIEWS.md`](https://github.com/synthet/image-scoring-pipeline/blob/main/docs/technical/EXTERNAL_CLI_REVIEWS.md).
