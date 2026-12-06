#!/usr/bin/env python3
"""NEXUS hook adaptörü (Claude Code ve Codex).

Yalnızca allowlist'teki üst veri gönderilir. Ham prompt, komut metni, araç çıktısı, transcript metni,
kaynak içeriği ve kimlik bilgisi asla gönderilmez; yerel olarak ayrıştırılan test sayıları ve token
sayaçları yalnızca tamsayı olarak çıkar. Hiçbir LLM çağrısı yapılmaz.
"""
import argparse
import contextlib
import datetime
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import time
import urllib.request
import urllib.error
import uuid
from pathlib import Path
from urllib.parse import urlsplit

try:
    import fcntl
except ImportError:  # Windows: kilitsiz (tek süreç varsayımı)
    fcntl = None

ENDPOINT = "http://127.0.0.1:8787/api/events"
BLOCKED_PROJECTS = {"olvex"}  # kullanıcı kararı: kapsam dışı
EVENTS = {
    "SessionStart": "session_start", "SessionEnd": "session_end",
    "UserPromptSubmit": "turn_start", "Stop": "turn_end", "Interrupt": "turn_end",
    "SubagentStart": "agent_start", "SubagentStop": "agent_end",
    "PreModelRequest": "model_start", "PostModelRequest": "model_end",
    "PreToolUse": "tool_start", "PostToolUse": "tool_end", "PostToolUseFailure": "tool_end",
}
TOOLS = {"Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "Bash", "apply_patch", "Glob", "Grep",
         "Agent", "Task", "TodoWrite", "update_plan", "TaskCreate", "TaskUpdate"}
AGENT_NAMES = {"general-purpose", "Explore", "Plan", "default", "worker", "explorer",
               "claude-code-guide", "statusline-setup", "web-fetch"}
AGENT_TYPE = re.compile(r"[a-z][a-z0-9_-]{0,39}")  # özel alt ajan türleri (ör. uygulayici); yalnız bu biçim
EFFORTS = {"low", "medium", "high", "xhigh", "max"}
REQUESTED_ALIASES = {"sonnet", "opus", "haiku", "fable", "inherit"}
MODEL = re.compile(r"(?:gpt-[a-z0-9.-]+|o[134](?:-[a-z0-9.-]+)?|claude-[a-z0-9.-]+|codex-[a-z0-9.-]+)")
PROJECT = re.compile(r"[A-Za-z0-9._-]{1,60}")
PRIVATE_PART = re.compile(r"(?:^|[._-])(?:env|secrets?|credentials?|password|tokens?|private[_-]?key)(?:[._-]|$)", re.I)
PRIVATE_EXT = {".pem", ".key", ".p12", ".pfx", ".jks", ".crt", ".cer", ".keystore"}
FILE_TOOLS = {"Read": "read", "Write": "write", "Edit": "write", "MultiEdit": "write", "NotebookEdit": "write"}


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds")


def identifier(value):
    if not isinstance(value, str) or not value:
        return None
    return hashlib.sha256(value.encode()).hexdigest()[:20]


def name(value):
    return value if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.:-]{1,100}", value) else None


def model_name(value):
    return value if name(value) and MODEL.fullmatch(value) else None


def effort_name(value):
    return value if isinstance(value, str) and value in EFFORTS else None


def requested_model_name(value):
    """Alt ajan meta.json'daki İSTENEN model: takma ad ya da claude-* kimliği. Gerçek model olarak asla kullanılmaz."""
    if not isinstance(value, str):
        return None
    if value in REQUESTED_ALIASES:
        return value
    return value if len(value) <= 100 and re.fullmatch(r"claude-[a-z0-9.-]+", value) else None


def agent_type_name(value):
    if not isinstance(value, str):
        return None
    return value if value in AGENT_NAMES or AGENT_TYPE.fullmatch(value) else None


def count(value):
    return value if type(value) is int and 0 <= value <= 2**53 - 1 else None


# ---------------------------------------------------------------- proje ve dosya kapsamı
def valid_project(value):
    return isinstance(value, str) and PROJECT.fullmatch(value) is not None and not value.startswith(".") \
        and value.lower() not in BLOCKED_PROJECTS


def detect_project(cwd):
    """cwd'den yukarı çıkıp .git bulur; depo dizin adı proje adıdır. Yeni depolar elle listelenmez."""
    try:
        path = Path(cwd).resolve(strict=True)
    except (OSError, ValueError, TypeError, RuntimeError):
        return None, None
    for candidate in (path, *path.parents):
        if (candidate / ".git").exists():
            return (candidate.name, candidate) if valid_project(candidate.name) else (None, None)
    return None, None


def is_private(rel):
    parts = rel.split("/")
    return any(not p or p.startswith(".") or PRIVATE_PART.search(p) for p in parts) or Path(rel).suffix.lower() in PRIVATE_EXT


