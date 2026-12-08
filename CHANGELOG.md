# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.1.0] - 2026-12-08

### Added
- **Plugin Brand Logo**: Added vector logo (`assets/logo.svg`) registered in `plugin.json` and synced automatically by both `scripts/install.ps1` and `scripts/install.sh`.
- **Dynamic GPT Account Usage Viewer**: Added App-Only `app_get_account_usage` MCP tool and header **Usage** button backed by `codex app-server --stdio` (`account/read` + `account/rateLimits/read`):
  - Dynamically renders only the active rate-limit windows returned by the linked ChatGPT account (e.g., 7-day weekly window for Pro/Pro Lite without a fake 5-hour bar; 5-hour + 7-day dual windows for Plus), reset countdowns, and official free reset credits.
- **Codex Desktop-Style Execution Control Dock**:
  - Four concise high-signal spec tiles (Model, Reasoning Effort, Speed, Sandbox Permissions) always scannable at a glance.
  - Tactile segmented pill selectors for reasoning effort (auto-synced to the selected model), speed (`standard` / `fast`), sandbox permissions (`read-only` / `workspace-write` / `danger-full-access`), lock-override toggle pill, and 4 quick scenario presets.
- **Rich Console Inspection Experience**:
  - Color-coded & filterable live JSONL event stream (`All`, `Command`, `File`, `Reasoning`, `Error`) with relative timestamps, expandable long entries, and dedicated `stderr` diagnostics card.
  - Syntax-colored unified Git Diff preview with `+N / -M` stats and split filename/directory rows.
  - Lightweight XSS-safe Markdown rendering for Codex final reports and `.collab/` docs with doc-switcher pills, one-click `codex resume <session_id>` copy, and draft/scroll preservation across polling ticks.

### Performance
- **Fast Panel Open**: Added `(mtime_ns, size)` in-memory caching for `console_html`, `~/.codex/config.toml`, and `~/.codex/models_cache.json`, TTL caching for Codex binary lookup and `git status` (offloaded via `asyncio.to_thread`), inline critical boot styles in `ui/index.html`, and 80ms `ontoolresult` deferral to eliminate duplicate startup `app_get_dashboard` RPCs.
- **Fast Usage Queries**: Replaced cold serial subprocess calls with a persistent pipelined `_CodexAppServerClient` (`asyncio.gather` concurrent RPCs), non-blocking background pre-warming on console open, and 90s SWR caching (near-instant cached open, ~2.5–3.5s live refresh).

### Fixed
- Silenced `taskkill` GBK stdout/stderr (`DEVNULL`) in `_kill_process_tree` on Chinese Windows locales to prevent background reader thread `UnicodeDecodeError`.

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
