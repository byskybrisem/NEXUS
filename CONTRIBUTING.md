# Contributing to NEXUS

Open an issue with the behavior, reproduction steps and expected result. Do not attach raw prompts, transcripts, source contents, API keys or private project paths. Use a minimal synthetic project.

For code changes, fork and branch, then run `cd nexus && npm ci && node build.mjs --obsidian && npm test && npm run test:e2e`. For installer changes also run `python3 tests/quickstart_smoke.py`. Explain scope, privacy implications and test evidence in the pull request. Keep new provider adapters opt-in; never infer missing model metrics.

Contributions are licensed under MIT.
