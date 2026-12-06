import json
import subprocess
import sys
import tempfile
import tomllib
import unittest
from pathlib import Path

BOOT = Path(__file__).resolve().parent.parent / "bootstrap.py"


def run(repo):
    return subprocess.run([sys.executable, str(BOOT), "apply", str(repo)], capture_output=True, text=True)


class Bootstrap(unittest.TestCase):
    def repo(self, name="Yeni"):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        repo = Path(tmp.name) / name
        (repo / ".git").mkdir(parents=True)
        return repo

    def test_idempotent_and_preserves_existing(self):
        repo = self.repo()
        (repo / ".claude").mkdir()
        existing = {"permissions": {"allow": ["Bash(ls)"]}, "hooks": {"SessionStart": [{"hooks": [{"type": "command", "command": "bash brain.sh"}]}]}}
        (repo / ".claude/settings.json").write_text(json.dumps(existing))
        self.assertEqual(run(repo).returncode, 0)
        first = (repo / ".claude/settings.json").read_text()
        run(repo)
        self.assertEqual(first, (repo / ".claude/settings.json").read_text())
        data = json.loads(first)
        self.assertEqual(data["permissions"], existing["permissions"])
        starts = data["hooks"]["SessionStart"]
        self.assertEqual(starts[0]["hooks"][0]["command"], "bash brain.sh")
        self.assertEqual(sum("nexus/telemetry.py" in h["command"] for g in starts for h in g["hooks"]), 1)
        self.assertIn("SubagentStart", data["hooks"])

    def test_codex_toml_valid_and_idempotent(self):
        repo = self.repo()
        run(repo)
        text = (repo / ".codex/config.toml").read_text()
        cfg = tomllib.loads(text)
        self.assertEqual(cfg["hooks"]["PostToolUse"][0]["matcher"], "*")
        self.assertIn("nexus/telemetry.py", cfg["hooks"]["PostToolUse"][0]["hooks"][0]["command"])
        run(repo)
        self.assertEqual(text, (repo / ".codex/config.toml").read_text())

    def test_codex_hooks_json_preferred_and_preserved(self):
        repo = self.repo()
        (repo / ".codex").mkdir()
        existing = {"hooks": {"SessionEnd": [{"hooks": [{"type": "command", "command": "flush codex", "timeout": 3}]}]}}
        (repo / ".codex/hooks.json").write_text(json.dumps(existing))
        self.assertEqual(run(repo).returncode, 0)
        first = (repo / ".codex/hooks.json").read_text()
        run(repo)
        self.assertEqual(first, (repo / ".codex/hooks.json").read_text())
        data = json.loads(first)
        self.assertEqual(data["hooks"]["SessionEnd"][0]["hooks"][0]["command"], "flush codex")
        self.assertEqual(sum("nexus/telemetry.py" in h["command"] for g in data["hooks"]["PostToolUse"] for h in g["hooks"]), 1)
        self.assertFalse((repo / ".codex/config.toml").exists())

    def test_pretooluse_for_claude_and_codex(self):
        j = json
        repo = self.repo("R"); self.assertEqual(run(repo).returncode, 0)
        self.assertIn("PreToolUse", j.loads((repo / ".claude" / "settings.json").read_text())["hooks"])
        self.assertIn("PreToolUse", tomllib.loads((repo / ".codex" / "config.toml").read_text())["hooks"])
        # Standalone hook examples must provide PreToolUse without implicit network authentication.
        root = Path(__file__).resolve().parents[2]
        mine = j.loads((root / "examples" / "claude" / "settings.json").read_text())
        self.assertIn("PreToolUse", mine["hooks"]); self.assertNotIn("NEXUS_NETWORK_AUTH", mine["env"])
        self.assertIn("PreToolUse", tomllib.loads((root / "examples" / "codex" / "config.toml").read_text())["hooks"])

    def test_olvex_untouched(self):
        repo = self.repo("OLVEX")
        r = run(repo)
        self.assertNotEqual(r.returncode, 0)
        self.assertFalse((repo / ".claude").exists())


if __name__ == "__main__":
    unittest.main()
