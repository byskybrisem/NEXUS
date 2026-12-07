# NEXUS roadmap

## Available today

- Claude Code and Codex lifecycle adapters, 3D browser and Obsidian views, authenticated event transport, local quickstart, self-hosting, incremental token summaries.
- Linux CI covers the clean-project install using representative hook payloads; native Windows and physical-device validation remain open.

## Next: Grok Build

- [ ] Implement a native terminal hook adapter using the [official Grok Build hook documentation](https://docs.grok.com/build/features/hooks), including session/turn lifecycle and tool completion.
- [ ] Add an opt-in project-local `.grok/hooks/` installation path with separate credentials and explicit approval; preserve existing hooks.
- [ ] Add Grok as an independent provider in the event schema, graph and UI, with privacy-safe file operations and model identity.
- [ ] Investigate the official OpenTelemetry export for measured usage; never estimate unavailable token counts or reasoning effort.
- [ ] Verify with actual Grok Build sessions, failures, reconnects and multiple agents; publish reproducible fixtures, integration tests and findings.

Access to Grok Build through the Builders program would help validate compatibility and provide actionable developer feedback. This is a proposal, not a claim of current Grok support or endorsement.
