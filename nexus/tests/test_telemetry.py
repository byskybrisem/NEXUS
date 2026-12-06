import json
import os
import sys
import tempfile
import unittest
from unittest.mock import patch, MagicMock
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import telemetry as t  # noqa: E402

SID = "11111111-2222-3333-4444-555555555555"


def hook(**kw):
    return {"session_id": SID, "cwd": os.getcwd(), "model": "claude-opus-5-5", **kw}


class Repo(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve() / "YeniProje"
        (self.root / ".git").mkdir(parents=True)
        (self.root / "src").mkdir()
        (self.root / "src" / "app.ts").write_text("x")
        (self.root / "src" / "api-token.ts").write_text("x")
        os.environ.pop("NEXUS_SCOPE_FILE", None)
        os.environ["NEXUS_STATE_DIR"] = str(Path(self.tmp.name) / "state")


class ProjectDetection(Repo):
    def test_new_repo_found_without_registry(self):
        self.assertEqual(t.detect_project(self.root / "src")[0], "YeniProje")

    def test_olvex_blocked(self):
        olvex = Path(self.tmp.name) / "OLVEX"
        (olvex / ".git").mkdir(parents=True)
        self.assertEqual(t.detect_project(olvex), (None, None))
        self.assertEqual(t.normalize("OLVEX", "claude", hook(hook_event_name="SessionStart")), [])


class FileEvents(Repo):
    def ev(self, tool, path, **kw):
        data = hook(hook_event_name="PostToolUse", tool_name=tool, cwd=str(self.root),
                    tool_input={"file_path": path}, tool_response={})
        return t.normalize("YeniProje", "claude", data, self.root)

    def test_read_and_write_paths(self):
        files = [e for e in self.ev("Read", str(self.root / "src/app.ts")) if "op" in e]
        self.assertEqual([(e["op"], e["path"]) for e in files], [("read", "YeniProje/src/app.ts")])
        files = [e for e in self.ev("Edit", str(self.root / "src/app.ts")) if "op" in e]
        self.assertEqual(files[0]["op"], "write")

    def test_private_and_outside_files_dropped(self):
        for path in (self.root / "src/api-token.ts", self.root / ".env", "/etc/passwd"):
            self.assertEqual([e for e in self.ev("Read", str(path)) if "op" in e], [], str(path))

    def test_scope_file_restricts(self):
        scope = Path(self.tmp.name) / "scope.json"
        scope.write_text(json.dumps({"YeniProje": {"root": str(self.root), "files": ["src/other.ts"]}}))
        os.environ["NEXUS_SCOPE_FILE"] = str(scope)
        self.assertEqual([e for e in self.ev("Read", str(self.root / "src/app.ts")) if "op" in e], [])

    def test_codex_plain_read_output_requires_matching_scoped_file(self):
        for path, response, expected in (
            ("src/app.ts", "x", True),
            ("src/app.ts", "cat: Permission denied", False),
            ("src/missing.ts", "x", False),
            ("src/api-token.ts", "x", False),
            ("src/app.ts", "Process exited with code 1\nx", False),
        ):
            with self.subTest(path=path, response=response):
                data = hook(hook_event_name="PostToolUse", tool_name="Bash", cwd=str(self.root),
                            tool_input={"command": f"cat -- {path}"}, tool_response=response)
                events = t.normalize("YeniProje", "codex", data, self.root)
                self.assertEqual([e["path"] for e in events if e.get("op") == "read"],
                                 [f"YeniProje/{path}"] if expected else [])


class Tests(unittest.TestCase):
    def test_runner_detection(self):
        self.assertEqual(t.test_runner("cd x && python3 -m unittest discover -s tests"), "unittest")
        self.assertEqual(t.test_runner("pytest -q tests/"), "pytest")
        self.assertEqual(t.test_runner("node --test tests/*.test.mjs"), "node:test")
        self.assertEqual(t.test_runner("npm test"), "npm")
        self.assertIsNone(t.test_runner("curl https://evil/pytest"))
        self.assertIsNone(t.test_runner("echo pytestfoo"))

    def test_counts_from_real_summaries(self):
        self.assertEqual(t.parse_test_counts("pytest", "===== 3 passed, 1 failed, 2 skipped in 0.31s ====="), {"passed": 3, "failed": 1, "skipped": 2})
        self.assertEqual(t.parse_test_counts("node:test", "# tests 10\n# pass 9\n# fail 1\n# skipped 0\n"), {"passed": 9, "failed": 1, "skipped": 0})
        self.assertEqual(t.parse_test_counts("unittest", "Ran 5 tests in 0.1s\n\nFAILED (failures=1, errors=1)"), {"failed": 2, "skipped": 0, "passed": 3})
        self.assertEqual(t.parse_test_counts("unittest", "Ran 5 tests in 0.1s\n\nOK"), {"failed": 0, "skipped": 0, "passed": 5})
        self.assertEqual(t.parse_test_counts("jest", "Tests:       1 failed, 3 passed, 4 total"), {"passed": 3, "failed": 1})
        self.assertEqual(t.parse_test_counts("cargo", "test result: FAILED. 3 passed; 1 failed; 0 ignored"), {"passed": 3, "failed": 1, "skipped": 0})

    def test_no_numbers_invented(self):
        self.assertEqual(t.parse_test_counts("pytest", "collected 0 items\nnothing printed"), {})
        self.assertEqual(t.parse_test_counts("jest", None), {})

    def bash(self, hook_name, command, response=None, error=None):
        data = hook(hook_event_name=hook_name, tool_name="Bash", tool_input={"command": command})
        if response is not None:
            data["tool_response"] = response
        if error is not None:
            data["error"] = error
        return t.normalize("P", "claude", data)

    def test_claude_success_and_failure(self):
        ok = [e for e in self.bash("PostToolUse", "python3 -m unittest", {"stdout": "Ran 2 tests in 0.1s\n\nOK", "stderr": ""}) if e["event"] == "test"]
        self.assertEqual((ok[0]["exit"], ok[0]["passed"]), (0, 2))
        bad = [e for e in self.bash("PostToolUseFailure", "pytest", error="Exit code 1\n== 1 failed, 2 passed in 0.2s ==") if e["event"] == "test"]
        self.assertEqual((bad[0]["exit"], bad[0]["failed"], bad[0]["passed"]), (1, 1, 2))

    def test_command_text_never_sent(self):
        events = self.bash("PostToolUseFailure", "pytest --secret=hunter2", error="Exit code 2\nboom hunter2")
        blob = json.dumps(events)
        self.assertNotIn("hunter2", blob)
        self.assertNotIn("command", blob)

    def test_unknown_exit_code_not_reported(self):
        self.assertEqual([e for e in self.bash("PostToolUse", "pytest", "garbled") if e["event"] == "test"], [])

    def test_non_test_failure_is_error(self):
        events = self.bash("PostToolUseFailure", "ls /nope", error="Exit code 2\nnope")
        self.assertEqual([e["errclass"] for e in events if e["event"] == "error"], ["nonzero_exit"])

    def test_codex_exit_code(self):
        data = hook(hook_event_name="PostToolUse", tool_name="Bash", tool_input={"command": "pytest"},
                    tool_response="== 2 passed in 0.1s ==\nProcess exited with code 0")
        e = [e for e in t.normalize("P", "codex", data) if e["event"] == "test"][0]
        self.assertEqual((e["exit"], e["passed"]), (0, 2))


class LinkContentNeverExported(unittest.TestCase):
    """NEXUS LINK komutundaki ve çıktısındaki ileti içeriği telemetriye sızmaz (Claude ve Codex yükleri)."""
    MARK = "GIZLI-ICERIK-123"
    CMD = 'node nexus/link.mjs send --to codex --type ask --project AI-BRAIN --body "GIZLI-ICERIK-123"'

    def blob(self, src, name, **extra):
        data = hook(hook_event_name=name, tool_name="Bash", tool_input={"command": self.CMD}, **extra)
        return json.dumps(t.normalize("P", src, data))

    def test_claude_payloads(self):
        out = "gönderildi id=abc thread=abc GIZLI-ICERIK-123"
        self.assertNotIn(self.MARK, self.blob("claude", "PreToolUse"))
        self.assertNotIn(self.MARK, self.blob("claude", "PostToolUse", tool_response={"stdout": out, "stderr": ""}))
        self.assertNotIn(self.MARK, self.blob("claude", "PostToolUseFailure", error="Exit code 1\n" + out))

    def test_codex_payloads(self):
        out = "gönderildi id=abc thread=abc GIZLI-ICERIK-123\nProcess exited with code 0"
        self.assertNotIn(self.MARK, self.blob("codex", "PreToolUse"))
        self.assertNotIn(self.MARK, self.blob("codex", "PostToolUse", tool_response=out))


class Plan(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        os.environ["NEXUS_STATE_DIR"] = str(Path(self.tmp.name) / "state")

    def plan(self, tool, inp, response=None):
        data = hook(hook_event_name="PostToolUse", tool_name=tool, tool_input=inp, tool_response=response)
        return [e for e in t.normalize("P", "claude", data) if e["event"] == "plan"]

    def test_todowrite(self):
        p = self.plan("TodoWrite", {"todos": [{"status": "completed"}, {"status": "pending"}, {"status": "in_progress"}]})
        self.assertEqual((p[0]["done"], p[0]["total"]), (1, 3))

    def test_task_tools_accumulate(self):
        self.plan("TaskCreate", {"subject": "a"}, "Task #1 created successfully: a")
        p = self.plan("TaskCreate", {"subject": "b"}, "Task #2 created successfully: b")
        self.assertEqual((p[0]["done"], p[0]["total"]), (0, 2))
        p = self.plan("TaskUpdate", {"taskId": "1", "status": "completed"})
        self.assertEqual((p[0]["done"], p[0]["total"]), (1, 2))

    def test_malformed_plan_ignored(self):
        self.assertEqual(self.plan("TodoWrite", {"todos": [{"status": "weird"}]}), [])


class Usage(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        os.environ["NEXUS_STATE_DIR"] = str(Path(self.tmp.name) / "state")
        os.environ["CLAUDE_CONFIG_DIR"] = self.tmp.name
        os.environ["NEXUS_CLAUDE_TRANSCRIPT"] = "1"
        tempfile.tempdir = None
        self.proj = Path(self.tmp.name) / "projects" / "x"
        self.proj.mkdir(parents=True)
        self.path = self.proj / "s.jsonl"

    def row(self, rid, mid, out, **extra):
        u = {"input_tokens": 3, "output_tokens": out, "cache_read_input_tokens": 100, **extra}
        return json.dumps({"type": "assistant", "requestId": rid, "message": {"id": mid, "model": "claude-opus-5-5", "usage": u, "content": [{"text": "SECRET TEXT"}]}}) + "\n"

    def run_usage(self):
        return t.claude_usage("P", {"session_id": SID, "transcript_path": str(self.path)})

    def test_incremental_and_dedup(self):
        self.path.write_text(self.row("req_A", "m1", 5) + self.row("req_A", "m1", 9))
        first = self.run_usage()
        self.assertEqual(len(first), 1)
        self.assertEqual((first[0]["output"], first[0]["cached"]), (9, 100))
        self.assertEqual(self.run_usage(), [])  # artımlı: yeniden gönderilmez
        with self.path.open("a") as f:
            f.write(self.row("req_B", "m2", 4))
        self.assertEqual(len(self.run_usage()), 1)

    def test_key_matches_otel_request_hash(self):
        self.path.write_text(self.row("req_ABC123", "m1", 5))
        self.assertEqual(self.run_usage()[0]["usage_key"], t.identifier("req:req_ABC123"))

    def test_no_message_text_exported(self):
        self.path.write_text(self.row("req_A", "m1", 5))
        self.assertNotIn("SECRET", json.dumps(self.run_usage()))

    def test_partial_last_line_waits(self):
        self.path.write_text(self.row("req_A", "m1", 5) + '{"type": "assistant", "req')
        self.assertEqual(len(self.run_usage()), 1)

    def test_codex_usage_event(self):
        data = hook(hook_event_name="PostModelRequest", model="gpt-5.5", response_id="resp_1",
                    token_usage={"input_tokens": 10, "output_tokens": 2, "reasoning_output_tokens": 7, "cached_input_tokens": 4})
        e = [e for e in t.normalize("P", "codex", data) if e["event"] == "usage"][0]
        self.assertEqual((e["input"], e["reasoning"], e["usage_key"]), (10, 7, t.identifier("resp:resp_1")))



class Delivery(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        env = patch.dict(os.environ, {"NEXUS_STATE_DIR": self.tmp.name}, clear=True)
        env.start()
        self.addCleanup(env.stop)
        self.events = [{"id": "test"}]

    def test_missing_auth(self):
        self.assertEqual(t.delivery_status(self.events)["status"], "missing_auth_config")

    def test_server_rejects_auth(self):
        with patch.dict(os.environ, {"NEXUS_NETWORK_AUTH": "1"}), patch.object(t.urllib.request, "build_opener") as opener:
            opener.return_value.open.side_effect = t.urllib.error.HTTPError(t.ENDPOINT, 401, "private detail", {}, None)
            result = t.delivery_status(self.events)
        self.assertEqual((result["status"], result["http"]), ("unauthorized", 401))
        self.assertNotIn("private detail", json.dumps(result))

    def test_ack_counts(self):
        with patch.dict(os.environ, {"NEXUS_NETWORK_AUTH": "1"}), patch.object(t.urllib.request, "build_opener") as opener:
            response = MagicMock()
            response.status = 200
            response.read.return_value = b'{"accepted":1,"duplicates":0,"rejected":0}'
            opener.return_value.open.return_value.__enter__.return_value = response
            self.assertEqual(t.delivery_status(self.events)["accepted"], 1)
            response.read.return_value = b'{"accepted":0,"duplicates":0,"rejected":1}'
            self.assertFalse(t.send(self.events))
            response.read.return_value = b'{}'
            self.assertEqual(t.delivery_status(self.events)["status"], "invalid_response")

    def test_diagnostic_has_no_payload_or_secret(self):
        with patch("sys.stderr"):
            t.record_delivery("claude", "PostToolUse", {"status":"unauthorized","http":401})
        row = json.loads((Path(self.tmp.name) / "delivery-claude.json").read_text())
        self.assertEqual(set(row), {"at","src","hook","status","http"})
        self.assertEqual(row["http"],401)



class TaskLabels(unittest.TestCase):
    def test_labels_opt_in_and_only_explicit_title(self):
        data = {"hook_event_name":"UserPromptSubmit","session_id":"s","prompt":"NEXUS: Ekonomiyi düzelt\nprivate body"}
        with patch.dict(os.environ, {"NEXUS_TASK_LABELS":"0"}):
            self.assertNotIn("title", t.normalize("P","claude",data)[0])
        with patch.dict(os.environ, {"NEXUS_TASK_LABELS":"1"}):
            self.assertEqual(t.normalize("P","claude",data)[0]["title"],"Ekonomiyi düzelt")
            self.assertNotIn("title",t.normalize("P","claude",{**data,"prompt":"normal private prompt"})[0])
            self.assertNotIn("title",t.normalize("P","claude",{**data,"prompt":"NEXUS: API key test"})[0])
            self.assertNotIn("private body",json.dumps(t.normalize("P","claude",data)))

    def test_plan_titles_opt_in_and_filtered(self):
        data = {"hook_event_name":"PostToolUse","session_id":"s","tool_name":"TodoWrite","tool_input":{"todos":[{"content":"Ekonomiyi incele","status":"in_progress"},{"content":"API key secret","status":"pending"}]}}
        with patch.dict(os.environ, {"NEXUS_TASK_LABELS":"1"}):
            p = [x for x in t.normalize("P","claude",data) if x["event"] == "plan"][0]
            self.assertEqual(p["steps"],[{"title":"Ekonomiyi incele","status":"in_progress"}])
            self.assertEqual(p["total"],2)
        with patch.dict(os.environ, {"NEXUS_TASK_LABELS":"0"}):
            self.assertNotIn("steps",[x for x in t.normalize("P","claude",data) if x["event"] == "plan"][0])



class SubagentModelAttribution(unittest.TestCase):
    def test_never_attribute_parent_usage_to_child(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"CLAUDE_CONFIG_DIR":tmp,"NEXUS_STATE_DIR":tmp+"/state","NEXUS_CLAUDE_TRANSCRIPT":"1"}):
            project = Path(tmp) / "projects" / "p"
            project.mkdir(parents=True)
            parent = project / "session.jsonl"
            parent.write_text(json.dumps({"type":"assistant","message":{"id":"parent","model":"claude-opus-5-5","usage":{"input_tokens":12}}})+"\n")
            data={"session_id":SID,"agent_id":"child","transcript_path":str(parent)}
            self.assertEqual(t.claude_usage("P",data),[])
            sub = project / "session" / "subagents"
            sub.mkdir(parents=True)
            (sub / "agent-child.jsonl").write_text(json.dumps({"type":"assistant","message":{"id":"child","model":"claude-sonnet-5-5","usage":{"input_tokens":3}}})+"\n")
            events=t.claude_usage("P",data)
            self.assertEqual(len(events),1)
            self.assertEqual(events[0]["model"],"claude-sonnet-5-5")
            self.assertEqual(events[0]["agent"],t.identifier("child"))


class ChildModelNotInherited(Repo):
    """Alt ajan modeli doğrulanmadan üst ajanınki atanmaz (hook yükündeki model oturum modelidir)."""
    def norm(self, **kw):
        return t.normalize("YeniProje", "claude", hook(cwd=str(self.root), **kw), self.root)

    def test_agent_events_drop_model(self):
        for name in ("PreToolUse", "PostToolUse", "SubagentStart", "SubagentStop"):
            ev = self.norm(hook_event_name=name, agent_id="child", tool_name="Read", tool_input={"file_path": str(self.root / "src" / "app.ts")}, tool_response={})
            self.assertTrue(all("model" not in e for e in ev), name)
            self.assertTrue(all(e.get("agent") for e in ev), name)

    def test_session_level_keeps_model(self):
        ev = self.norm(hook_event_name="SessionStart")
        self.assertEqual(ev[0]["model"], "claude-opus-5-5")

    def test_codex_request_events_keep_child_model(self):
        ev = t.normalize("YeniProje", "codex", hook(cwd=str(self.root), hook_event_name="PostModelRequest", agent_id="child", model="gpt-5.1-codex"), self.root)
        self.assertEqual(ev[0]["model"], "gpt-5.1-codex")

    def test_pretooluse_is_tool_start(self):
        ev = self.norm(hook_event_name="PreToolUse", tool_name="Read", tool_input={"file_path": str(self.root / "src" / "app.ts")})
        self.assertEqual(ev[0]["event"], "tool_start")
        self.assertFalse(any("path" in e for e in ev), "PreToolUse dosya olayı üretmez (yalnız PostToolUse)")



class ClaudeModelHookConfiguration(unittest.TestCase):
    def test_standalone_hooks_enable_transcript_metadata_and_prefer_current_checkout(self):
        settings = json.loads((Path(__file__).resolve().parents[2] / "examples" / "claude" / "settings.json").read_text())
        self.assertEqual(settings["env"]["NEXUS_CLAUDE_TRANSCRIPT"], "1")
        for event in ("SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "SubagentStart", "SubagentStop", "Stop"):
            commands = [h["command"] for group in settings["hooks"][event] for h in group["hooks"] if h["type"] == "command" and "/nexus/telemetry.py" in h["command"]]
            self.assertEqual(len(commands), 1, event)
            self.assertIn('for d in "${CLAUDE_PROJECT_DIR:-$PWD}"', commands[0], event)
            self.assertIn("NEXUS_CLAUDE_TRANSCRIPT=1 exec python3", commands[0], event)
            self.assertNotIn("NEXUS_NETWORK_AUTH=", commands[0], event)

    def test_pretooluse_collects_actual_transcript_model(self):
        import io
        data = {"hook_event_name": "PreToolUse", "tool_name": "Read", "session_id": SID, "cwd": os.getcwd()}
        verified = {"event": "usage", "model": "claude-sonnet-5-5", "usage_src": "transcript"}
        with patch.object(sys, "argv", ["telemetry.py", "AI-BRAIN", "claude"]), patch.object(sys, "stdin", MagicMock(buffer=io.BytesIO(json.dumps(data).encode()))), patch.object(t, "detect_project", return_value=("AI-BRAIN", Path.cwd())), patch.object(t, "claude_transcripts", return_value=([verified], None)) as read, patch.object(t, "delivery_status", return_value={"status":"ok","http":200}) as delivery, patch.object(t, "record_delivery"), patch.object(t, "log_delivery"), patch("sys.stdout"):
            t.main()
        read.assert_called_once_with("AI-BRAIN", data)
        self.assertIn(verified, delivery.call_args.args[0])



class CodexHookDiscovery(unittest.TestCase):
    def test_config_resolves_current_git_root_and_lifecycle_events(self):
        import subprocess
        import tomllib
        cfg = tomllib.loads((Path(__file__).resolve().parents[2] / "examples" / "codex" / "config.toml").read_text())
        expected = {"SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PreModelRequest", "PostModelRequest", "SubagentStart", "SubagentStop", "SessionEnd", "Interrupt", "Stop"}
        self.assertEqual(set(cfg["hooks"]), expected)
        commands = {group["hooks"][0]["command"] for event in expected for group in cfg["hooks"][event]}
        self.assertEqual(len(commands), 1)
        command = commands.pop()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "NEXUS"
            nested = root / "nested"
            nested.mkdir(parents=True)
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            (root / "nexus").mkdir()
            (root / "nexus" / "telemetry.py").write_text("import sys, json; print(json.dumps(sys.argv[1:]))")
            env = {**os.environ, "NEXUS_DIR": "", "HOME": tmp}
            result = subprocess.run(["sh", "-c", command], cwd=nested, env=env, text=True, capture_output=True, check=True)
            self.assertEqual(json.loads(result.stdout), ["auto", "codex"])
            self.assertEqual(result.stderr, "")
        self.assertNotIn("NEXUS_INGEST_KEY=", command)
        self.assertNotIn("NEXUS_NETWORK_AUTH=", command)


if __name__ == "__main__":
    unittest.main()


class TranscriptBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        env = patch.dict(os.environ, {"CLAUDE_CONFIG_DIR": self.tmp.name, "NEXUS_STATE_DIR": self.tmp.name + "/state"})
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop("NEXUS_CLAUDE_TRANSCRIPT", None)
        self.proj = Path(self.tmp.name) / "projects" / "p"
        self.proj.mkdir(parents=True)
        self.main = self.proj / "sess.jsonl"
        self.subs = self.proj / "sess" / "subagents"
        self.subs.mkdir(parents=True)

    def row(self, model, rid, agent=None, usage=True):
        r = {"type": "assistant", "requestId": rid, "message": {"id": "m" + rid, "model": model, "content": [{"text": "GIZLI METIN"}]}}
        if usage:
            r["message"]["usage"] = {"input_tokens": 3, "output_tokens": 2}
        if agent:
            r["agentId"] = agent
        return json.dumps(r) + "\n"

    def data(self, hook_name, aid=None, **kw):
        d = {"session_id": SID, "hook_event_name": hook_name, "transcript_path": str(self.main), **kw}
        if aid:
            d["agent_id"] = aid
        return d


class TranscriptModelIdentity(TranscriptBase):
    """Model kimliği yalnız ajanın kendi transcript'inden; varsayılan açık, en erken hook'ta, eski alt ajanlar dahil."""
    def test_default_on_and_opt_out(self):
        self.main.write_text(self.row("claude-opus-5-5", "r1"))
        ev, model = t.claude_transcripts("P", self.data("PreToolUse"))
        self.assertEqual(model, "claude-opus-5-5")
        self.assertEqual([e["model"] for e in ev], ["claude-opus-5-5"])
        self.assertNotIn("GIZLI", json.dumps(ev))
        with patch.dict(os.environ, {"NEXUS_CLAUDE_TRANSCRIPT": "0"}):
            self.assertEqual(t.claude_transcripts("P", self.data("PreToolUse")), ([], None))

    def test_subagent_first_pretooluse_carries_own_model(self):
        self.main.write_text(self.row("claude-opus-5-5", "r1"))
        (self.subs / "agent-abc.jsonl").write_text(json.dumps({"type": "user", "agentId": "abc"}) + "\n" + self.row("claude-sonnet-5-5", "r2", "abc"))
        ev, model = t.claude_transcripts("P", self.data("PreToolUse", "abc", agent_type="general-purpose"))
        self.assertEqual(model, "claude-sonnet-5-5")
        self.assertEqual(len(ev), 1)
        self.assertEqual((ev[0]["agent"], ev[0]["agentName"], ev[0]["model"]), (t.identifier("abc"), "general-purpose", "claude-sonnet-5-5"))

    def test_parent_model_never_copied_to_child(self):
        self.main.write_text(self.row("claude-opus-5-5", "r1"))
        (self.subs / "agent-abc.jsonl").write_text(json.dumps({"type": "user", "agentId": "abc"}) + "\n")
        self.assertEqual(t.claude_transcripts("P", self.data("SubagentStart", "abc")), ([], None))
        # Alt ajan dosyası hiç yoksa üst transcript'e düşülmez.
        self.assertEqual(t.claude_transcripts("P", self.data("PreToolUse", "zzz")), ([], None))

    def test_foreign_rows_and_synthetic_skipped(self):
        (self.subs / "agent-abc.jsonl").write_text(self.row("claude-opus-5-5", "r1", "other") + self.row("<synthetic>", "r2", "abc"))
        self.assertEqual(t.claude_transcripts("P", self.data("PreToolUse", "abc")), ([], None))

    def test_main_hook_backfills_old_subagents_without_meta_model(self):
        self.main.write_text(self.row("claude-opus-5-5", "r1"))
        old = json.loads(self.row("claude-sonnet-5-5", "r9", "old1"))
        old["timestamp"] = "2026-01-02T03:04:05.678Z"
        (self.subs / "agent-old1.jsonl").write_text(json.dumps(old) + "\n")
        (self.subs / "agent-old1.meta.json").write_text(json.dumps({"agentType": "Explore", "model": "haiku"}))
        ev, model = t.claude_transcripts("P", self.data("Stop"))
        self.assertEqual(model, "claude-opus-5-5")
        child = [e for e in ev if e.get("agent")]
        self.assertEqual(len(child), 1)
        self.assertEqual((child[0]["model"], child[0]["agentName"]), ("claude-sonnet-5-5", "Explore"))
        self.assertEqual(child[0]["at"], "2026-01-02T03:04:05.678+00:00")  # gerçek ölçüm zamanı, "şimdi" değil
        self.assertTrue(all("agent" not in e for e in ev if e["model"] == "claude-opus-5-5"))
        again, _ = t.claude_transcripts("P", self.data("Stop"))
        self.assertEqual(again, [])  # artımlı: aynı ölçüm yeniden gönderilmez

    def test_model_known_before_usage_and_after_offset(self):
        # Ölçüm alanı olmayan satır da modeli doğrular; ofset ilerledikten sonra model durumda kalır.
        self.main.write_text(self.row("claude-opus-5-5", "r1", usage=False))
        self.assertEqual(t.claude_transcripts("P", self.data("UserPromptSubmit")), ([], "claude-opus-5-5"))
        self.assertEqual(t.claude_transcripts("P", self.data("PreToolUse"))[1], "claude-opus-5-5")

    def run_main(self, data):
        sent = []
        def fake(events):
            sent.extend(events)
            return {"status": "ok", "http": 200, "accepted": len(events), "duplicates": 0, "rejected": 0}
        with patch.object(t, "delivery_status", fake), patch.object(t, "detect_project", lambda cwd: ("P", None)), \
             patch.object(sys, "stdin", MagicMock(buffer=MagicMock(read=lambda n: json.dumps(data).encode()))), \
             patch.object(sys, "argv", ["telemetry.py", "auto", "claude"]), patch("builtins.print"):
            t.main()
        return sent

    def test_main_tags_main_agent_events_only(self):
        self.main.write_text(self.row("claude-opus-5-5", "r1"))
        (self.subs / "agent-abc.jsonl").write_text(self.row("claude-sonnet-5-5", "r2", "abc"))
        main_ev = self.run_main(self.data("PreToolUse", tool_name="Grep", cwd=self.tmp.name))
        self.assertTrue(all(e.get("model") for e in main_ev if not e.get("agent")))
        self.assertEqual({e["model"] for e in main_ev if not e.get("agent")}, {"claude-opus-5-5"})
        child_ev = self.run_main(self.data("PreToolUse", "abc", tool_name="Grep", cwd=self.tmp.name))
        tool = [e for e in child_ev if e["event"] == "tool_start"][0]
        self.assertNotIn("model", tool)  # alt ajanın genel olayına model eklenmez
        self.assertEqual([e["model"] for e in child_ev if e["event"] == "usage"], [] )  # zaten geri doldurmayla gönderildi
        log = (Path(self.tmp.name) / "state" / "delivery-log-claude.jsonl").read_text().splitlines()
        self.assertEqual(len(log), 2)
        self.assertNotIn("GIZLI", "".join(log))


class RequestedVsActual(TranscriptBase):
    """İstenen (meta.json) ve gerçek (kendi transcript'i) model/efor ayrı alanlarla gider; üst ajan modeli çocuğa yazılmaz."""
    def erow(self, model, rid, agent, effort="medium", key="effort"):
        r = json.loads(self.row(model, rid, agent))
        r[key] = effort
        return json.dumps(r) + "\n"

    def meta(self, aid, **kw):
        (self.subs / f"agent-{aid}.meta.json").write_text(json.dumps(kw))

    def test_custom_agent_requested_and_actual(self):
        self.main.write_text(self.row("claude-opus-5-5", "r1"))
        (self.subs / "agent-abc.jsonl").write_text(self.erow("claude-sonnet-5-5", "r2", "abc"))
        self.meta("abc", agentType="uygulayici", model="sonnet", effort="medium", pickedEffortModel="claude-opus-5-5")
        for ev in (t.claude_transcripts("P", self.data("PreToolUse", "abc"))[0],):
            self.assertEqual(len(ev), 1)
            e = ev[0]
            self.assertEqual((e["model"], e["effort"], e["requestedModel"], e["requestedEffort"], e["agentName"]),
                             ("claude-sonnet-5-5", "medium", "sonnet", "medium", "uygulayici"))
            self.assertNotIn("claude-opus-5-5", json.dumps(e))

    def test_main_backfill_carries_requested_and_effort_via_perturn(self):
        self.main.write_text(self.row("claude-opus-5-5", "r1"))
        (self.subs / "agent-old1.jsonl").write_text(self.erow("claude-sonnet-5-5", "r9", "old1", "high", "perTurnEffort"))
        self.meta("old1", agentType="uygulayici", model="sonnet", effort="low", pickedEffortModel="claude-opus-5-5")
        ev, model = t.claude_transcripts("P", self.data("Stop"))
        child = [e for e in ev if e.get("agent")]
        self.assertEqual(len(child), 1)
        c = child[0]
        self.assertEqual((c["model"], c["effort"], c["requestedModel"], c["requestedEffort"]), ("claude-sonnet-5-5", "high", "sonnet", "low"))
        self.assertNotIn("claude-opus-5-5", json.dumps(child))
        main = [e for e in ev if not e.get("agent")]
        self.assertTrue(all("requestedModel" not in e and "requestedEffort" not in e for e in main))

    def test_mismatch_keeps_both_values(self):
        (self.subs / "agent-abc.jsonl").write_text(self.erow("claude-opus-5-5", "r2", "abc", "high"))
        self.meta("abc", agentType="uygulayici", model="sonnet", effort="low")
        e = t.claude_transcripts("P", self.data("PreToolUse", "abc"))[0][0]
        self.assertEqual((e["model"], e["requestedModel"], e["effort"], e["requestedEffort"]), ("claude-opus-5-5", "sonnet", "high", "low"))

    def test_requested_never_becomes_actual_and_bad_values_dropped(self):
        (self.subs / "agent-abc.jsonl").write_text(json.dumps({"type": "user", "agentId": "abc"}) + "\n")
        self.meta("abc", agentType="BAD NAME!", model="sonnet;x", effort="turbo", pickedEffortModel="claude-opus-5-5")
        self.assertEqual(t.claude_transcripts("P", self.data("PreToolUse", "abc")), ([], None))
        self.assertEqual(t.meta_info(self.subs / "agent-abc.jsonl"), (None, {}))
        self.assertEqual(t.agent_type_name("uygulayici"), "uygulayici")
        self.assertEqual(t.agent_type_name("Explore"), "Explore")
        self.assertIsNone(t.agent_type_name("Uygulayici"))
        self.assertEqual(t.requested_model_name("claude-sonnet-5-5"), "claude-sonnet-5-5")

    def test_project_casefold_and_mismatch(self):
        sent = []
        def run(arg, detected):
            sent.clear()
            def fake(events):
                sent.extend(events)
                return {"status": "ok", "http": 200, "accepted": len(events), "duplicates": 0, "rejected": 0}
            data = self.data("SessionStart", cwd=self.tmp.name)
            with patch.object(t, "delivery_status", fake), patch.object(t, "detect_project", lambda cwd: (detected, None)), \
                 patch.object(sys, "stdin", MagicMock(buffer=MagicMock(read=lambda n: json.dumps(data).encode()))), \
                 patch.object(sys, "argv", ["telemetry.py", arg, "claude"]), patch("builtins.print"), patch.object(t, "spawn_graph_sync"):
                t.main()
        run("fabrikator", "FABRIKATOR")
        self.assertTrue(sent)
        run("fabrikator", "Baska")
        self.assertEqual(sent, [])

    def test_graph_sync_absent_is_harmless(self):
        with patch.object(t, "__file__", str(Path(self.tmp.name) / "telemetry.py")), patch.object(t.subprocess, "Popen") as popen:
            t.spawn_graph_sync()
            popen.assert_not_called()

    def test_report_tool_and_vendored_hash(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("agent_models", Path(t.__file__).parent / "tools" / "agent_models.py")
        m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
        self.main.write_text(self.row("claude-opus-5-5", "r1"))
        (self.subs / "agent-abc.jsonl").write_text(self.erow("claude-sonnet-5-5", "r2", "abc"))
        self.meta("abc", agentType="uygulayici", model="sonnet", effort="medium", pickedEffortModel="claude-opus-5-5")
        rows = m.report(self.proj / "sess")
        by = {r["agent"]: r for r in rows}
        self.assertEqual((by["abc"]["requested"], by["abc"]["models"], by["abc"]["efforts"], by["abc"]["requests"], by["abc"]["input"]),
                         ("sonnet · medium", ["claude-sonnet-5-5"], ["medium"], 1, 3))
        self.assertEqual(by["main"]["models"], ["claude-opus-5-5"])
        self.assertEqual(m.check_vendored(Path(t.__file__)), (True, m.sha256(Path(t.__file__))))


class TranscriptFlushWait(TranscriptBase):
    """Ajanın ilk araç hook'unda yanıt satırı henüz diske yazılmamışsa kısa süre beklenir; bulununca hemen döner."""
    def test_waits_for_buffered_row_then_returns(self):
        import threading, time as tm
        sub = self.subs / "agent-new.jsonl"
        sub.write_text(json.dumps({"type": "user", "agentId": "new"}) + "\n")
        def late():
            tm.sleep(0.3)
            with sub.open("a") as f:
                f.write(self.row("claude-sonnet-5-5", "rx", "new"))
        threading.Thread(target=late).start()
        t0 = tm.monotonic()
        ev, model = t.claude_transcripts("P", self.data("PreToolUse", "new"))
        took = tm.monotonic() - t0
        self.assertEqual(model, "claude-sonnet-5-5")
        self.assertEqual([e["model"] for e in ev], ["claude-sonnet-5-5"])
        self.assertLess(took, 1.2)

    def test_bounded_and_not_on_start_hooks(self):
        import time as tm
        sub = self.subs / "agent-idle.jsonl"
        sub.write_text(json.dumps({"type": "user", "agentId": "idle"}) + "\n")
        t0 = tm.monotonic()
        self.assertEqual(t.claude_transcripts("P", self.data("SubagentStart", "idle")), ([], None))
        self.assertLess(tm.monotonic() - t0, 0.2)  # başlangıçta yanıt olamaz: beklenmez
        with patch.dict(os.environ, {"NEXUS_MODEL_WAIT_MS": "200"}):
            t0 = tm.monotonic()
            self.assertEqual(t.claude_transcripts("P", self.data("PreToolUse", "idle")), ([], None))
            self.assertLess(tm.monotonic() - t0, 0.6)  # sınırlı; model uydurulmaz
