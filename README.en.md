# antigravity-codex-collab

English | [简体中文](./README.md)

A **Google Antigravity** plugin for dual-agent engineering and scientific research workflows: **Gemini** handles architecture planning, task contracts, and incremental `git diff` reviews, while **OpenAI Codex CLI** runs background coding, refactoring, and verification tasks—paired with an interactive side-pane **Codex Console** (Antigravity MCP App).

> Reuses your existing **Google AI Pro** and **ChatGPT Pro** subscriptions directly—no pay-per-token API key and no manual copy-pasting between apps.

---

## Features

- **Packaged Antigravity Plugin**: Bundles `plugin.json`, an async MCP server, a side-pane MCP App UI, and the `codex-collab` Skill into one toggleable unit.
- **Non-Blocking Async Execution**: Manages long-running Codex jobs via `start_codex_task`, `poll_codex_task`, and `cancel_codex_task` with full process-tree cleanup (`taskkill /T /F` on Windows) and stdin prompt piping (eliminating Windows `.cmd` length and escaping bugs).
- **Context-Preserving Review Loop**: Uses `resume_codex_task` (`codex exec resume <session_id>`) when Gemini rejects a diff so Codex fixes issues without cold-starting, guarded by a 3-round circuit breaker and `base_commit` incremental diffs.
- **Side-Pane MCP App (`Codex Console`)**:
  - Live JSONL event timeline parsed from `codex exec --json`.
  - **Auto-Synced Local Model Catalog**: Reads `~/.codex/models_cache.json` and `~/.codex/config.toml` dynamically so available models and their exact supported reasoning efforts (`low` through `ultra`) always match your Codex installation.
  - **Persisted Execution Controls**: Pick model, reasoning effort, speed (**Standard** / **Fast**), and sandbox mode directly in the sidebar, saved server-side in `${PLUGIN_DATA}/settings.json`.
  - **Human-in-the-Loop Controls**: Click changed files to open them in Antigravity (`toggle-aux-pane`), inspect diffs and `.collab/` docs, stop running jobs, or send approve/reject review actions straight back into chat.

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
