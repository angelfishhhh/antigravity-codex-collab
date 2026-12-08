<p align="center">
  <img src="./assets/logo.svg" alt="Codex Collab Logo" width="84" height="84" />
</p>

<h1 align="center">antigravity-codex-collab</h1>

<p align="center">
  <strong>English</strong> · <a href="./README.md">简体中文</a> · <a href="./CHANGELOG.md">Changelog (v2.1.0)</a>
</p>

A **Google Antigravity** plugin for dual-agent engineering and scientific research workflows: **Gemini** handles architecture planning, task contracts, and incremental `git diff` reviews, while **OpenAI Codex CLI** runs background coding, refactoring, and verification tasks—paired with a redesigned side-pane **Codex Console** (Antigravity MCP App).

> Reuses your existing **Google AI Pro** and **ChatGPT Plus / Pro** subscriptions directly—no pay-per-token API key and no manual copy-pasting between apps.

---

## Features

- **Packaged Antigravity Plugin**: Bundles `plugin.json`, custom vector logo (`assets/logo.svg`), an async MCP server, a side-pane MCP App UI, and the `codex-collab` Skill into one toggleable unit.
- **Non-Blocking Async Execution**: Manages long-running Codex jobs via `start_codex_task`, `poll_codex_task`, and `cancel_codex_task` with full process-tree cleanup (`taskkill /T /F` on Windows) and stdin prompt piping (eliminating Windows `.cmd` length and escaping bugs).
- **Context-Preserving Review Loop**: Uses `resume_codex_task` (`codex exec resume <session_id>`) when Gemini rejects a diff so Codex fixes issues without cold-starting, guarded by a 3-round circuit breaker and `base_commit` incremental diffs.
- **Redesigned Side-Pane MCP App (`Codex Console`)**:
  - **Native Light & Dark Theming + Instant Startup**: Adapts cleanly to Antigravity host CSS tokens with zero external CDN requests, backed by `mtime`-based server caches, non-blocking `git status`, and race-free startup hydration.
  - **Codex Desktop-Style Control Dock**: Four high-signal spec tiles (Model, Reasoning Effort, Speed, Permissions) plus tactile segmented pill controls auto-synced from `~/.codex/models_cache.json` and `~/.codex/config.toml`, 4 quick presets, and a lock-override toggle persisted in `${PLUGIN_DATA}/settings.json`.
  - **Live Dynamic GPT Account Usage Viewer**: Queries your linked ChatGPT account via a persistent pipelined `codex app-server` client with background pre-warming and SWR caching—dynamically rendering only the real rate-limit windows returned by OpenAI (e.g. weekly window only on Pro/Pro Lite, 5-hour + weekly windows on Plus) plus available free reset credits.
  - **Rich Inspection & Human-in-the-Loop Controls**: Categorized & filterable JSONL event timeline, syntax-colored Git diff preview with `+N / -M` stats, safe Markdown rendering for final reports and `.collab/` docs, one-click `codex resume <session_id>` copy, `toggle-aux-pane` file opening, and flicker-free polling that preserves drafts and scroll position.

---

## Prerequisites

1. **Google Antigravity** (with Plugins & MCP Apps support)
2. **OpenAI Codex CLI**:
   ```bash
   npm install -g @openai/codex
   codex login
   ```
3. **Python >= 3.11** (`uv` recommended) and **Node.js >= 20**

---

## Install & Update

### Windows (PowerShell)

```powershell
git clone https://github.com/angelfishhhh/antigravity-codex-collab.git
cd antigravity-codex-collab
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

### macOS / Linux

```bash
git clone https://github.com/angelfishhhh/antigravity-codex-collab.git
cd antigravity-codex-collab
bash ./scripts/install.sh
```

To update later, run `git pull` followed by the same install script, then refresh `codex-collab_codex-executor` in Antigravity's **MCP Servers** panel.

---

## License

[MIT](./LICENSE)