def allowed_file(project, cwd, candidate, root=None):
    """NEXUS_SCOPE_FILE varsa yalnız orada listelenen dosyalar; yoksa depo içindeki gizli olmayan dosyalar."""
    config = os.environ.get("NEXUS_SCOPE_FILE")
    scope = None
    try:
        if config:
            scope = json.loads(Path(config).read_text())[project]
            root = Path(scope["root"]).resolve(strict=True)
            if not isinstance(scope["files"], list):
                return None
        if root is None:
            return None
        cwd = Path(cwd).resolve(strict=True)
        if not cwd.is_relative_to(root):
            return None
        rel = (cwd / candidate).resolve().relative_to(root).as_posix()
    except (OSError, ValueError, KeyError, TypeError, RuntimeError):
        return None
    if is_private(rel) or not re.fullmatch(r"[\w./@()+ -]{1,200}", rel):
        return None
    if scope is not None and rel not in scope["files"]:
        return None
    return rel


# ---------------------------------------------------------------- yerel durum (plan ve transcript ofseti)
def state_path(session):
    base = os.environ.get("NEXUS_STATE_DIR") or str(Path(tempfile.gettempdir()) / "nexus-state")
    return Path(base) / (identifier(session) or "none")


def load_state(session):
    try:
        return json.loads(state_path(session).read_text())
    except (OSError, ValueError):
        return {}


def save_state(session, state):
    try:
        path = state_path(session)
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        path.write_text(json.dumps(state))
    except OSError:
        pass


# ---------------------------------------------------------------- test sonucu: yalnız gerçek çıktıdan
RUNNER_PATTERNS = [
    ("pytest", re.compile(r"(?:^|[\s;&|(])(?:python3?\s+-m\s+)?pytest(?:\s|$)")),
    ("unittest", re.compile(r"python3?\s+-m\s+unittest(?:\s|$)")),
    ("node:test", re.compile(r"node\s+(?:\S+\s+)*--test(?:\s|$)")),
    ("vitest", re.compile(r"(?:^|[\s;&|(])(?:npx\s+)?vitest(?:\s|$)")),
    ("jest", re.compile(r"(?:^|[\s;&|(])(?:npx\s+)?jest(?:\s|$)")),
    ("cargo", re.compile(r"cargo\s+test(?:\s|$)")),
    ("go", re.compile(r"go\s+test(?:\s|$)")),
    ("npm", re.compile(r"npm\s+(?:run\s+)?test(?:\s|$)")),
]


def test_runner(command):
    if not isinstance(command, str):
        return None
    for runner, pattern in RUNNER_PATTERNS:
        if pattern.search(command):
            return runner
    return None


def parse_test_counts(runner, output):
    """Yalnızca çıktıda gerçekten yazan özet satırlarından sayı okunur; bulunmazsa boş döner."""
    if not isinstance(output, str):
        return {}
    out = {}

    def grab(pattern, key, text=output):
        found = re.findall(pattern, text)
        if found:
            out[key] = sum(int(v) for v in found)

    if runner == "node:test":
        for key in ("pass", "fail", "skipped"):
            m = re.search(rf"(?m)^# {key} (\d+)$", output)
            if m:
                out[{"pass": "passed", "fail": "failed"}.get(key, key)] = int(m.group(1))
    elif runner == "pytest":
        summary = [l for l in output.splitlines() if re.search(r"\bin \d+(?:\.\d+)?s\b", l) and re.search(r"\b(passed|failed|error)", l)]
        if summary:
            line = summary[-1]
            for pat, key in ((r"(\d+) passed", "passed"), (r"(\d+) failed", "failed"), (r"(\d+) skipped", "skipped")):
                grab(pat, key, line)
    elif runner == "unittest":
        m = re.search(r"(?m)^Ran (\d+) tests? in", output)
        if m:
            total = int(m.group(1))
            failed = sum(int(v) for v in re.findall(r"(?:failures|errors)=(\d+)", output))
            skipped = sum(int(v) for v in re.findall(r"skipped=(\d+)", output))
            out.update({"failed": failed, "skipped": skipped, "passed": max(0, total - failed - skipped)})
    elif runner in ("jest", "vitest", "npm"):
        line = next((l for l in output.splitlines() if re.match(r"\s*Tests:?\s", l)), None)
        if line:
            for pat, key in ((r"(\d+) passed", "passed"), (r"(\d+) failed", "failed"), (r"(\d+) skipped", "skipped")):
                grab(pat, key, line)
    elif runner == "cargo":
        grab(r"test result: \w+\. (\d+) passed", "passed")
        grab(r"; (\d+) failed", "failed")
        grab(r"; (\d+) ignored", "skipped")
    return {k: v for k, v in out.items() if count(v) is not None}


