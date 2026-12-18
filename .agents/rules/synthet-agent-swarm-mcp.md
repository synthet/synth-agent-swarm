---
paths: ["agent-orchestrator/**"]
---

# synthet-agent-swarm package

When changing [agent-orchestrator/](../../agent-orchestrator/):

- Keep **review-only** defaults: `allowWrites: false`, Codex `read-only` sandbox, no bypass flags.
- Do not use `shell: true` in `commandRunner` without documented justification.
- MCP tools use the `swarm_` prefix: `swarm_search`, `swarm_run`, `swarm_sessions`, `swarm_panel`, `swarm_decide`, `swarm_choice`, `swarm_score`, `swarm_noul`, `swarm_system_one`, `swarm_structured`. Update [docs/api.md](../../docs/api.md) and [`.claude/skills/subagent-review/references/mcp-tools.md`](../skills/subagent-review/references/mcp-tools.md) if schemas change.
- Run `npm run build` and `npm test` before finishing.
- After MCP surface changes, remind user to reload MCP in Cursor.

## Cursor UX files

If tool names or parameters change, update in sync:

- `.cursor/skills/subagent-review/SKILL.md`
- `.cursor/commands/*.md`
- `.cursor/agents/*.md`
- [AGENTS.md](../../AGENTS.md)
