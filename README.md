# antigravity-codex-collab

[English](./README.en.md) | 简体中文

面向 **Google Antigravity** 的双模型协同开发与科研插件：**Gemini** 负责架构规划、写任务契约与增量 `git diff` 交叉审阅，**OpenAI Codex CLI** 负责后台异步编码、重构与验证测试，内置侧边栏 **Codex Console**（Antigravity MCP App）实时监控与档位控制面板。

> 直接复用你现有的 **Google AI Pro** 与 **ChatGPT Pro** 订阅额度（无需额外按量付费 API Key），彻底告别在两个应用之间来回复制粘贴。

---

## 核心特性

- **原生 Antigravity Plugin 一键打包**：整合 `plugin.json`、异步 MCP Server、侧边栏 MCP App 与 `codex-collab` Skill，支持在 Customizations 页面一键启停。
- **异步非阻塞执行引擎**：通过 `start_codex_task` / `poll_codex_task` / `cancel_codex_task` 后台管理长耗时任务，避免同步调用超时与孤儿进程（Windows 支持 `taskkill /T /F` 清理进程树，通过 stdin 管道传 Prompt 绕过 `.cmd` 参数长度与转义限制）。
- **审阅打回免冷启动（Session Resume）**：通过 `resume_codex_task` 调用 `codex exec resume <session_id>` 续接原上下文修复问题，并内置 3 轮重试熔断与 `base_commit` 增量 Diff 审查。
- **侧边栏实时监控看板（Codex Console）**：
  - 实时解析 Codex `--json` 事件流，告别“黑盒转圈干等”；
  - **动态同步本机 Codex 模型列表**：自动读取 `~/.codex/models_cache.json` 与 `~/.codex/config.toml`，动态展示本机真实可用模型及其支持的全部思考强度（`low` ~ `ultra`）；
  - **执行档位实时持久化**：支持在侧边栏直接切换执行模型、思考强度、速度档位（**普通** / **快速**）与沙盒权限，持久化保存于插件数据目录；
  - **人机协同交互**：点击变更文件直接在 Antigravity 打开源码，一键中止、通知 Gemini 交叉审阅、通过合并或附带批注打回修复。
- **无痕仓库隔离与科研台账**：自动将 `.collab/` 写入 `.git/info/exclude`（不污染项目 `.gitignore`），科研/性能任务自动维护 `.collab/EXPERIMENTS.md` 实验台账。

---

## 架构概览

```mermaid
flowchart LR
    User["用户 (Antigravity 对话 / 侧边栏)"]
    Gemini["Gemini (规划 / Plan Gate / 增量 Diff 审阅)"]
    Pane["侧边栏 MCP App (Codex Console)"]
    MCP["异步 MCP Server (Python mcp 2.x)"]
    Codex["Codex CLI (codex exec / resume --json)"]
    Repo["工作区仓库 + Git 分支 + .collab/"]

    User <--> Gemini
    User <--> Pane
    Gemini -- "start / poll / resume / cancel" --> MCP
    Pane -- "app-only 轮询状态 / 档位设置 / Diff / 中止" --> MCP
    Pane -- "sendMessage / toggle-aux-pane" --> Gemini
    MCP -- "stdin 传 Prompt / 进程树管理" --> Codex
    Codex -- "JSONL 事件流 + -o 摘要" --> MCP
    Codex <--> Repo
    Gemini -- "git diff & 验收复核" --> Repo
```

---

## 前置依赖

1. **Google Antigravity**（支持 Plugins 与 MCP Apps）
2. **OpenAI Codex CLI**（与 Codex 桌面版共用 `~/.codex/` 登录态与额度）：
   ```bash
   npm install -g @openai/codex
   codex login
   ```
3. **Python >= 3.11**（推荐同时安装 `uv`）与 **Node.js >= 20**

---

## 快速安装与持续更新

### Windows (PowerShell)

```powershell
git clone https://github.com/angelfishhhh/antigravity-codex-collab.git
cd antigravity-codex-collab
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

> 若将 Codex CLI 安装在自定义路径（如 D 盘），可传入 `-CodexBin`：
> ```powershell
> powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 -CodexBin "D:\Tools\codex-cli\node_modules\.bin\codex.cmd"
> ```

### macOS / Linux

```bash
git clone https://github.com/angelfishhhh/antigravity-codex-collab.git
cd antigravity-codex-collab
bash ./scripts/install.sh
```

### 日常拉取更新

```bash
git pull
# Windows:
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
# macOS / Linux:
bash ./scripts/install.sh
```

安装脚本会自动将插件部署到 `~/.gemini/config/plugins/codex-collab/`，构建独立 Python `.venv` 与单文件前端 `ui/dist/index.html`，并生成本机专属的 `mcp_config.json`。更新后在 Antigravity 的 **MCP Servers** 中刷新 `codex-collab_codex-executor` 即可生效。

---

## 使用方式

1. 在 Antigravity 右侧辅助面板 **`+`** 菜单或左侧导航栏中打开 **Codex Console**，按需选择执行模型、思考强度、执行速度（普通 / 快速）和沙盒模式。
2. 在任意项目对话中向 Gemini 发送：
   > “按 `codex-collab` 流程推进，先完成数据预处理与 Baseline 冒烟测试。”
3. 完整闭环会自动运行：
   - **Gemini** 创建任务分支、写入 `.collab/SPEC.md` 与 `.collab/TASK_CURRENT.md`（大任务触发 Plan Gate 确认）；
   - **Gemini** 异步派发任务并自动联动 **Codex Console** 实时展示执行动作与变更文件；
   - **Codex** 完成后，**Gemini** 强制审查增量 `git diff` 与真实测试输出，不合格则通过 `resume_codex_task` 续接修复（最多 3 轮熔断）；
   - 审阅通过后，你可以在侧边栏一键确认合并，或在终端执行 `codex resume <session_id>` 随时接管同一会话。

---

## 仓库目录结构

```text
antigravity-codex-collab/
├── plugin.json                 # Antigravity 插件清单
├── mcp_config.template.json    # MCP 配置模板（由安装脚本生成本机 mcp_config.json）
├── skills/codex-collab/SKILL.md# V2 协同工作流规范
├── server/
│   ├── codex_mcp_server.py     # 异步任务引擎 + Codex CLI 桥接 + MCP App 后端
│   ├── requirements.txt        # Python 依赖（mcp>=2.0.0）
│   └── tests/test_server.py    # 单元测试
├── ui/                         # 侧边栏 Codex Console（@modelcontextprotocol/ext-apps + Vite 单文件打包）
├── scripts/
│   ├── install.ps1             # Windows 一键安装 / 更新脚本
│   └── install.sh              # macOS / Linux 一键安装 / 更新脚本
└── .github/workflows/ci.yml    # GitHub Actions 自动化测试与构建
```

---

## 常见问题

- **Windows 终端提示 `Running as administrator: shared background server disabled`**：不要用管理员权限打开日常终端，切换普通权限终端运行即可。
- **Windows 沙盒启动报 `Access Denied`**：如装过 Microsoft Store 版 PowerShell 7，请改用官方 MSI 版；或在管理员终端运行一次 `codex sandbox setup --elevated --current-user`。
- **任务需要联网装包 / 下载数据集**：在 **Codex Console** 中将沙盒权限切换为 `danger-full-access` 即可。

---

## License

[MIT](./LICENSE)