def bash_result(src, data):
    """(komut, çıktı, çıkış kodu | None) — çıkış kodu bilinmiyorsa None; asla varsayılmaz."""
    inp = data.get("tool_input") if isinstance(data.get("tool_input"), dict) else {}
    command = inp.get("command") if isinstance(inp.get("command"), str) else None
    hook = data.get("hook_event_name")
    response = data.get("tool_response")
    if hook == "PostToolUseFailure":
        error = data.get("error") if isinstance(data.get("error"), str) else ""
        m = re.match(r"Exit code (-?\d+)", error)
        return command, error, int(m.group(1)) if m else None
    if src == "claude":
        if isinstance(response, dict):
            out = "\n".join(str(response.get(k) or "") for k in ("stdout", "stderr"))
            return command, out, (None if response.get("interrupted") else 0)
        return command, None, None
    if isinstance(response, str):
        m = re.search(r"(?m)^Process exited with code (-?\d+)$", response)
        return command, response, int(m.group(1)) if m else None
    return command, None, None


# ---------------------------------------------------------------- plan ilerlemesi (ölçülebilir adımlar)
# Opt-in short labels only. Never forward full prompts, commands, file contents or transcript text.
def task_label(value):
    if os.environ.get("NEXUS_TASK_LABELS") != "1" or not isinstance(value, str):
        return None
    value = " ".join(value.split())
    if not (1 <= len(value) <= 96) or not re.fullmatch(r"[\w .,+()/-]+", value, re.UNICODE):
        return None
    if re.search(r"(?i)(secret|password|credential|bearer|api[ _-]?key|ingest[ _-]?key|view[ _-]?key|token|parola|şifre|gizli|anahtar|sk-|ghp_|https?\b|[a-z0-9_-]{24,}|\d{8,})", value):
        return None
    return value


def public_plan(plan):
    if os.environ.get("NEXUS_TASK_LABELS") != "1":
        return []
    return [{"title": title, "status": ("in_progress" if item["status"] == "inProgress" else item["status"])}
            for item in plan[:20] if (title := task_label(item.get("content") or item.get("step") or item.get("subject")))]


def plan_event(project, src, data, base):
    tool = data.get("tool_name")
    inp = data.get("tool_input") if isinstance(data.get("tool_input"), dict) else {}
    plan = None
    steps = []
    if tool in ("update_plan", "TodoWrite", "todo_write"):
        plan = inp.get("plan", inp.get("todos"))
        if not (isinstance(plan, list) and len(plan) <= 1000 and all(
                isinstance(v, dict) and v.get("status") in ("pending", "in_progress", "inProgress", "completed") for v in plan)):
            return None
        done = sum(v["status"] == "completed" for v in plan)
        total = len(plan)
        steps = public_plan(plan)
    elif tool in ("TaskCreate", "TaskUpdate") and base.get("session"):
        state = load_state(data.get("session_id"))
        tasks = state.setdefault("tasks", {})
        titles = state.setdefault("task_titles", {})
        text = json.dumps(data.get("tool_response")) if data.get("tool_response") is not None else ""
        if tool == "TaskCreate":
            m = re.search(r"#(\d+)", text) or re.search(r'"id"\s*:\s*"?(\d+)', text)
            if not m:
                return None
            tasks[m.group(1)] = "pending"
            if (title := task_label(inp.get("subject"))):
                titles[m.group(1)] = title
        else:
            tid = str(inp.get("taskId", ""))
            if tid not in tasks and not re.fullmatch(r"\d+", tid):
                return None
            if inp.get("status") == "deleted":
                tasks.pop(tid, None)
                titles.pop(tid, None)
            elif inp.get("status") in ("pending", "in_progress", "completed"):
                tasks[tid] = inp["status"]
            else:
                return None
        save_state(data.get("session_id"), state)
        steps = [{"title": title, "status": status} for tid, status in list(tasks.items())[:20] if (title := task_label(titles.get(tid)))]
        done, total = sum(v == "completed" for v in tasks.values()), len(tasks)
        if not total:
            return None
    else:
        return None
    return {**base, "event": "plan", "id": uuid.uuid4().hex, "done": done, "total": total, **({"steps": steps} if steps else {})}


# ---------------------------------------------------------------- olay dönüşümü
TOKEN_FIELDS = {
    "input": ("input_tokens", "inputTokens"),
    "output": ("output_tokens", "outputTokens"),
    "cached": ("cached_input_tokens", "cachedInputTokens", "cache_read_input_tokens"),
    "cache_write": ("cache_creation_input_tokens",),
    "reasoning": ("reasoning_output_tokens", "reasoningOutputTokens"),
}


def usage(value):
    if not isinstance(value, dict):
        return {}
    result = {}
    for target, names in TOKEN_FIELDS.items():
        for key in names:
            n = count(value.get(key))
            if n is not None:
                result[target] = n
                break
    return result


