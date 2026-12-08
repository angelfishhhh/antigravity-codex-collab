---
name: codex-collab
description: Gemini（规划/审阅）与 Codex CLI（异步执行）协同开发与科研流程，联动侧边栏 Codex Console 实时监控与执行档位面板。
---

# Gemini + Codex 协同工作流（V2）

当用户要求按 `codex-collab` 流程推进开发或科研任务时，严格按以下规则执行：

## 0. 职责分层（避免杀鸡用牛刀）
- **Gemini 直接完成**：单文件微调（<30 行）、文档/注释修改、环境排查、快速调研。
- **派发给 Codex**：跨多文件功能开发、复杂算法/模型实现、重构、需要多轮试错的测试或实验脚本。

## 1. 环境准备与无痕隔离
- 检查是否为 Git 仓库：
  - 若是，确保工作区干净或先提交保护快照，创建任务分支 `git checkout -b task/<简短英文名>`。
  - 将 `.collab/` 追加写入 `.git/info/exclude`（**不要修改项目的 `.gitignore`**，避免污染提交历史）。
- 若非 Git 仓库，调用 `start_codex_task` 时显式传 `skip_git_repo_check=True`。
- 确保项目根目录下存在 `.collab/` 目录。

## 2. Plan Gate（规划确认门禁）
- 若 `.collab/SPEC.md` 不存在，先生成总体设计规范（目标、核心公式/架构、输入输出维度、评估指标）。
- 对于跨模块的大需求或高成本科研实验，**先向用户呈现规划摘要并获得确认**，再派发给 Codex；小需求可直接进入第 3 步。
- 撰写 `.collab/TASK_CURRENT.md`，必须明确：
  1. **本轮单一目标**（可独立验证）；
  2. **允许/禁止改动的文件范围**；
  3. **接口签名、张量维度与边界条件**；
  4. **必须运行的验收命令与通过标准**。

## 3. Checkpoint 与异步派发
- 若当前分支已有前序改动，先做一个 `git commit -m "wip: checkpoint before <task>"`，确保本轮 `git diff <base_commit>` 仅包含增量改动。
- 调用 `codex-collab_codex-executor` 的 `start_codex_task`：
  - `working_dir`：项目根目录绝对路径；
  - `task_title`：简短中文标题（用于侧边栏看板）；
  - `sandbox_mode` / `model` / `reasoning_effort` / `speed_tier`：默认留空以遵循用户在侧边栏 **Codex Console** 锁定的执行档位；仅在用户明确要求临时覆盖（例如需要联网装包时 `sandbox_mode="danger-full-access"`）时传入；
  - `prompt`：指示 Codex 阅读 `.collab/SPEC.md` 与 `.collab/TASK_CURRENT.md`，完成实现并运行验收命令，最后将**修改文件列表、执行的命令、真实输出/指标摘要、遗留问题**写入 `.collab/EXEC_REPORT.md`。
- 启动后通过 `poll_codex_task(job_id, wait_seconds=20)` 轻量跟进，直到状态离开 `running`；同时提示用户可在侧边栏 **Codex Console** 实时观察进度、切换后续任务档位或随时中止。

## 4. 增量审阅、会话续接与熔断（严禁轻信汇报）
- Codex 结束后，Gemini 必须独立核查：
  1. 读取 `.collab/EXEC_REPORT.md`；
  2. 执行 `git status` 与 `git diff <base_commit>` 逐行审查逻辑、公式与边界条件；
  3. 必要时亲自运行核心测试命令复核结果真实性。
- **审阅不通过（最多自动重试 3 轮）**：
  - 将精确的问题文件、行号与修复要求写入 `.collab/TASK_CURRENT.md`；
  - 若上一轮返回了 `session_id`，**优先调用 `resume_codex_task(session_id=..., ...)`** 延续上下文修复；无 `session_id` 时才回退 `start_codex_task`。
  - **熔断机制**：同一子任务连续打回达到 **3 轮**仍未通过，立刻停止自动重试，汇总卡点、Diff 现状与建议方案交由用户拍板。

## 5. 实验台账与 Merge Gate
- 若为科研或性能优化任务，将本轮 `commit`、关键超参、核心评估指标与结论追加记录到 `.collab/EXPERIMENTS.md`。
- 向用户输出清晰汇报：本轮改动摘要、真实测试/指标结果、以及一键人工接管命令 `codex resume <session_id>`。
- 询问用户是否合并回主分支（Squash / Merge）或进入下一阶段（用户也可以直接在侧边栏 Codex Console 点击对应按钮）。
