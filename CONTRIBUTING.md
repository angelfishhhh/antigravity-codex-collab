# Contributing to antigravity-codex-collab

感谢关注并参与贡献！

## 开发与本地调试流程

1. 克隆仓库到本地：
   ```bash
   git clone https://github.com/angelfishhhh/antigravity-codex-collab.git
   cd antigravity-codex-collab
   ```

2. 部署到本机 Antigravity 插件目录：
   - **Windows (PowerShell)**：
     ```powershell
     powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
     ```
   - **macOS / Linux**：
     ```bash
     bash ./scripts/install.sh
     ```

3. 运行测试与类型检查：
   ```bash
   # 后端测试
   python -m unittest discover -s server/tests -v

   # 前端类型检查与单文件构建
   cd ui && npm ci && npx tsc --noEmit && npm run build
   ```

4. 快速迭代侧边栏 UI：
   - 仅修改 `ui/` 时，执行 `npm run build` 并同步 `ui/dist/index.html` 后，关闭再重新打开 Antigravity 侧边栏 **Codex Console** 即可生效，无需重启 MCP Server。
   - 修改 `server/codex_mcp_server.py` 后，重新运行 `install.ps1` / `install.sh`，并在 Antigravity 的 **MCP Servers** 设置中刷新 `codex-collab_codex-executor`。

## 提交规范

- 请保持 PR 聚焦单一主题，并在提交前确保 `server/tests` 与 `ui` 构建均通过。
- 严禁提交包含本机绝对路径的 `mcp_config.json`、`.venv/`、`node_modules/` 或个人 `.codex/` 配置文件。