def file_events(project, root, src, data, base):
    if not base.get("session"):
        return []
    tool = data.get("tool_name")
    inp = data.get("tool_input")
    if not isinstance(inp, dict) or data.get("tool_success") is False or data.get("success") is False:
        return []
    if src == "claude" and tool in FILE_TOOLS:
        candidates, op = [inp.get("file_path") or inp.get("notebook_path")], FILE_TOOLS[tool]
    elif src == "codex":
        command, response = inp.get("command"), data.get("tool_response")
        if not isinstance(command, str) or not isinstance(response, str):
            return []
        if tool == "Bash":
            match = re.fullmatch(r"cat -- ([a-zA-Z0-9_./-]+)", command.strip())
            candidates, op = ([match[1]] if match else []), "read"
        elif tool == "apply_patch" and response.startswith("Success. Updated the following files:"):
            candidates, op = re.findall(r"(?m)^[AM] ([^\r\n]+)$", response.partition("\n")[2]), "write"
        else:
            return []
    else:
        return []
    cwd = inp.get("workdir") or data.get("cwd")
    result = []
    for candidate in candidates:
        if isinstance(candidate, str):
            rel = allowed_file(project, cwd, candidate, root)
            if rel:
                if src == "codex" and op == "read":
                    _, _, exit_code = bash_result(src, data)
                    if exit_code != 0 and (
                        exit_code is not None
                        or data.get("tool_target_is_remote")
                        or not matches_file_output(Path(cwd) / candidate, response)
                    ):
                        continue
                event = {k: base[k] for k in ("session", "agent", "turn", "model", "tool") if k in base}
                result.append({**event, "id": uuid.uuid4().hex, "src": src, "project": project,
                               "path": project + "/" + rel, "op": op, "at": base["at"]})
    return result


def matches_file_output(path, response):
    """Confirm a plain Codex cat response without an exit-code envelope."""
    if not response:
        return False
    expected = response.encode("utf-8")
    try:
        flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0)
        with os.fdopen(os.open(path, flags), "rb") as source:
            if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                return False
            return source.read(len(expected) + 1) == expected
    except OSError:
        return False


def normalize(project, src, data, root=None):
    if not valid_project(project) or src not in {"claude", "codex"} or not isinstance(data, dict):
        return []
    hook = data.get("hook_event_name")
    event = EVENTS.get(hook)
    if not event:
        return []
    base = {"kind": "telemetry", "project": project, "src": src, "at": now()}
    tool = data.get("tool_name") if data.get("tool_name") in TOOLS else None
    for target, value in {
        "session": identifier(data.get("session_id")), "turn": identifier(data.get("turn_id")),
        "agent": identifier(data.get("agent_id")), "model": model_name(data.get("model")),
        "agentName": agent_type_name(data.get("agent_type")),
        "tool": tool, "request": identifier(data.get("request_id")),
    }.items():
        if value is not None:
            base[target] = value
    # Model kimliği doğrulanmadan alt ajana yazılmaz: hook yükündeki `model` oturumun/isteğin modelidir (Claude'da yalnız
    # SessionStart taşır). Alt ajana ait (agent_id'li) genel olaylarda üst ajanın modeli çocuğa miras kalmasın diye atılır;
    # çocuğun modeli yalnız kendi isteğinden (Pre/PostModelRequest) veya kendi transcript'inden (claude_usage) gelir.
    if "agent" in base and hook not in ("PreModelRequest", "PostModelRequest"):
        base.pop("model", None)
    main = {**base, "event": event, "id": uuid.uuid4().hex}
    out = [main]
    # A user may explicitly publish a title with a NEXUS: line; the rest of the prompt stays local.
    if hook == "UserPromptSubmit" and isinstance(data.get("prompt"), str):
        first = data["prompt"].splitlines()[0] if data["prompt"].splitlines() else ""
        if first.startswith("NEXUS:") and (title := task_label(first[6:].strip())):
            main["title"] = title
    status = data.get("status")
    if status in ("completed", "failed", "cancelled", "success", "unknown"):
        main["status"] = status
    failed = hook == "PostToolUseFailure" or data.get("tool_success") is False or data.get("success") is False
    if failed:
        main["status"] = "failed"
    if count(data.get("duration_ms")) is not None:
        main["duration_ms"] = data["duration_ms"]
    if hook == "PostModelRequest":
        measured = usage(data.get("token_usage"))
        if measured:
            rid = data.get("response_id")
            key = identifier("resp:" + rid) if isinstance(rid, str) and rid else identifier("evt:" + main["id"])
            out.append({**base, **measured, "event": "usage", "id": uuid.uuid4().hex, "usage_key": key, "usage_src": "hook"})
    if hook in ("PostToolUse", "PostToolUseFailure"):
        if not failed:
            plan = plan_event(project, src, data, base)
            if plan:
                out.append(plan)
        if tool == "Bash":
            command, output, exit_code = bash_result(src, data)
            runner = test_runner(command)
            if runner and exit_code is not None:
                counts = parse_test_counts(runner, output)
                out.append({**base, "event": "test", "id": uuid.uuid4().hex, "runner": runner, "exit": exit_code, **counts})
            elif failed:
                out.append({**base, "event": "error", "id": uuid.uuid4().hex,
                            "errclass": "interrupted" if data.get("is_interrupt") else "nonzero_exit"})
        elif failed:
            out.append({**base, "event": "error", "id": uuid.uuid4().hex,
                        "errclass": "interrupted" if data.get("is_interrupt") else "tool_failed"})
        if not failed:
            out.extend(file_events(project, root, src, data, base))
    return out


