import argparse
import asyncio
import json
import os
import shutil
import subprocess
import time
import tomllib
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from mcp.server.mcpserver import MCPServer
from mcp.types import CallToolResult, TextContent

APP_URI = "ui://codex-collab/console.html"

# 对话内联视图（用于 start/resume 等带必填参数的工具）
INLINE_META = {"ui": {"resourceUri": APP_URI}}

# 侧边栏 aux_pane + 左侧全局导航 global 入口（仅挂在无必填参数的 open_codex_console 上）
PANE_META = {
    "ui": {"resourceUri": APP_URI},
    "com.google.antigravity/ui": {
        "entrypoints": [
            {"type": "aux_pane", "title": "Codex Console"},
            {"type": "global", "title": "Codex Console"},
        ]
    },
}

# 仅侧边栏 UI 可调用，对 Gemini 模型隐藏（零 token 消耗）
APP_ONLY_META = {"ui": {"visibility": ["app"]}}

mcp = MCPServer("codex-executor")


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--data-dir", default="")
    args, _ = parser.parse_known_args()
    return args


_CLI_ARGS = _parse_args()
DATA_DIR = Path(
    _CLI_ARGS.data_dir
    or os.environ.get("CODEX_COLLAB_DATA_DIR")
    or (Path.home() / ".gemini" / "config" / "plugins" / "codex-collab" / ".data")
)
JOBS_DIR = DATA_DIR / "jobs"
JOBS_DIR.mkdir(parents=True, exist_ok=True)
SETTINGS_FILE = DATA_DIR / "settings.json"

HTML_PATH = Path(
    os.environ.get("CODEX_COLLAB_APP_HTML")
    or (Path(__file__).resolve().parent.parent / "ui" / "dist" / "index.html")
)

DEFAULT_SETTINGS: dict[str, Any] = {
    "model": "",                   # 空字符串 = 跟随 ~/.codex/config.toml 默认模型
    "reasoning_effort": "",        # "" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"
    "speed_tier": "standard",      # "standard" (普通) | "fast" (快速 -> service_tier=priority)
    "sandbox_mode": "workspace-write",
    "lock_overrides": True,        # True: 侧边栏设置优先覆盖 Gemini 传参；False: 仅作默认值
}


def _normalize_speed_tier(val: Any) -> str:
    s = str(val or "").strip().lower()
    if s in ("fast", "priority"):
        return "fast"
    return "standard"


def _load_settings() -> dict[str, Any]:
    cfg = dict(DEFAULT_SETTINGS)
    if SETTINGS_FILE.exists():
        try:
            saved = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                cfg.update({k: saved[k] for k in DEFAULT_SETTINGS if k in saved})
        except Exception:
            pass
    cfg["speed_tier"] = _normalize_speed_tier(cfg.get("speed_tier"))
    return cfg


def _save_settings(updates: dict[str, Any]) -> dict[str, Any]:
    cfg = _load_settings()
    for k in DEFAULT_SETTINGS:
        if k in updates and updates[k] is not None:
            cfg[k] = _normalize_speed_tier(updates[k]) if k == "speed_tier" else updates[k]
    SETTINGS_FILE.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
    return cfg


def _read_codex_cli_defaults() -> dict[str, str]:
    """读取用户本地 ~/.codex/config.toml 中的默认配置，便于侧边栏展示。"""
    p = Path.home() / ".codex" / "config.toml"
    if not p.exists():
        return {"model": "(CLI 默认)", "reasoning_effort": "(CLI 默认)", "speed_tier": "standard"}
    try:
        data = tomllib.loads(p.read_text(encoding="utf-8"))
        raw_tier = str(data.get("service_tier") or "").strip().lower()
        return {
            "model": str(data.get("model") or "(CLI 默认)"),
            "reasoning_effort": str(data.get("model_reasoning_effort") or "(CLI 默认)"),
            "speed_tier": "fast" if raw_tier in ("priority", "fast") else "standard",
        }
    except Exception:
        return {"model": "(CLI 默认)", "reasoning_effort": "(CLI 默认)", "speed_tier": "standard"}


def _read_codex_model_catalog() -> list[dict[str, Any]]:
    """直接读取本地 ~/.codex/models_cache.json，保证模型列表与本机 Codex 完全一致。"""
    cache_path = Path.home() / ".codex" / "models_cache.json"
    if not cache_path.exists():
        return []
    try:
        raw = json.loads(cache_path.read_text(encoding="utf-8"))
        models = raw.get("models") if isinstance(raw, dict) else []
        if not isinstance(models, list):
            return []

        default_slug = _read_codex_cli_defaults().get("model", "")
        visible = []
        for m in models:
            if not isinstance(m, dict):
                continue
            slug = str(m.get("slug") or "").strip()
            if not slug:
                continue
            if m.get("visibility") != "list" and slug != default_slug:
                continue
            efforts = [
                {
                    "effort": str(e.get("effort") or ""),
                    "description": str(e.get("description") or ""),
                }
                for e in (m.get("supported_reasoning_levels") or [])
                if isinstance(e, dict) and e.get("effort")
            ]
            tiers = m.get("service_tiers") or []
            fast_desc = ""
            for t in tiers:
                if isinstance(t, dict) and t.get("id") in ("priority", "fast"):
                    fast_desc = str(t.get("description") or "2x speed")
                    break
            visible.append(
                {
                    "slug": slug,
                    "display_name": str(m.get("display_name") or slug),
                    "description": str(m.get("description") or ""),
                    "priority": int(m.get("priority") or 999),
                    "default_reasoning_level": str(m.get("default_reasoning_level") or "medium"),
                    "supported_reasoning_levels": efforts,
                    "supports_fast": bool(fast_desc),
                    "fast_description": fast_desc,
                }
            )
        visible.sort(key=lambda item: item["priority"])
        return visible
    except Exception:
        return []


