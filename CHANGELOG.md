# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0] - 2026-12-08

### Added
- Packaged as an installable Antigravity Plugin (`codex-collab`) with `plugin.json`, `mcp_config.template.json`, and bundled `codex-collab` Skill.
- Asynchronous MCP Server (`mcp>=2.0.0` `MCPServer`) supporting `start_codex_task`, `resume_codex_task`, `poll_codex_task`, `cancel_codex_task`, and `open_codex_console`.
- Side-pane MCP App (`Codex Console`, `ui://codex-collab/console.html`) built with `@modelcontextprotocol/ext-apps` and `vite-plugin-singlefile`:
  - Live JSONL event timeline, changed files list with one-click `toggle-aux-pane` file opening, Git diff viewer, and `.collab/` contract document tabs.
  - Dynamic model & reasoning effort picker synced directly from local `~/.codex/models_cache.json` and `~/.codex/config.toml`.
  - Clean two-tier speed switch (`standard` vs `fast` / `service_tier=priority`) and sandbox policy selector, persisted server-side in `${PLUGIN_DATA}/settings.json`.
  - One-click human-in-the-loop review actions (`Send to Gemini for review`, `Approve & merge`, `Reject & resume Codex`) and process-tree cancellation.
- Cross-platform install/update scripts (`scripts/install.ps1`, `scripts/install.sh`), unit tests, and GitHub Actions CI.