# ---------------------------------------------------------------- Claude transcript: model kimliği + token (yerel, artımlı)
# Model kimliği yalnız ilgili ajanın KENDİ transcript'indeki asistan satırlarının `message.model` alanından okunur:
# ana ajan = oturum transcript'i, alt ajan = <oturum>/subagents/agent-<id>.jsonl. Üst ajanın modeli çocuğa kopyalanmaz,
# sabit/varsayılan model yazılmaz, alt ajanın istenen takma adı (meta.json "model") kullanılmaz. Model okunamazsa olay
# modelsiz gider ve arayüz "model doğrulanmadı" der. Mesaj metni, araç girdisi/çıktısı gönderilmez; yalnız sayaç + model adı.
# Varsayılan açık; kapatmak için NEXUS_CLAUDE_TRANSCRIPT=0.
AGENT_ID = re.compile(r"[a-zA-Z0-9_-]{1,100}")
OWN_USAGE_LIMIT, BACKFILL_LIMIT, BACKFILL_FILES = 40, 20, 12


def transcript_enabled():
    return os.environ.get("NEXUS_CLAUDE_TRANSCRIPT", "1") != "0"


def transcripts_root():
    return Path(os.environ.get("CLAUDE_CONFIG_DIR", Path.home() / ".claude")).resolve() / "projects"


def subagent_transcript(path, aid):
    names = {"agent-" + aid + ".jsonl", aid + ".jsonl"}
    if path.parent.name == "subagents" and path.name in names:
        return path
    for candidate in sorted(names):
        p = path.with_suffix("") / "subagents" / candidate
        if p.is_file():
            return p.resolve()
    return None


def own_transcript(data):
    """Hook'u tetikleyen ajanın KENDİ transcript'i: (yol, agent_id ya da None); bulunamazsa (None, None)."""
    raw = data.get("agent_transcript_path") or data.get("transcript_path")
    if not isinstance(raw, str):
        return None, None
    aid = data.get("agent_id")
    try:
        path = Path(raw).resolve()
        if aid:
            if not isinstance(aid, str) or not AGENT_ID.fullmatch(aid):
                return None, None
            # Alt ajan hook'u üst transcript'i gösterebilir: çocuğa yalnız kendi dosyası.
            path = subagent_transcript(path, aid)
            if path is None:
                return None, None
        if path.suffix != ".jsonl" or not path.is_relative_to(transcripts_root()) or not path.is_file():
            return None, None
    except (OSError, ValueError, RuntimeError):
        return None, None
    return path, (aid or None)


@contextlib.contextmanager
def state_lock(session, wait=1.0):
    """Paralel hook'lar (ana ajan + alt ajanlar) aynı oturum durumunu yazar: kısa, süre sınırlı kilit (hook'u bloklamaz)."""
    handle = None
    if fcntl is None:
        yield True
        return
    try:
        path = state_path(session).with_suffix(".lock")
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        handle = open(path, "a")
        deadline = time.monotonic() + wait
        while True:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() > deadline:
                    handle.close()
                    handle = None
                    break
                time.sleep(0.02)
    except OSError:
        if handle:
            handle.close()
        handle = None
    try:
        yield handle is not None
    finally:
        if handle:
            handle.close()  # kilit dosya kapanınca bırakılır