def _find_codex_bin() -> str | None:
    """在 PATH 与常见 Windows 安装路径中查找 codex 可执行文件。"""
    override = os.environ.get("CODEX_BIN", "").strip()
    if override and Path(override).exists():
        return override

    for name in ("codex.exe", "codex.cmd", "codex"):
        found = shutil.which(name)
        if found:
            return found

    home = Path.home()
    appdata = Path(os.environ.get("APPDATA", home / "AppData" / "Roaming"))
    local_appdata = Path(os.environ.get("LOCALAPPDATA", home / "AppData" / "Local"))
    candidates = [
        appdata / "npm" / "codex.cmd",
        local_appdata / "Programs" / "OpenAI" / "Codex" / "bin" / "codex.exe",
        home / ".local" / "bin" / "codex.exe",
    ]
    for cand in candidates:
        if cand.exists():
            return str(cand)
    return None


def _resolve_exec_options(
    model: str,
    reasoning_effort: str,
    speed_tier: str,
    sandbox_mode: str,
) -> tuple[str, str, str, str]:
    """合并侧边栏持久化设置与工具入参。"""
    ui_cfg = _load_settings()
    if ui_cfg.get("lock_overrides", True):
        eff_model = ui_cfg["model"] or model
        eff_effort = ui_cfg["reasoning_effort"] or reasoning_effort
        eff_speed = _normalize_speed_tier(ui_cfg["speed_tier"] or speed_tier)
        eff_sandbox = ui_cfg["sandbox_mode"] or sandbox_mode or "workspace-write"
    else:
        eff_model = model or ui_cfg["model"]
        eff_effort = reasoning_effort or ui_cfg["reasoning_effort"]
        eff_speed = _normalize_speed_tier(speed_tier or ui_cfg["speed_tier"])
        eff_sandbox = sandbox_mode or ui_cfg["sandbox_mode"] or "workspace-write"
    return eff_model, eff_effort, eff_speed, eff_sandbox


@dataclass
class CodexJob:
    job_id: str
    title: str
    working_dir: str
    mode: str  # "exec" | "resume"
    sandbox_mode: str
    model: str
    reasoning_effort: str
    speed_tier: str
    base_commit: str
    log_path: str
    last_msg_path: str
    status: str = "running"  # running | succeeded | failed | cancelled | timeout
    created_at: float = field(default_factory=time.time)
    finished_at: float | None = None
    exit_code: int | None = None
    session_id: str = ""
    pid: int | None = None
    events: list[dict[str, Any]] = field(default_factory=list)
    stderr_tail: list[str] = field(default_factory=list)
    error: str = ""

    def to_summary(self) -> dict[str, Any]:
        now = self.finished_at or time.time()
        return {
            "job_id": self.job_id,
            "title": self.title,
            "working_dir": self.working_dir,
            "mode": self.mode,
            "sandbox_mode": self.sandbox_mode,
            "model": self.model or "(default)",
            "reasoning_effort": self.reasoning_effort or "(default)",
            "speed_tier": self.speed_tier or "standard",
            "base_commit": self.base_commit,
            "status": self.status,
            "elapsed_sec": round(now - self.created_at, 1),
            "exit_code": self.exit_code,
            "session_id": self.session_id,
            "pid": self.pid,
            "event_count": len(self.events),
            "log_path": self.log_path,
            "last_msg_path": self.last_msg_path,
            "error": self.error,
        }


JOBS: dict[str, CodexJob] = {}
PROCS: dict[str, asyncio.subprocess.Process] = {}
TASKS: dict[str, asyncio.Task[Any]] = {}
LAST_ACTIVE_JOB_ID: str = ""
LAST_WORKING_DIR: str = ""


