<p align="center">
  <img src="./assets/logo.svg" alt="Codex Collab Logo" width="84" height="84" />
</p>

<h1 align="center">antigravity-codex-collab</h1>

<p align="center">
  <a href="./README.en.md">English</a> · <strong>简体中文</strong> · <a href="./CHANGELOG.md">更新日志 (v2.1.0)</a>
</p>

面向 **Google Antigravity** 的双模型协同开发与科研插件：**Gemini** 负责架构规划、写任务契约与增量 `git diff` 交叉审阅，**OpenAI Codex CLI** 负责后台异步编码、重构与验证测试，内置侧边栏 **Codex Console**（Antigravity MCP App）实时监控、执行档位控制与 GPT 账号用量查看面板。

> 直接复用你现有的 **Google AI Pro** 与 **ChatGPT Plus / Pro** 订阅额度（无需额外按量付费 API Key），彻底告别在两个应用之间来回复制粘贴。

---

## 核心特性

- **原生 Antigravity Plugin 一键打包**：整合 `plugin.json`、专属矢量 Logo（`assets/logo.svg`）、异步 MCP Server、侧边栏 MCP App 与 `codex-collab` Skill，支持在 Customizations 页面一键启停。
- **异步非阻塞执行引擎**：通过 `start_codex_task` / `poll_codex_task` / `cancel_codex_task` 后台管理长耗时任务，避免同步调用超时与孤儿进程（Windows 支持 `taskkill /T /F` 静默清理进程树，通过 stdin 管道传 Prompt 绕过 `.cmd` 参数长度与转义限制）。
- **审阅打回免冷启动（Session Resume）**：通过 `resume_codex_task` 调用 `codex exec resume <session_id>` 续接原上下文修复问题，并内置 3 轮重试熔断与 `base_commit` 增量 Diff 审查。
- **全新侧边栏监控与控制面板（Codex Console）**：
  - **Antigravity 深/浅双主题原生适配**：基于宿主 CSS 变量与零外链内联图标构建，窄侧边栏与宽屏全局视图自适应，打开面板秒级渲染（内存 `mtime` 缓存 + 非阻塞 `git status` + 消除重复首屏 RPC）；
  - **Codex 桌面端风格「执行档位」控制面板**：顶部四维精简摘要卡（**模型 / 思考 / 速度 / 权限**）一眼可读；展开后提供动态同步自 `~/.codex/models_cache.json` 的模型选择、分段胶囊思考强度（`low` ~ `ultra`）、速度档位（**标准** / **⚡ 快速**）、沙盒权限（只读 / 工作区 / 放行）、场景快捷预设与「面板锁定」开关，全部实时持久化至 `${PLUGIN_DATA}/settings.json`；
  - **实时 GPT 账号「用量」查询（零写死、动态适配订阅）**：通过常驻复用 `codex app-server` 并发流水线 + 后台预热（SWR 缓存）直连当前关联的 GPT 账号，按后端真实返回的限额窗口动态展示额度与重置倒计时（如 **Pro / Pro Lite** 仅展示 7 天周期限额，**Plus** 自动展示 5 小时 + 7 天双窗口），并显示官方免费重置次数；
  - **分类高亮事件流与富交互审阅**：自动区分并支持筛选命令 / 文件 / 思考 / 错误事件与 `stderr` 诊断；Git Diff 语法着色与 `+N / -M` 统计；轻量安全 Markdown 渲染 Codex 最终汇报与 `.collab/` 文档；支持一键复制 `codex resume <session_id>`、点击变更文件直接打开源码，以及轮询无闪烁草稿保留。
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
    Pane -- "app-only 状态 / 档位 / 用量 / Diff / 中止" --> MCP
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
├── plugin.json                 # Antigravity 插件清单（含 Logo 与版本声明）
├── assets/logo.svg             # 插件专属矢量 Logo
├── mcp_config.template.json    # MCP 配置模板（由安装脚本生成本机 mcp_config.json）
├── skills/codex-collab/SKILL.md# V2 协同工作流规范
├── server/
│   ├── codex_mcp_server.py     # 异步任务引擎 + 常驻 app-server 用量查询 + MCP App 后端
│   ├── requirements.txt        # Python 依赖（mcp>=2.0.0）
│   └── tests/test_server.py    # 单元测试
├── ui/                         # 侧边栏 Codex Console（@modelcontextprotocol/ext-apps + Vite 单文件打包）
│   ├── index.html              # 入口与首屏内联骨架样式
│   └── src/                    # main.ts / styles.css / icons.ts / renderers.ts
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