def scan_transcript(path, state, aid=None):
    """Yeni satırlardan istek başına sayaç ve modeli çıkarır. Döner: (kayıtlar, bu transcript'in son doğrulanmış modeli)."""
    offsets, models, key_path = state.setdefault("offsets", {}), state.setdefault("models", {}), str(path)
    size = path.stat().st_size
    start = offsets.get(key_path, 0)
    if start > size:
        start = 0
    start = max(start, size - 2_000_000)
    with path.open("rb") as f:
        f.seek(start)
        chunk = f.read(2_000_000)
    # Yarım kalmış son satır bir sonraki çalıştırmada okunur.
    end = chunk.rfind(b"\n")
    lines = chunk[: end + 1].splitlines() if end >= 0 else []
    offsets[key_path] = start + end + 1 if end >= 0 else start
    records = {}
    for line in lines:
        if b"assistant" not in line:
            continue
        try:
            row = json.loads(line)
        except (ValueError, UnicodeError):
            continue
        message = row.get("message") if isinstance(row, dict) and row.get("type") == "assistant" else None
        if not isinstance(message, dict):
            continue
        if aid and row.get("agentId") not in (None, aid):
            continue  # başka bir ajanın satırı: modeli bu ajana yazılmaz
        model = model_name(message.get("model"))
        if not model:
            continue  # "<synthetic>" vb. gerçek model yanıtı değildir
        models[key_path] = model
        rid = row.get("requestId") if isinstance(row.get("requestId"), str) and row.get("requestId") else None
        mid = message.get("id") if isinstance(message.get("id"), str) and message.get("id") else None
        measured = usage(message.get("usage"))
        if not (rid or mid) or not measured:
            continue
        key = identifier("req:" + rid) if rid else identifier("msg:" + mid)
        previous = records.get(key, {})
        for k, v in measured.items():
            previous[k] = max(v, previous.get(k, 0))
        previous["model"] = model
        effort = effort_name(row.get("effort")) or effort_name(row.get("perTurnEffort"))
        if effort:
            previous["effort"] = effort  # ajanın KENDİ satırındaki gerçek efor; istenen efor ayrı alandır
        when = row_time(row.get("timestamp"))
        if when and when > previous.get("at", ""):
            previous["at"] = when  # ölçümün gerçek zamanı: eski/geri doldurulan ölçüm "şimdi çalışıyor" gibi görünmez
        records[key] = previous
    return records, models.get(key_path)


def row_time(value):
    """Transcript satır zamanı (ISO-8601) → UTC ISO; geçersizse None."""
    if not isinstance(value, str) or len(value) > 40:
        return None
    try:
        parsed = datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(datetime.timezone.utc).isoformat(timespec="milliseconds")


def usage_events(project, session_id, aid, records, state, agent_name=None, limit=OWN_USAGE_LIMIT, requested=None):
    sent = state.setdefault("sent", {})
    fresh = [(k, {f: v for f, v in m.items() if f != "at"}, m.get("at")) for k, m in records.items()]
    fresh = [item for item in fresh if sent.get(item[0]) != item[1]][-limit:]
    session, agent = identifier(session_id), identifier(aid)
    result = []
    for key, measured, when in fresh:
        sent[key] = measured
        event = {"kind": "telemetry", "project": project, "src": "claude", "event": "usage", "usage_key": key,
                 "usage_src": "transcript", "id": uuid.uuid4().hex, "at": when or now(), **measured}
        if session:
            event["session"] = session
        if agent:
            event["agent"] = agent
        if agent and agent_name:
            event["agentName"] = agent_name
        if agent and requested:
            event.update(requested)  # requestedModel / requestedEffort: yalnız istenen değer, gerçek model değil
        result.append(event)
    return result


def meta_info(path):
    """Alt ajan meta.json: (agentType, {requestedModel, requestedEffort}). pickedEffortModel ÜST ajanın modelidir: okunmaz.
    İstenen değerler gerçek model/efor yerine geçmez; ayrı alanlarla gider."""
    try:
        meta = json.loads(path.with_suffix(".meta.json").read_text())
    except (OSError, ValueError, UnicodeError):
        return None, {}
    if not isinstance(meta, dict):
        return None, {}
    requested = {}
    model, effort = requested_model_name(meta.get("model")), effort_name(meta.get("effort"))
    if model:
        requested["requestedModel"] = model
    if effort:
        requested["requestedEffort"] = effort
    return agent_type_name(meta.get("agentType")), requested


def meta_agent_name(path):
    return meta_info(path)[0]


