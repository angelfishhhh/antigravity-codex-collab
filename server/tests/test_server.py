import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SERVER_DIR))

_TMP_DATA_DIR = tempfile.mkdtemp(prefix="codex_collab_test_")
os.environ["CODEX_COLLAB_DATA_DIR"] = _TMP_DATA_DIR

import codex_mcp_server as srv  # noqa: E402


class CodexMcpServerTests(unittest.TestCase):
    def test_normalize_speed_tier(self) -> None:
        self.assertEqual(srv._normalize_speed_tier("standard"), "standard")
        self.assertEqual(srv._normalize_speed_tier(""), "standard")
        self.assertEqual(srv._normalize_speed_tier("fast"), "fast")
        self.assertEqual(srv._normalize_speed_tier("priority"), "fast")

    def test_build_codex_cmd_exec_standard_and_fast(self) -> None:
        cmd_std = srv._build_codex_cmd(
            codex_bin="codex",
            mode="exec",
            session_id="",
            sandbox_mode="workspace-write",
            model="gpt-6.2-astra",
            reasoning_effort="high",
            speed_tier="standard",
            skip_git_repo_check=True,
            last_msg_path="last.md",
        )
        self.assertIn("--sandbox", cmd_std)
        self.assertIn("workspace-write", cmd_std)
        self.assertIn("--disable", cmd_std)
        self.assertIn("fast_mode", cmd_std)
        self.assertIn("--skip-git-repo-check", cmd_std)
        self.assertEqual(cmd_std[-1], "-")

        cmd_fast = srv._build_codex_cmd(
            codex_bin="codex",
            mode="exec",
            session_id="",
            sandbox_mode="danger-full-access",
            model="gpt-6.2-sol",
            reasoning_effort="xhigh",
            speed_tier="fast",
            skip_git_repo_check=False,
            last_msg_path="last.md",
        )
        self.assertIn("--dangerously-bypass-approvals-and-sandbox", cmd_fast)
        self.assertIn("service_tier=priority", cmd_fast)
        self.assertIn("--enable", cmd_fast)
        self.assertIn("fast_mode", cmd_fast)
        self.assertEqual(cmd_fast[-1], "-")

    def test_build_codex_cmd_resume(self) -> None:
        cmd = srv._build_codex_cmd(
            codex_bin="codex",
            mode="resume",
            session_id="sess-1234",
            sandbox_mode="workspace-write",
            model="",
            reasoning_effort="medium",
            speed_tier="standard",
            skip_git_repo_check=False,
            last_msg_path="last.md",
        )
        self.assertIn("resume", cmd)
        self.assertNotIn("--sandbox", cmd)
        self.assertIn("sandbox_mode=workspace-write", cmd)
        self.assertEqual(cmd[-2:], ["sess-1234", "-"])

    def test_extract_session_id(self) -> None:
        self.assertEqual(srv._extract_session_id({"thread_id": "abc-1"}), "abc-1")
        self.assertEqual(srv._extract_session_id({"data": {"session_id": "xyz-2"}}), "xyz-2")
        self.assertEqual(srv._extract_session_id({"type": "ping"}), "")

    def test_settings_persistence_and_resolution(self) -> None:
        saved = srv._save_settings(
            {
                "model": "gpt-6.2-astra",
                "reasoning_effort": "xhigh",
                "speed_tier": "priority",
                "sandbox_mode": "read-only",
                "lock_overrides": True,
            }
        )
        self.assertEqual(saved["speed_tier"], "fast")
        m, eff, spd, sb = srv._resolve_exec_options("other", "low", "standard", "workspace-write")
        self.assertEqual((m, eff, spd, sb), ("gpt-6.2-astra", "xhigh", "fast", "read-only"))

        srv._save_settings({"lock_overrides": False})
        m2, eff2, spd2, sb2 = srv._resolve_exec_options("other", "low", "standard", "workspace-write")
        self.assertEqual((m2, eff2, spd2, sb2), ("other", "low", "standard", "workspace-write"))

    def test_mcp_tool_and_resource_registration(self) -> None:
        async def _verify() -> None:
            tools = {t.name: t for t in await srv.mcp.list_tools()}
            expected = {
                "open_codex_console",
                "start_codex_task",
                "resume_codex_task",
                "poll_codex_task",
                "cancel_codex_task",
                "app_get_dashboard",
                "app_update_settings",
                "app_get_diff",
                "app_cancel_job",
            }
            self.assertEqual(set(tools.keys()), expected)
            self.assertIn("com.google.antigravity/ui", tools["open_codex_console"].meta or {})
            self.assertNotIn("com.google.antigravity/ui", tools["start_codex_task"].meta or {})
            self.assertEqual((tools["app_get_dashboard"].meta or {}).get("ui", {}).get("visibility"), ["app"])

            resources = await srv.mcp.list_resources()
            self.assertEqual(len(resources), 1)
            self.assertEqual(str(resources[0].uri), srv.APP_URI)
            self.assertEqual(resources[0].mime_type, "text/html;profile=mcp-app")

            res = await srv.open_codex_console()
            self.assertIsNotNone(res.structured_content)
            self.assertIn("settings", res.structured_content)
            self.assertIn("model_catalog", res.structured_content)

        asyncio.run(_verify())


if __name__ == "__main__":
    unittest.main()
