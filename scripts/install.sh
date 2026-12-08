#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLUGIN_DIR="${1:-$HOME/.gemini/config/plugins/codex-collab}"
CODEX_BIN_OVERRIDE="${CODEX_BIN:-}"

echo "==> Deploying codex-collab plugin to ${PLUGIN_DIR}"
mkdir -p "${PLUGIN_DIR}/assets" "${PLUGIN_DIR}/skills/codex-collab" "${PLUGIN_DIR}/server" "${PLUGIN_DIR}/ui/src"

cp -f "${REPO_ROOT}/plugin.json" "${PLUGIN_DIR}/plugin.json"
if [ -d "${REPO_ROOT}/assets" ]; then
  cp -rf "${REPO_ROOT}/assets/." "${PLUGIN_DIR}/assets/"
fi
cp -f "${REPO_ROOT}/skills/codex-collab/SKILL.md" "${PLUGIN_DIR}/skills/codex-collab/SKILL.md"
cp -f "${REPO_ROOT}/server/codex_mcp_server.py" "${PLUGIN_DIR}/server/codex_mcp_server.py"
cp -f "${REPO_ROOT}/server/requirements.txt" "${PLUGIN_DIR}/server/requirements.txt"

for f in package.json package-lock.json tsconfig.json vite.config.ts index.html; do
  if [ -f "${REPO_ROOT}/ui/${f}" ]; then
    cp -f "${REPO_ROOT}/ui/${f}" "${PLUGIN_DIR}/ui/${f}"
  fi
done
cp -rf "${REPO_ROOT}/ui/src/." "${PLUGIN_DIR}/ui/src/"

VENV_DIR="${PLUGIN_DIR}/server/.venv"
VENV_PY="${VENV_DIR}/bin/python"

if command -v uv >/dev/null 2>&1; then
  echo "==> Using uv to prepare Python environment..."
  [ -x "${VENV_PY}" ] || uv venv "${VENV_DIR}"
  uv pip install --python "${VENV_PY}" -r "${PLUGIN_DIR}/server/requirements.txt"
else
  echo "==> Using python3 to prepare Python environment..."
  [ -x "${VENV_PY}" ] || python3 -m venv "${VENV_DIR}"
  "${VENV_PY}" -m pip install -r "${PLUGIN_DIR}/server/requirements.txt"
fi

echo "==> Building Codex Console single-file UI..."
if [ -f "${PLUGIN_DIR}/ui/package-lock.json" ]; then
  npm --prefix "${PLUGIN_DIR}/ui" ci
else
  npm --prefix "${PLUGIN_DIR}/ui" install
fi
npm --prefix "${PLUGIN_DIR}/ui" run build

"${VENV_PY}" - "${REPO_ROOT}/mcp_config.template.json" "${PLUGIN_DIR}/mcp_config.json" "${VENV_PY}" "${CODEX_BIN_OVERRIDE}" <<'PY'
import json, sys
from pathlib import Path

tpl_path, out_path, py_bin, codex_bin = sys.argv[1:5]
data = json.loads(Path(tpl_path).read_text(encoding="utf-8"))
srv = data["mcpServers"]["codex-executor"]
srv["command"] = py_bin
if codex_bin:
    srv["env"]["CODEX_BIN"] = codex_bin
Path(out_path).write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
PY

echo ""
echo "Done! Plugin installed to: ${PLUGIN_DIR}"
echo "Next steps:"
echo "  1. Ensure OpenAI Codex CLI is installed and logged in: npm install -g @openai/codex && codex login"
echo "  2. In Antigravity, refresh 'codex-collab_codex-executor' under MCP Servers (if updating an existing install)."
echo "  3. Open 'Codex Console' from the side pane '+' menu or left sidebar."