def _run_git(cwd: str, args: list[str], timeout: int = 10) -> tuple[int, str]:
    try:
        res = subprocess.run(
            ["git", *args],
            cwd=cwd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
        return res.returncode, (res.stdout or res.stderr or "").strip()
    except Exception as exc:
        return 1, str(exc)


def _get_head_commit(cwd: str) -> str:
    code, out = _run_git(cwd, ["rev-parse", "--short", "HEAD"])
    return out if code == 0 else ""


def _kill_process_tree(pid: int | None) -> None:
    if not pid:
        return
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/T", "/F", "/PID", str(pid)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    else:
        try:
            os.kill(pid, 15)
        except ProcessLookupError:
            pass


def _extract_session_id(obj: dict[str, Any]) -> str:
    for key in ("thread_id", "session_id", "conversation_id"):
        val = obj.get(key)
        if isinstance(val, str) and val:
            return val
    for nested_key in ("thread", "session", "data", "item"):
        nested = obj.get(nested_key)
        if isinstance(nested, dict):
            found = _extract_session_id(nested)
            if found:
                return found
    return ""


def _summarize_json_event(obj: dict[str, Any]) -> dict[str, Any]:
    evt_type = str(obj.get("type") or obj.get("event") or "event")
    item = obj.get("item") if isinstance(obj.get("item"), dict) else {}
    text = ""
    if "message" in obj and isinstance(obj["message"], str):
        text = obj["message"]
    elif "text" in item and isinstance(item["text"], str):
        text = item["text"]
    elif "command" in item:
        text = f"$ {item['command']}"
    elif "path" in item:
        text = f"file: {item['path']}"
    else:
        text = json.dumps(obj, ensure_ascii=False)[:240]
    return {
        "ts": round(time.time(), 1),
        "type": evt_type,
        "text": text[:300],
    }


def _persist_job_meta(job: CodexJob) -> None:
    meta_file = JOBS_DIR / f"{job.job_id}.meta.json"
    try:
        meta_file.write_text(
            json.dumps(job.to_summary(), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    except Exception:
        pass


def _build_codex_cmd(
    codex_bin: str,
    mode: str,
    session_id: str,
    sandbox_mode: str,
    model: str,
    reasoning_effort: str,
    speed_tier: str,
    skip_git_repo_check: bool,
    last_msg_path: str,
) -> list[str]:
    # Windows 下若为 .cmd/.bat 包装脚本，需通过 cmd.exe /d /s /c 拉起以避免 WinError 193
    if os.name == "nt" and codex_bin.lower().endswith((".cmd", ".bat")):
        cmd = ["cmd.exe", "/d", "/s", "/c", codex_bin, "exec"]
    else:
        cmd = [codex_bin, "exec"]

    if mode == "resume":
        cmd.append("resume")

    # 严格匹配 codex-cli 0.174+ 参数规范（替代已废弃的 --full-auto）
    if sandbox_mode == "danger-full-access":
        cmd.append("--dangerously-bypass-approvals-and-sandbox")
    elif mode == "resume":
        cmd.extend(["-c", f"sandbox_mode={sandbox_mode}", "-c", "approval_policy=never"])
    else:
        cmd.extend(["--sandbox", sandbox_mode, "-c", "approval_policy=never"])

    cmd.extend(["--json", "--output-last-message", last_msg_path])

    if model:
        cmd.extend(["-m", model])
    if reasoning_effort:
        cmd.extend(["-c", f"model_reasoning_effort={reasoning_effort}"])
    if _normalize_speed_tier(speed_tier) == "fast":
        # Codex 0.174+ 中 Fast 模式对应 service_tier="priority" + fast_mode=true
        cmd.extend(["-c", "service_tier=priority", "--enable", "fast_mode"])
    else:
        # 显式关闭 fast_mode，确保即便 ~/.codex/config.toml 默认开了 priority 也能回落普通速度
        cmd.extend(["--disable", "fast_mode"])
    if skip_git_repo_check:
        cmd.append("--skip-git-repo-check")

    # 通过 "-" 从 stdin 读取完整 Prompt，规避 Windows .cmd 参数长度与转义问题
    if mode == "resume":
        cmd.extend([session_id, "-"])
    else:
        cmd.append("-")
    return cmd


async def _consume_stream(
    stream: asyncio.StreamReader | None,
    job: CodexJob,
    log_fp: Any,
    is_stderr: bool,
) -> None:
    if stream is None:
        return
    while True:
        raw = await stream.readline()
        if not raw:
            break
        line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
        if not line:
            continue
        log_fp.write(line + "\n")
        log_fp.flush()

        stripped = line.lstrip()
        if stripped.startswith("{") and stripped.endswith("}"):
            try:
                obj = json.loads(stripped)
                if isinstance(obj, dict):
                    sid = _extract_session_id(obj)
                    if sid and not job.session_id:
                        job.session_id = sid
                    job.events.append(_summarize_json_event(obj))
                    if len(job.events) > 300:
                        job.events = job.events[-300:]
                    continue
            except json.JSONDecodeError:
                pass

        if is_stderr:
            job.stderr_tail.append(line[:400])
            if len(job.stderr_tail) > 80:
                job.stderr_tail = job.stderr_tail[-80:]
        else:
            job.events.append({"ts": round(time.time(), 1), "type": "stdout", "text": line[:300]})


async def _run_job_background(job: CodexJob, cmd: list[str], prompt: str, timeout_seconds: int) -> None:
    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"

    with open(job.log_path, "w", encoding="utf-8") as log_fp:
        try:
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                cwd=job.working_dir,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                env=env,
            )
            PROCS[job.job_id] = proc
            job.pid = proc.pid
            _persist_job_meta(job)

            if proc.stdin:
                proc.stdin.write(prompt.encode("utf-8"))
                await proc.stdin.drain()
                proc.stdin.close()

            readers = asyncio.gather(
                _consume_stream(proc.stdout, job, log_fp, is_stderr=False),
                _consume_stream(proc.stderr, job, log_fp, is_stderr=True),
            )
            try:
                await asyncio.wait_for(asyncio.gather(readers, proc.wait()), timeout=timeout_seconds)
            except asyncio.TimeoutError:
                job.status = "timeout"
                job.error = f"Exceeded timeout of {timeout_seconds}s"
                _kill_process_tree(proc.pid)
            else:
                job.exit_code = proc.returncode
                if job.status != "cancelled":
                    job.status = "succeeded" if proc.returncode == 0 else "failed"
        except Exception as exc:
            job.status = "failed"
            job.error = str(exc)
        finally:
            job.finished_at = time.time()
            PROCS.pop(job.job_id, None)
            _persist_job_meta(job)


def _read_last_message(job: CodexJob, max_chars: int = 8000) -> str:
    p = Path(job.last_msg_path)
    if p.exists():
        text = p.read_text(encoding="utf-8", errors="replace").strip()
        if len(text) > max_chars:
            return "...(截断)...\n" + text[-max_chars:]
        return text
    return ""


def _read_collab_docs(working_dir: str) -> dict[str, str]:
    docs: dict[str, str] = {}
    if not working_dir:
        return docs
    collab = Path(working_dir) / ".collab"
    for name in ("SPEC.md", "TASK_CURRENT.md", "EXEC_REPORT.md", "EXPERIMENTS.md"):
        p = collab / name
        if p.exists():
            content = p.read_text(encoding="utf-8", errors="replace")
            docs[name] = content[:16000]
    return docs


def _get_changed_files(working_dir: str) -> list[dict[str, str]]:
    if not working_dir:
        return []
    code, out = _run_git(working_dir, ["status", "--short"])
    if code != 0 or not out:
        return []
    files = []
    for line in out.splitlines():
        if len(line) >= 4:
            status = line[:2].strip()
            rel = line[3:].strip().strip('"')
            abs_path = str((Path(working_dir) / rel).resolve())
            files.append({"status": status, "path": rel, "abs_path": abs_path})
    return files


def _build_dashboard_payload(job_id: str = "", working_dir: str = "") -> dict[str, Any]:
    target_id = job_id or LAST_ACTIVE_JOB_ID
    active_job = JOBS.get(target_id)
    wdir = working_dir or (active_job.working_dir if active_job else LAST_WORKING_DIR)
    sorted_jobs = sorted(JOBS.values(), key=lambda j: j.created_at, reverse=True)[:20]

    return {
        "active_job": active_job.to_summary() if active_job else None,
        "events": active_job.events[-60:] if active_job else [],
        "stderr_tail": active_job.stderr_tail[-20:] if active_job else [],
        "last_message": _read_last_message(active_job, 6000) if active_job else "",
        "jobs": [j.to_summary() for j in sorted_jobs],
        "working_dir": wdir,
        "changed_files": _get_changed_files(wdir),
        "collab_docs": _read_collab_docs(wdir),
        "settings": _load_settings(),
        "codex_defaults": _read_codex_cli_defaults(),
        "model_catalog": _read_codex_model_catalog(),
        "codex_bin": _find_codex_bin() or "",
    }


def _make_panel_result(summary_text: str, payload: dict[str, Any]) -> CallToolResult:
    return CallToolResult(
        content=[TextContent(type="text", text=summary_text)],
        structured_content=payload,
    )


# ==================== Model 可见工具 ====================


@mcp.tool(name="open_codex_console", title="Codex Console", meta=PANE_META)
async def open_codex_console(working_dir: str = "", job_id: str = "") -> CallToolResult:
    """打开或刷新侧边栏 Codex Console 实时监控与执行档位面板。"""
    global LAST_WORKING_DIR
    if working_dir:
        LAST_WORKING_DIR = working_dir
    payload = _build_dashboard_payload(job_id=job_id, working_dir=working_dir)
    active = payload["active_job"]
    text = (
        f"Codex Console 已就绪。当前任务: {active['job_id']} ({active['status']})"
        if active
        else "Codex Console 已打开（当前暂无运行中的 Codex 任务）。"
    )
    return _make_panel_result(text, payload)


@mcp.tool(name="start_codex_task", title="Start Codex Task", meta=INLINE_META)
async def start_codex_task(
    prompt: str,
    working_dir: str,
    task_title: str = "",
    sandbox_mode: str = "",
    model: str = "",
    reasoning_effort: str = "",
    speed_tier: str = "",
    skip_git_repo_check: bool = False,
    timeout_seconds: int = 1800,
) -> CallToolResult:
    """
    异步启动本地 Codex CLI 执行编码或实验任务，立即返回 job_id 并自动更新侧边栏监控面板。

    Args:
        prompt: 完整任务指令（通过 stdin 传入，支持多行与中文；建议配合 .collab/TASK_CURRENT.md）。
        working_dir: 项目根目录的绝对路径。
        task_title: 在侧边栏看板显示的简短任务标题。
        sandbox_mode: 沙盒权限：workspace-write | read-only | danger-full-access（留空遵循侧边栏面板设置）。
        model: 可选模型名覆盖，留空遵循侧边栏面板或 ~/.codex/config.toml 默认值。
        reasoning_effort: 可选思考强度：low | medium | high | xhigh | max | ultra。
        speed_tier: 可选速度档位：standard（普通）| fast（快速）。
        skip_git_repo_check: 非 Git 目录执行时设为 True。
        timeout_seconds: 最大运行时长（秒），默认 1800。
    """
    global LAST_ACTIVE_JOB_ID, LAST_WORKING_DIR
    codex_bin = _find_codex_bin()
    if not codex_bin:
        return _make_panel_result(
            "ERROR: 未找到 codex 命令，请先执行 `npm install -g @openai/codex` 并 `codex login`。",
            _build_dashboard_payload(working_dir=working_dir),
        )

    cwd = Path(working_dir)
    if not cwd.exists():
        return _make_panel_result(
            f"ERROR: 工作目录不存在: {working_dir}",
            _build_dashboard_payload(),
        )

    eff_model, eff_effort, eff_speed, eff_sandbox = _resolve_exec_options(
        model=model,
        reasoning_effort=reasoning_effort,
        speed_tier=speed_tier,
        sandbox_mode=sandbox_mode,
    )

    job_id = f"job-{uuid.uuid4().hex[:8]}"
    base_commit = _get_head_commit(str(cwd))
    log_path = str(JOBS_DIR / f"{job_id}.jsonl")
    last_msg_path = str(JOBS_DIR / f"{job_id}.last.md")

    job = CodexJob(
        job_id=job_id,
        title=task_title or "Codex Task",
        working_dir=str(cwd),
        mode="exec",
        sandbox_mode=eff_sandbox,
        model=eff_model,
        reasoning_effort=eff_effort,
        speed_tier=eff_speed,
        base_commit=base_commit,
        log_path=log_path,
        last_msg_path=last_msg_path,
    )
    JOBS[job_id] = job
    LAST_ACTIVE_JOB_ID = job_id
    LAST_WORKING_DIR = str(cwd)

    cmd = _build_codex_cmd(
        codex_bin=codex_bin,
        mode="exec",
        session_id="",
        sandbox_mode=eff_sandbox,
        model=eff_model,
        reasoning_effort=eff_effort,
        speed_tier=eff_speed,
        skip_git_repo_check=skip_git_repo_check,
        last_msg_path=last_msg_path,
    )
    TASKS[job_id] = asyncio.create_task(_run_job_background(job, cmd, prompt, timeout_seconds))

    summary = (
        f"STARTED job_id={job_id} | model={eff_model or '(default)'} | "
        f"effort={eff_effort or '(default)'} | speed={eff_speed} | sandbox={eff_sandbox} | "
        f"base_commit={base_commit or '(none)'}\n"
        "请使用 poll_codex_task(job_id, wait_seconds=20) 跟进进度，或引导用户在侧边栏 Codex Console 实时查看。"
    )
    return _make_panel_result(summary, _build_dashboard_payload(job_id=job_id))


@mcp.tool(name="resume_codex_task", title="Resume Codex Task", meta=INLINE_META)
async def resume_codex_task(
    session_id: str,
    prompt: str,
    working_dir: str,
    task_title: str = "",
    sandbox_mode: str = "",
    model: str = "",
    reasoning_effort: str = "",
    speed_tier: str = "",
    timeout_seconds: int = 1800,
) -> CallToolResult:
    """
    基于已有 session_id 续接 Codex 会话（审阅打回修复专用，避免冷启动重读全仓库）。
    """
    global LAST_ACTIVE_JOB_ID, LAST_WORKING_DIR
    codex_bin = _find_codex_bin()
    if not codex_bin:
        return _make_panel_result("ERROR: 未找到 codex 命令。", _build_dashboard_payload())

    cwd = Path(working_dir)
    if not cwd.exists():
        return _make_panel_result(f"ERROR: 工作目录不存在: {working_dir}", _build_dashboard_payload())

    eff_model, eff_effort, eff_speed, eff_sandbox = _resolve_exec_options(
        model=model,
        reasoning_effort=reasoning_effort,
        speed_tier=speed_tier,
        sandbox_mode=sandbox_mode,
    )

    job_id = f"job-{uuid.uuid4().hex[:8]}"
    base_commit = _get_head_commit(str(cwd))
    log_path = str(JOBS_DIR / f"{job_id}.jsonl")
    last_msg_path = str(JOBS_DIR / f"{job_id}.last.md")

    job = CodexJob(
        job_id=job_id,
        title=task_title or f"Resume {session_id[:8]}",
        working_dir=str(cwd),
        mode="resume",
        sandbox_mode=eff_sandbox,
        model=eff_model,
        reasoning_effort=eff_effort,
        speed_tier=eff_speed,
        base_commit=base_commit,
        log_path=log_path,
        last_msg_path=last_msg_path,
        session_id=session_id,
    )
    JOBS[job_id] = job
    LAST_ACTIVE_JOB_ID = job_id
    LAST_WORKING_DIR = str(cwd)

    cmd = _build_codex_cmd(
        codex_bin=codex_bin,
        mode="resume",
        session_id=session_id,
        sandbox_mode=eff_sandbox,
        model=eff_model,
        reasoning_effort=eff_effort,
        speed_tier=eff_speed,
        skip_git_repo_check=False,
        last_msg_path=last_msg_path,
    )
    TASKS[job_id] = asyncio.create_task(_run_job_background(job, cmd, prompt, timeout_seconds))

    summary = (
        f"RESUMED job_id={job_id} | session_id={session_id} | model={eff_model or '(default)'} | "
        f"effort={eff_effort or '(default)'} | speed={eff_speed} | base_commit={base_commit or '(none)'}\n"
        "请使用 poll_codex_task(job_id, wait_seconds=20) 跟进修复进度。"
    )
    return _make_panel_result(summary, _build_dashboard_payload(job_id=job_id))


@mcp.tool(name="poll_codex_task", title="Poll Codex Task")
async def poll_codex_task(
    job_id: str,
    wait_seconds: int = 20,
    tail_events: int = 15,
) -> str:
    """
    查询异步 Codex 任务状态。可设置 wait_seconds (0~30) 做短等待，减少无效轮询。
    """
    job = JOBS.get(job_id)
    if not job:
        return f"ERROR: 未找到任务 {job_id}"

    wait_sec = max(0, min(wait_seconds, 30))
    deadline = time.time() + wait_sec
    while job.status == "running" and time.time() < deadline:
        await asyncio.sleep(1.0)

    info = job.to_summary()
    lines = [
        f"JOB: {info['job_id']} | STATUS: {info['status']} | ELAPSED: {info['elapsed_sec']}s | EXIT: {info['exit_code']}",
        f"CONFIG: model={info['model']} | effort={info['reasoning_effort']} | speed={info['speed_tier']} | sandbox={info['sandbox_mode']}",
        f"SESSION_ID: {info['session_id'] or '(pending)'} | BASE_COMMIT: {info['base_commit'] or '(none)'}",
    ]
    if info["session_id"]:
        lines.append(f"TAKEOVER_CMD: codex resume {info['session_id']}")
    if info["error"]:
        lines.append(f"ERROR: {info['error']}")

    recent = job.events[-max(1, min(tail_events, 40)) :]
    if recent:
        lines.append("\n=== RECENT EVENTS ===")
        for ev in recent:
            lines.append(f"[{ev['type']}] {ev['text']}")

    if job.status != "running":
        last_msg = _read_last_message(job, 6000)
        if last_msg:
            lines.append(f"\n=== FINAL MESSAGE ===\n{last_msg}")
        if job.stderr_tail:
            lines.append("\n=== STDERR TAIL ===\n" + "\n".join(job.stderr_tail[-12:]))
        _, stat = _run_git(job.working_dir, ["diff", "--stat"])
        if stat:
            lines.append(f"\n=== GIT DIFF STAT ===\n{stat}")

    return "\n".join(lines)


@mcp.tool(name="cancel_codex_task", title="Cancel Codex Task")
async def cancel_codex_task(job_id: str) -> str:
    """中止正在运行的 Codex 任务并清理其整个子进程树。"""
    job = JOBS.get(job_id)
    if not job:
        return f"ERROR: 未找到任务 {job_id}"
    if job.status != "running":
        return f"任务 {job_id} 当前状态为 {job.status}，无需中止。"

    job.status = "cancelled"
    proc = PROCS.get(job_id)
    _kill_process_tree(proc.pid if proc else job.pid)
    _persist_job_meta(job)
    return f"CANCELLED job_id={job_id}（已清理进程树）。"


# ==================== App-Only 工具（仅侧边栏 UI 可调用） ====================


@mcp.tool(name="app_get_dashboard", meta=APP_ONLY_META)
async def app_get_dashboard(job_id: str = "", working_dir: str = "") -> CallToolResult:
    payload = _build_dashboard_payload(job_id=job_id, working_dir=working_dir)
    return _make_panel_result("ok", payload)


@mcp.tool(name="app_update_settings", meta=APP_ONLY_META)
async def app_update_settings(
    model: str | None = None,
    reasoning_effort: str | None = None,
    speed_tier: str | None = None,
    sandbox_mode: str | None = None,
    lock_overrides: bool | None = None,
) -> CallToolResult:
    """持久化保存侧边栏选择的 Codex 执行档位配置。"""
    _save_settings(
        {
            "model": model,
            "reasoning_effort": reasoning_effort,
            "speed_tier": speed_tier,
            "sandbox_mode": sandbox_mode,
            "lock_overrides": lock_overrides,
        }
    )
    return _make_panel_result("saved", _build_dashboard_payload())


@mcp.tool(name="app_get_diff", meta=APP_ONLY_META)
async def app_get_diff(working_dir: str, base_commit: str = "") -> CallToolResult:
    args = ["diff", base_commit] if base_commit else ["diff"]
    code, diff_text = _run_git(working_dir, args, timeout=15)
    if len(diff_text) > 300_000:
        diff_text = diff_text[:300_000] + "\n\n... (Diff 超过 300KB 已截断，请在 IDE 中查看具体文件)"
    return _make_panel_result("ok", {"ok": code == 0, "diff": diff_text})


def _format_window_label(duration_mins: int | None) -> str:
    """根据后端真实返回的 windowDurationMins 动态生成中文窗口标签（不写死订阅规则）。"""
    if not duration_mins or duration_mins <= 0:
        return "限额窗口"
    if duration_mins < 60:
        return f"{duration_mins} 分钟限额"
    if duration_mins % 1440 == 0:
        days = duration_mins // 1440
        if days == 7:
            return "7 天限额（每周）"
        if days == 1:
            return "24 小时限额"
        return f"{days} 天限额"
    if duration_mins % 60 == 0:
        return f"{duration_mins // 60} 小时限额"
    hours = round(duration_mins / 60, 1)
    return f"{hours} 小时限额"


def _normalize_rate_limit_snapshot(
    snap: dict[str, Any],
    fallback_id: str = "codex",
) -> dict[str, Any]:
    """将 Codex app-server 返回的 RateLimitSnapshot 归一化为前端可直接渲染的动态结构。"""
    windows: list[dict[str, Any]] = []
    for slot in ("primary", "secondary"):
        raw_win = snap.get(slot)
        if not isinstance(raw_win, dict):
            continue
        used = int(raw_win.get("usedPercent") or 0)
        used = max(0, min(100, used))
        dur = raw_win.get("windowDurationMins")
        dur_int = int(dur) if isinstance(dur, (int, float)) else None
        resets_at = raw_win.get("resetsAt")
        resets_int = int(resets_at) if isinstance(resets_at, (int, float)) else None
        windows.append(
            {
                "slot": slot,
                "label": _format_window_label(dur_int),
                "window_duration_mins": dur_int,
                "used_percent": used,
                "remaining_percent": max(0, 100 - used),
                "resets_at": resets_int,
            }
        )

    raw_credits = snap.get("credits")
    credits = (
        {
            "has_credits": bool(raw_credits.get("hasCredits")),
            "unlimited": bool(raw_credits.get("unlimited")),
            "balance": str(raw_credits.get("balance") or "0"),
        }
        if isinstance(raw_credits, dict)
        else None
    )

    raw_ind = snap.get("individualLimit")
    individual_limit = (
        {
            "used": str(raw_ind.get("used") or ""),
            "limit": str(raw_ind.get("limit") or ""),
            "remaining_percent": int(raw_ind.get("remainingPercent") or 0),
            "resets_at": int(raw_ind.get("resetsAt") or 0),
        }
        if isinstance(raw_ind, dict)
        else None
    )

    return {
        "limit_id": str(snap.get("limitId") or fallback_id),
        "limit_name": str(snap.get("limitName") or ""),
        "normal_model_slug": str(snap.get("normalModelSlug") or ""),
        "plan_type": str(snap.get("planType") or ""),
        "windows": windows,
        "credits": credits,
        "individual_limit": individual_limit,
        "spend_control_reached": snap.get("spendControlReached"),
        "rate_limit_reached_type": snap.get("rateLimitReachedType"),
    }


async def _fetch_codex_account_usage(timeout_sec: float = 15.0) -> dict[str, Any]:
    """通过本地 `codex app-server --stdio` 实时向关联的 GPT 账号查询订阅、限额窗口与 Token 统计。"""
    codex_bin = _find_codex_bin()
    if not codex_bin:
        return {
            "ok": False,
            "error": "未检测到本地 codex 命令，请先安装并执行 codex login。",
            "fetched_at": round(time.time(), 1),
        }

    if os.name == "nt" and codex_bin.lower().endswith((".cmd", ".bat")):
        cmd = ["cmd.exe", "/d", "/s", "/c", codex_bin, "app-server", "--stdio"]
    else:
        cmd = [codex_bin, "app-server", "--stdio"]

    proc: asyncio.subprocess.Process | None = None
    stderr_lines: list[str] = []
    stderr_task: asyncio.Task[Any] | None = None

    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        assert proc.stdin and proc.stdout and proc.stderr

        async def _drain_stderr() -> None:
            assert proc and proc.stderr
            while True:
                raw = await proc.stderr.readline()
                if not raw:
                    break
                stderr_lines.append(raw.decode("utf-8", errors="replace").rstrip())
                if len(stderr_lines) > 20:
                    del stderr_lines[:-20]

        stderr_task = asyncio.create_task(_drain_stderr())

        async def _send(payload: dict[str, Any]) -> None:
            assert proc and proc.stdin
            proc.stdin.write((json.dumps(payload) + "\n").encode("utf-8"))
            await proc.stdin.drain()

        async def _recv_id(target_id: int, step_timeout: float) -> dict[str, Any]:
            assert proc and proc.stdout
            loop = asyncio.get_running_loop()
            deadline = loop.time() + step_timeout
            while True:
                rem = max(0.1, deadline - loop.time())
                raw = await asyncio.wait_for(proc.stdout.readline(), timeout=rem)
                if not raw:
                    raise RuntimeError("codex app-server 提前退出")
                line = raw.decode("utf-8", errors="replace").strip()
                if not line.startswith("{"):
                    continue
                msg = json.loads(line)
                if msg.get("id") == target_id:
                    return msg

        await _send(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "clientInfo": {"name": "codex-collab", "title": "Codex Collab", "version": "2.0.0"},
                    "capabilities": {"experimentalApi": True},
                },
            }
        )
        init_res = await _recv_id(1, min(8.0, timeout_sec))
        if init_res.get("error"):
            return {
                "ok": False,
                "error": f"app-server 初始化失败: {init_res['error']}",
                "fetched_at": round(time.time(), 1),
            }

        await _send({"jsonrpc": "2.0", "method": "initialized", "params": {}})

        await _send({"jsonrpc": "2.0", "id": 2, "method": "account/read", "params": {"refreshToken": False}})
        acc_res = await _recv_id(2, min(8.0, timeout_sec))
        acc_result = acc_res.get("result") if isinstance(acc_res.get("result"), dict) else {}
        raw_acc = acc_result.get("account") if isinstance(acc_result.get("account"), dict) else None

        account_info = (
            {
                "type": str(raw_acc.get("type") or "unknown"),
                "email": str(raw_acc.get("email") or ""),
                "plan_type": str(raw_acc.get("planType") or ""),
                "workspace_name": str(raw_acc.get("workspaceName") or ""),
            }
            if raw_acc
            else None
        )

        # 读取实时限额窗口（仅 ChatGPT / 已登录账号可用）
        buckets: list[dict[str, Any]] = []
        ordinary_allowed: bool | None = None
        reset_credits_count = 0
        rate_limit_error = ""

        await _send({"jsonrpc": "2.0", "id": 3, "method": "account/rateLimits/read", "params": {}})
        rl_res = await _recv_id(3, timeout_sec)
        if rl_res.get("error"):
            err_obj = rl_res["error"]
            rate_limit_error = (
                str(err_obj.get("message") or err_obj) if isinstance(err_obj, dict) else str(err_obj)
            )
        elif isinstance(rl_res.get("result"), dict):
            rl_result = rl_res["result"]
            ordinary_allowed = rl_result.get("ordinaryUsageAllowed")
            rc = rl_result.get("rateLimitResetCredits")
            if isinstance(rc, dict):
                reset_credits_count = int(rc.get("availableCount") or 0)

            by_id = rl_result.get("rateLimitsByLimitId")
            if isinstance(by_id, dict) and by_id:
                for lid, snap in by_id.items():
                    if isinstance(snap, dict):
                        buckets.append(_normalize_rate_limit_snapshot(snap, fallback_id=str(lid)))
            elif isinstance(rl_result.get("rateLimits"), dict):
                buckets.append(_normalize_rate_limit_snapshot(rl_result["rateLimits"]))

            # 补齐 plan_type（若 account/read 未带或需要同步）
            if account_info and not account_info["plan_type"] and buckets and buckets[0]["plan_type"]:
                account_info["plan_type"] = buckets[0]["plan_type"]

        # 读取账号 Token 统计（可选，失败不影响限额展示）
        token_summary: dict[str, Any] | None = None
        daily_usage: list[dict[str, Any]] = []
        try:
            await _send({"jsonrpc": "2.0", "id": 4, "method": "account/usage/read", "params": {}})
            usage_res = await _recv_id(4, min(10.0, timeout_sec))
            if isinstance(usage_res.get("result"), dict):
                u_res = usage_res["result"]
                if isinstance(u_res.get("summary"), dict):
                    s = u_res["summary"]
                    token_summary = {
                        "lifetime_tokens": s.get("lifetimeTokens"),
                        "peak_daily_tokens": s.get("peakDailyTokens"),
                        "current_streak_days": s.get("currentStreakDays"),
                        "longest_streak_days": s.get("longestStreakDays"),
                    }
                raw_daily = u_res.get("dailyUsageBuckets")
                if isinstance(raw_daily, list):
                    daily_usage = [
                        {
                            "date": str(d.get("startDate") or ""),
                            "tokens": int(d.get("tokens") or 0),
                        }
                        for d in raw_daily[-14:]
                        if isinstance(d, dict) and d.get("startDate")
                    ]
        except Exception:
            pass

        return {
            "ok": True,
            "fetched_at": round(time.time(), 1),
            "account": account_info,
            "ordinary_usage_allowed": ordinary_allowed,
            "buckets": buckets,
            "reset_credits_available": reset_credits_count,
            "rate_limit_error": rate_limit_error,
            "token_summary": token_summary,
            "daily_usage": daily_usage,
        }
    except asyncio.TimeoutError:
        return {
            "ok": False,
            "error": "查询 GPT 账号用量超时，请检查网络连接或代理配置后重试。",
            "fetched_at": round(time.time(), 1),
        }
    except Exception as exc:
        detail = f" ({stderr_lines[-1]})" if stderr_lines else ""
        return {
            "ok": False,
            "error": f"查询账号用量失败: {exc}{detail}",
            "fetched_at": round(time.time(), 1),
        }
    finally:
        if proc is not None:
            try:
                if proc.stdin:
                    proc.stdin.close()
            except Exception:
                pass
            _kill_process_tree(proc.pid)
        if stderr_task is not None:
            stderr_task.cancel()


