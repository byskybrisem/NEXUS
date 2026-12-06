# NEXUS V2 — Cortex-first acceptance criteria

The deployed v0.1 flat dashboard is rejected by the owner; do not merge it as the completed solution. Existing Obsidian/Cortex installation and all application repos must remain unchanged until a replacement passes verification.

## Required product
- Real interactive 3D force-directed graph in the style of the existing Cortex Graph, ideally reuse its renderer as permitted by upstream licensing after reviewing the source and license. Mobile iPhone touch rotate, zoom, pan, select and focus. Full-screen graph first; collapsible overlays, not a page of cards.
- Distinct project, agent, model, subagent, task and file nodes; connections and pulses must come from actual events. Preserve existing vault graph relationships; no invented topology or fake activity. Scope FABRIKATOR, PAYTIME, VAYYMATIK; leave OLVEX alone.
- Persistent event stream, task plan and measured progress (completed / known steps), tool name and action, session status/duration, file edits, command/test results, model and subagent lifecycle. Display unreported fields as unknown.
- Actual input/output/cached token counters attributed to provider/model/session when available, not estimates; no LLM calls for telemetry. Distinguish usage from subscription quota and show unavailable metrics explicitly.
- Direct authenticated transport from runtime to collector and WebSocket to renderer; GitHub is archival, not live transport. Display disconnected/stale status, timestamps, retries, dedupe, and distinguish delayed backlog from live.
- No raw prompts, source contents, credentials, private reasoning, or unfiltered tool output exported. Store only allowlisted metadata; keep ingestion/view credentials separate and never in Git.

## Verified data interfaces, limits
- Claude Code monitoring: https://code.claude.com/docs/en/monitoring-usage — OpenTelemetry metrics/events include actual token usage, tool and subagent telemetry; cloud environment variables and network allowlist matter. Review authenticated export support for the user's personal cloud environment; do not place credentials in shared environment variables or assume an HTTP network secret works for built-in exporter.
- Codex App Server: https://learn.chatgpt.com/docs/app-server — turn/plan/updated, thread/tokenUsage/updated, item lifecycle, diff and tool events available for controlled app-server runtime. This does not imply an external subscription cloud chat exposes its App Server.
- Codex Cloud: https://learn.chatgpt.com/docs/environments/cloud-environments — network allowlist and HTTP secrets. Verify hook and telemetry access in the actual environment; never silently widen access.
- Cortex upstream: https://github.com/LowKI2/cortex-graph
- Current Worker deployment was reported enabled by Cloudflare but external health endpoint was not verified; owner reports unavailable. Investigate reachability before claiming success. V1 PR remains unmerged.

## Release gates
1. Independently verify HTTPS health and unauthorized reads/writes rejected.
2. Real supported tool event observed in renderer while agent task is still running (not after branch merge), measured end-to-end latency.
3. Real provider token event and plan update verified for each supported environment; show explicit unavailable where unsupported.
4. Verify graph interaction and readable overlays on iPhone. Preserve Cortex and existing repository/build workflows.
5. No synthetic production data, no new paid inference service, no extra status prompt. No claim of observing already-running cloud tasks unless a real authorized stream is accessible.
