# NEXUS — AI Agent Mission Control

[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) [![CI](https://github.com/byskybrisem/NEXUS/actions/workflows/nexus-tests.yml/badge.svg)](https://github.com/byskybrisem/NEXUS/actions/workflows/nexus-tests.yml)

**Real-time 3D observability for AI coding agents.** NEXUS visualizes actual agent activity, model usage, file operations, tests, and agent-to-agent interactions as a live 3D operations center.

This standalone edition is based on NEXUS 4.5.2. It includes a browser PWA, an Obsidian plugin, Claude Code and Codex telemetry adapters, and a self-hosted Cloudflare Worker with SQLite Durable Objects. No LLM API calls are required for monitoring.

## Why NEXUS?

AI coding agents increasingly work in parallel, but terminal logs make it difficult to see who is doing what, which model actually ran, and whether tests succeeded. NEXUS turns structured lifecycle events into an interactive 3D mission control center. It is a self-hostable observability tool, not an autonomous coding agent or a model proxy.

**Try the interactive demo:** [NEXUS replay](https://nexus-oss-preview.deneme5dy.workers.dev/?demo=1). The demo uses explicitly labeled synthetic events and does not connect to private projects or collect viewer telemetry. Real installations show only events received from configured agents.

## Features

- Live project graphs, agents and subagents, model and effort indicators, file read/write animations, test events and errors.
- WebSocket streaming to the PWA and Obsidian from the same event store.
- Optional graph synchronization of your own vault and code indexes.
- Authenticated agent messaging via NEXUS Link.
- Privacy-oriented metadata allowlists and filtering; unavailable measurements are not fabricated.

## Quick start — one command

From the Git project you want to monitor, run this in a Linux/macOS terminal (or WSL). Prerequisites: Git, Node.js 22+, npm and Python 3.11+. No Cloudflare account or API key is required for local use.

```bash
git clone https://github.com/byskybrisem/NEXUS.git "$HOME/NEXUS" && python3 "$HOME/NEXUS/nexus/quickstart.py" "$PWD"
```

If NEXUS is already cloned, simply run `python3 "$HOME/NEXUS/nexus/quickstart.py" "$PWD"`. The command installs locked dependencies, builds the web application and Obsidian plugin, generates private keys outside Git, starts a loopback-only Worker on port 8797, installs project-scoped Claude/Codex hooks, and opens the dashboard in your browser. Copy the viewing key printed in the terminal into the dashboard, then restart your agent and approve its new hooks if prompted. Keep the terminal open; Ctrl+C stops the local server. Use `--port 8798` if necessary or `--no-browser` in a headless environment. The default local instance is not reachable from another device; use self-hosting for phone/cloud-agent access.

The installer refuses to replace an existing NEXUS hook setup or modify the private AI-BRAIN workspace. It does not install Claude Code or Codex themselves, change system packages, or grant agent trust automatically. Native Windows is not supported by this shell-based installation path.

## Automatic project indexing

New `quickstart.py` and `connect.py install` installations enable a project-local index by default. The installer scans supported Git-tracked and non-ignored source/document paths; agent session start/end and supported tool completion hooks refresh it. Only changed files are re-parsed using a local metadata cache. Python imports are parsed with AST; common static relative JavaScript/TypeScript imports are matched on a best-effort basis. Dynamic imports, aliases and other language dependency resolution are not supported yet. Graphs are bounded to 4,000 files and 20,000 edges, with additional byte limits. Ignored paths, hidden/credential-like paths, dependencies, build outputs and symlinks are excluded. Only relative filenames and relationships are transmitted to your configured NEXUS server; source text and prompts stay local. No LLM calls. Use `--no-index` to disable automatic indexing. Existing profiles must be reinstalled explicitly to enable it. Each update replaces only the selected project graph, not other projects. Filesystem changes outside agent sessions are picked up at the next qualifying hook or reinstall; this is not a continuous file watcher.

## Architecture

```mermaid
flowchart LR
 A[Claude Code / Codex] -->|Opt-in lifecycle hooks| B[Metadata-only adapter]
 B -->|Authenticated HTTPS| C[Cloudflare Worker / local runtime]
 C --> D[(SQLite Durable Object)]
 D -->|WebSocket| E[3D PWA]
 D -->|WebSocket| F[Obsidian plugin]
 G[Grok Build - planned] -.-> B
```

## Grok Build integration

Grok Build is the next planned provider. Its documented terminal lifecycle hooks make a native adapter feasible. See [integration roadmap](ROADMAP.md). Claude Code and Codex are supported now; Grok Build compatibility is not yet implemented or verified. NEXUS does not require a paid model subscription to monitor existing agents.

## Local development

Requirements: Node.js 22, npm, Python 3.

```bash
cd nexus
npm ci
npm run build
npm test
npm run test:e2e
```

Generate separate random 48-character hexadecimal keys for ingestion and viewing:

```bash
python3 -c "import secrets; print('INGEST_KEY='+secrets.token_hex(24)); print('VIEW_KEY='+secrets.token_hex(24))" > .dev.vars
npm run dev
```

Open http://127.0.0.1:8787 and authenticate with your local VIEW_KEY. Keep both keys private. Never reuse a production key.

## Agent integration

### Quick connection (Linux/macOS, Bash-compatible hook shell)

From the NEXUS repository root, run:

```bash
python3 nexus/connect.py install /path/to/your/project --url https://your-worker.example.com
```

Enter your own server's ingestion key when prompted. The installer adds both Claude Code and Codex hooks to that project, stores the key in a project-specific file outside Git with owner-only permissions, and refuses to overwrite an existing NEXUS installation. For automation, supply the key through the environment variable `NEXUS_CONNECT_KEY`. Restart the agent and approve the generated hooks if prompted. No other project's hooks or credentials are changed. The existing environment-variable approach below remains available.

### Manual connection

Set NEXUS_DIR to the absolute path of this repository. Review the opt-in hook templates under [examples/](examples/) before enabling them. No hooks are automatically enabled by cloning this repository. From the repository root, run `python3 nexus/bootstrap.py apply /path/to/your/project` only on a project you own and wish to monitor. Review the generated Claude and Codex hook configuration and approve hooks manually when required. Set NEXUS_INGEST_KEY and NEXUS_INGEST_URL (default http://127.0.0.1:8787/api/events) in the agent environment. The telemetry client accepts explicit HTTPS endpoints or loopback HTTP. Link clients use NEXUS_LINK_URL and their own NEXUS_LINK_KEY. Optional graph sync reads a vault you choose via --vault; graph metadata includes filenames and relationships, so review its output before sending.

## Obsidian

Run `cd nexus && npm ci && node build.mjs --obsidian` from the repository root. Follow [plugin installation](nexus/obsidian/INSTALL.md). Configure your own WebSocket URL in the plugin settings before connecting to a deployed server. Viewing keys and the chosen endpoint are held in session memory. Do not use an unrelated server.

## Self-hosting

Use your own Cloudflare account and a new Worker name, configured in nexus/wrangler.toml. From nexus/, use `npx wrangler secret put INGEST_KEY` and `npx wrangler secret put VIEW_KEY` to set separate credentials, then `npm run build && npx wrangler deploy`. Optional Link keys and GitHub webhook secrets must also be independently configured. Do not deploy against an existing Worker without reviewing migrations. Use your own HTTPS endpoint for the agents and its wss://host/native endpoint for Obsidian.

## Privacy and scope

The private workspace, existing production deployment, original project notes, activity logs, pre-approved private hook settings, screenshots and generated binaries are not part of this release. The repository is a source-only standalone edition. Some original labels and Turkish developer documentation are retained. Personal project integrations are not automatically installed. See [technical overview](nexus/README.md), [NEXUS Link](nexus/LINK.md), and [LICENSE](LICENSE).

CI verifies builds, unit tests, Worker integration, and a clean-project installation. [Verified baseline: 202 automated tests passed, one private-vault test skipped, plus quickstart smoke](https://github.com/byskybrisem/NEXUS/actions/runs/47729111584). Automated hook fixtures are not a substitute for testing actual third-party agent sessions.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and [ROADMAP.md](ROADMAP.md). MIT licensed; independent project, not affiliated with any model provider.