@mcp.tool(name="app_cancel_job", meta=APP_ONLY_META)
async def app_cancel_job(job_id: str) -> CallToolResult:
    msg = await cancel_codex_task(job_id)
    return _make_panel_result(msg, _build_dashboard_payload(job_id=job_id))


@mcp.tool(name="app_get_account_usage", meta=APP_ONLY_META)
async def app_get_account_usage() -> CallToolResult:
    """动态查询本机已登录 Codex（ChatGPT）账号的实时订阅限额窗口与 Token 用量统计。"""
    payload = await _fetch_codex_account_usage()
    return _make_panel_result("ok" if payload.get("ok") else "error", payload)


# ==================== MCP App UI 资源 ====================


@mcp.resource(
    APP_URI,
    name="Codex Console UI",
    mime_type="text/html;profile=mcp-app",
    meta={"ui": {"prefersBorder": False}},
)
def console_html() -> str:
    if HTML_PATH.exists():
        return HTML_PATH.read_text(encoding="utf-8")
    return (
        "<!doctype html><html><body style='font-family:system-ui;padding:16px'>"
        "<h3>Codex Console 未构建</h3>"
        "<p>请先在插件 <code>ui/</code> 目录下执行 <code>npm install && npm run build</code>。</p>"
        "</body></html>"
    )


if __name__ == "__main__":
    mcp.run()