def subagent_backfill(project, session_id, main_path, state):
    """Ana ajan hook'unda aynı oturumun alt ajan transcript'lerini tarar: eski/bitmiş alt ajanlar da kendi modelini alır."""
    folder = main_path.with_suffix("") / "subagents"
    try:
        files = sorted(folder.glob("agent-*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)[:BACKFILL_FILES]
    except OSError:
        return []
    offsets, root, out = state.setdefault("offsets", {}), transcripts_root(), []
    for p in files:
        aid = p.name[len("agent-"):-len(".jsonl")]
        if len(out) >= BACKFILL_LIMIT or not AGENT_ID.fullmatch(aid):
            continue
        try:
            p = p.resolve()
            if not p.is_relative_to(root) or p.stat().st_size <= offsets.get(str(p), 0):
                continue
            records, _ = scan_transcript(p, state, aid)
        except (OSError, ValueError, RuntimeError):
            continue
        agent_name, requested = meta_info(p)
        out += usage_events(project, session_id, aid, records, state, agent_name, BACKFILL_LIMIT - len(out), requested)
    return out


# Transcript diske tamponlu yazılır: ajanın ilk araç çağrısında yanıt satırı henüz dosyada olmayabilir. Model bilinmiyorsa ve
# bu hook anında yanıt satırının var olması gerekiyorsa (araç/durma hook'ları) dosyanın büyümesi kısa ve sınırlı süre beklenir.
# Bekleme kilit tutmadan yapılır; model bulununca biter, ajan başına pratikte yalnız ilk hook'ta olur. 0 = kapalı.
MODEL_WAIT_HOOKS = {"PreToolUse", "PostToolUse", "PostToolUseFailure", "Stop", "SubagentStop"}


def model_wait_seconds():
    try:
        return max(0.0, min(3.0, int(os.environ.get("NEXUS_MODEL_WAIT_MS", "1500")) / 1000))
    except ValueError:
        return 1.5


def collect_transcripts(project, data, path, aid):
    session = data.get("session_id")
    with state_lock(session) as locked:
        if not locked:  # kilit alınamadı: durumu bozmadan yalnız bilinen modeli kullan
            return [], load_state(session).get("models", {}).get(str(path))
        state = load_state(session)
        try:
            records, model = scan_transcript(path, state, aid)
        except OSError:
            return [], None
        name, requested = None, {}
        if aid:
            meta_name, requested = meta_info(path)
            name = agent_type_name(data.get("agent_type")) or meta_name
        events = usage_events(project, session, aid, records, state, name, requested=requested)
        if not aid:
            events += subagent_backfill(project, session, path, state)
        if len(state.get("sent", {})) > 5000:
            state["sent"] = dict(list(state["sent"].items())[-2000:])
        save_state(session, state)
    return events, model


def claude_transcripts(project, data):
    """Döner: (usage olayları, hook'u tetikleyen ajanın kendi transcript'inden doğrulanmış modeli ya da None)."""
    if not transcript_enabled():
        return [], None
    path, aid = own_transcript(data)
    if path is None:
        return [], None
    events, model = collect_transcripts(project, data, path, aid)
    wait = model_wait_seconds() if data.get("hook_event_name") in MODEL_WAIT_HOOKS else 0
    if model is None and wait:
        deadline, size = time.monotonic() + wait, path.stat().st_size
        while model is None and time.monotonic() < deadline:
            time.sleep(0.05)
            try:
                grown = path.stat().st_size
            except OSError:
                break
            if grown != size:
                size = grown
                more, model = collect_transcripts(project, data, path, aid)
                events += more
    return events, model


def claude_usage(project, data):
    """Geriye uyumluluk: yalnız usage olayları."""
    return claude_transcripts(project, data)[0]


# ---------------------------------------------------------------- gönderim
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def delivery_status(events):
    """Only non-sensitive counters/status. Never emit credentials, headers, payload or exception text."""
    result = {"status": "no_events", "http": None, "accepted": 0, "duplicates": 0, "rejected": 0}
    if not events:
        return result
    key = os.environ.get("NEXUS_INGEST_KEY", "")
    headers = {"Content-Type": "application/json", "User-Agent": "NEXUS/4.2"}
    if re.fullmatch(r"[0-9a-f]{48}", key):
        headers["Authorization"] = "Bearer " + key
    elif os.environ.get("NEXUS_NETWORK_AUTH") != "1":
        result["status"] = "invalid_key_format" if key else "missing_auth_config"
        return result
    endpoint = os.environ.get("NEXUS_INGEST_URL", ENDPOINT)
    url = urlsplit(endpoint)
    if not (
        (url.scheme == "https" and bool(url.hostname) or url.scheme == "http" and url.hostname == "127.0.0.1") and url.path == "/api/events"
        and not (url.username or url.password or url.query or url.fragment)
    ):
        result["status"] = "invalid_endpoint"
        return result
    result["status"] = "ok"
    for i in range(0, len(events), 50):
        batch = events[i:i + 50]
        req = urllib.request.Request(endpoint, data=json.dumps(batch).encode(), headers=headers, method="POST")
        try:
            with urllib.request.build_opener(NoRedirect).open(req, timeout=3) as res:
                result["http"] = res.status
                response = json.loads(res.read(65536))
                fields = [response.get(k) for k in ("accepted", "duplicates", "rejected")] if isinstance(response, dict) else []
                if len(fields) != 3 or any(type(v) is not int or v < 0 for v in fields) or sum(fields) != len(batch):
                    result["status"] = "invalid_response"
                    return result
                for k, v in zip(("accepted", "duplicates", "rejected"), fields):
                    result[k] += v
                if fields[2]:
                    result["status"] = "rejected"
        except urllib.error.HTTPError as exc:
            result["http"] = exc.code
            result["status"] = {401: "unauthorized", 403: "forbidden", 429: "rate_limited"}.get(exc.code, "http_error")
            return result
        except (OSError, ValueError, TypeError):
            result["status"] = "transport_or_response_error"
            return result
    return result


def send(events):
    return delivery_status(events)["status"] == "ok"


def record_delivery(src, hook, result):
    """Bounded local diagnostic, no payload/paths/keys. Never blocks the hook."""
    safe_hook = hook if isinstance(hook, str) and hook in EVENTS else "unknown"
    row = {"at": now(), "src": src, "hook": safe_hook, **result}
    try:
        base = Path(os.environ.get("NEXUS_STATE_DIR") or str(Path(tempfile.gettempdir()) / "nexus-state"))
        base.mkdir(parents=True, exist_ok=True, mode=0o700)
        with tempfile.NamedTemporaryFile(mode="w", dir=base, prefix=".delivery-", delete=False) as handle:
            tmp = Path(handle.name)
            json.dump(row, handle)
        tmp.replace(base / ("delivery-" + src + ".json"))
    except OSError:
        pass
    if result["status"] not in ("ok", "no_events"):
        print("[NEXUS] " + src + " " + safe_hook + ": " + result["status"] +
              (" HTTP " + str(result["http"]) if result.get("http") is not None else ""), file=sys.stderr)


def log_delivery(src, hook, result, events, keep=400):
    """Sınırlı yerel tanı günlüğü (canlı doğrulama için): olay türü, ajan özeti (hash), model adı ve sunucu yanıt sayaçları.
    Yol, içerik, anahtar veya başlık yazılmaz. Kapatmak için NEXUS_DELIVERY_LOG=0."""
    if os.environ.get("NEXUS_DELIVERY_LOG") == "0":
        return
    row = {"at": now(), "hook": hook if hook in EVENTS else "unknown", "status": result.get("status"),
           "http": result.get("http"), "accepted": result.get("accepted", 0), "rejected": result.get("rejected", 0),
           "events": [{k: e[k] for k in ("id", "event", "session", "agent", "agentName", "model", "effort", "requestedModel", "requestedEffort", "usage_src", "at") if k in e}
                      for e in events[:60]]}
    try:
        base = Path(os.environ.get("NEXUS_STATE_DIR") or str(Path(tempfile.gettempdir()) / "nexus-state"))
        base.mkdir(parents=True, exist_ok=True, mode=0o700)
        path = base / ("delivery-log-" + src + ".jsonl")
        fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
        with os.fdopen(fd, "a") as f:
            f.write(json.dumps(row) + "\n")
        if path.stat().st_size > 400_000:
            lines = path.read_text().splitlines()[-keep:]
            tmp = path.with_suffix(".tmp")
            tmp.write_text("\n".join(lines) + "\n")
            tmp.replace(path)
    except OSError:
        pass


def spawn_graph_sync():
    """Oturum başı/sonu: bilgi ağı değiştiyse arka planda güncelle (hook'u bloklamaz; kimlik yoksa hiçbir şey yapmaz)."""
    script = Path(__file__).resolve().parent / "graph_sync.py"
    if os.environ.get("NEXUS_GRAPH_SYNC") == "0" or not script.is_file():
        return
    try:
        subprocess.Popen([sys.executable, str(script), "--auto"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True)
    except OSError:
        pass


def main():
    p = argparse.ArgumentParser()
    p.add_argument("project", nargs="?", default="auto")
    p.add_argument("src", choices=["claude", "codex"])
    args = p.parse_args()
    try:
        raw = sys.stdin.buffer.read(2_000_001)
        if len(raw) <= 2_000_000:
            data = json.loads(raw)
            project, root = (args.project, None)
            if isinstance(data, dict):
                detected, droot = detect_project(data.get("cwd") or os.getcwd())
                if args.project == "auto":
                    project, root = detected, droot
                elif detected and detected.casefold() == args.project.casefold():
                    root = droot
                else:
                    project = None  # farklı depodan gelen hook başka projenin adına yazılmaz
            if project and isinstance(data, dict):
                usage_ev, own_model = [], None
                if args.src == "claude":
                    try:
                        usage_ev, own_model = claude_transcripts(project, data)
                    except Exception:  # transcript şeması kararlı API değil; hook asla bozulmaz
                        usage_ev, own_model = [], None
                events = normalize(project, args.src, data, root)
                if own_model and not data.get("agent_id"):
                    # Ana ajanın olayları kendi transcript'indeki gerçek modelle işaretlenir (en erken hook'tan itibaren).
                    # Alt ajan olaylarına model eklenmez; alt ajan modelini yalnız kendi transcript ölçümü (usage) taşır.
                    for e in events:
                        e["model"] = own_model
                events += usage_ev
                result = delivery_status(events)
                record_delivery(args.src, data.get("hook_event_name"), result)
                log_delivery(args.src, data.get("hook_event_name"), result, events)
                if data.get("hook_event_name") in ("SessionStart", "Stop", "SessionEnd"):
                    spawn_graph_sync()
            else:
                record_delivery(args.src, None, {"status": "project_not_detected", "http": None})
        else:
            record_delivery(args.src, None, {"status": "input_too_large", "http": None})
    except (OSError, ValueError, TypeError):
        record_delivery(args.src, None, {"status": "invalid_hook_input", "http": None})
    print("{}")  # Stop ve SubagentStop hook'ları stdout'ta geçerli JSON bekler.


if __name__ == "__main__":
    main()
