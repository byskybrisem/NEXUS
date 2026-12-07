#!/usr/bin/env python3
"""Opt-in connection installer for a single Git project. Secrets stay outside Git."""
import argparse
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import stat
import subprocess
import sys
import tempfile
import tomllib
from urllib.parse import urlsplit

import bootstrap
import telemetry

HERE = Path(__file__).resolve().parent

def endpoint(raw):
    url = urlsplit(raw)
    if not url.hostname or url.username or url.password or url.query or url.fragment:
        raise ValueError("Use your own HTTPS server URL or loopback HTTP.")
    if url.scheme != "https" and not (url.scheme == "http" and url.hostname == "127.0.0.1"):
        raise ValueError("Only HTTPS or 127.0.0.1 HTTP is allowed.")
    if url.path not in ("", "/", "/api/events"):
        raise ValueError("Use a server root or /api/events.")
    return f"{url.scheme}://{url.netloc}/api/events"

def profile(root):
    base = Path(os.environ.get("NEXUS_PROFILE_DIR") or Path.home() / ".config" / "nexus-oss" / "connections").expanduser().resolve()
    return base / (hashlib.sha256(os.fsencode(root)).hexdigest() + ".json")

def hook_command(root, src):
    return " ".join(shlex.quote(str(x)) for x in (
        sys.executable, HERE / "connect.py", "hook", "--project", root,
        "--source", src, "--adapter", HERE / "telemetry.py"))

def configured_commands(root):
    for path in (root / ".claude/settings.json", root / ".codex/hooks.json", root / ".codex/config.toml"):
        if not path.exists():
            continue
        text = path.read_text()
        data = tomllib.loads(text) if path.suffix == ".toml" else json.loads(text)
        for groups in data.get("hooks", {}).values():
            if not isinstance(groups, list):
                continue
            for group in groups:
                for hook in group.get("hooks", []):
                    cmd = hook.get("command", "")
                    if "nexus/telemetry.py" in cmd or "nexus-telemetry.py" in cmd or "nexus/connect.py" in cmd:
                        yield cmd

def install(root, url, key, auto_index=True):
    root = root.resolve(strict=True)
    if root.name.casefold() in {"ai-brain", "olvex"} or not (root / ".git").exists():
        raise ValueError("Choose a separate Git project; private AI-BRAIN and OLVEX are not modified.")
    if not re.fullmatch(r"[0-9a-f]{48}", key):
        raise ValueError("Ingest key must be 48 lowercase hexadecimal characters.")
    url = endpoint(url)
    allowed = {hook_command(root, src) for src in ("claude", "codex")}
    if any(cmd not in allowed for cmd in configured_commands(root)):
        raise ValueError("Existing NEXUS hooks found. Refusing to replace another installation; use a fresh test project.")
    p = profile(root)
    p.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if p.is_symlink():
        raise ValueError("Refusing a symlinked connection file.")
    with tempfile.NamedTemporaryFile(mode="w", dir=p.parent, delete=False) as f:
        tmp = Path(f.name)
        os.fchmod(f.fileno(), 0o600)
        json.dump({"project": str(root), "endpoint": url, "key": key, "auto_index": bool(auto_index)}, f)
    try:
        tmp.replace(p)
    finally:
        tmp.unlink(missing_ok=True)
    original = bootstrap.command
    try:
        bootstrap.command = lambda src: hook_command(root, src)
        bootstrap.apply(root)
    finally:
        bootstrap.command = original
    if auto_index:
        try:
            from project_index import sync
            result = sync(root, p, force=True)
            print("Project index: " + json.dumps(result))
        except (OSError, ValueError, RuntimeError, ImportError, KeyError, subprocess.SubprocessError):
            print("Project index not ready; agent hooks will retry.")
    print("Connection installed. Restart your agent, review/approve the new project hooks, and open NEXUS.")

def run_hook(root, src, adapter):
    # No fallback to another installation's credentials or state, even if inherited.
    raw = sys.stdin.buffer.read(2_000_001)
    try:
        root = root.resolve(strict=True)
        p = profile(root)
        if p.is_symlink() or (os.name == "posix" and stat.S_IMODE(p.stat().st_mode) & 0o077):
            raise ValueError("Unsafe profile permissions.")
        cfg = json.loads(p.read_text())
        data = json.loads(raw)
        _, actual = telemetry.detect_project(data.get("cwd") or os.getcwd())
        if actual != root or cfg.get("project") != str(root) or adapter.resolve() != HERE / "telemetry.py":
            raise ValueError("Project or adapter mismatch.")
        key = cfg["key"]
        if not re.fullmatch(r"[0-9a-f]{48}", key):
            raise ValueError("Invalid key.")
        env = {k:v for k,v in os.environ.items() if not k.startswith("NEXUS_")}
        env.update(NEXUS_INGEST_KEY=key, NEXUS_INGEST_URL=endpoint(cfg["endpoint"]),
                   NEXUS_STATE_DIR=str(p.parent.parent / "state" / p.stem), NEXUS_GRAPH_SYNC="0")
        if os.environ.get("NEXUS_CLAUDE_TRANSCRIPT") == "0":
            env["NEXUS_CLAUDE_TRANSCRIPT"] = "0"
        subprocess.run([sys.executable, str(adapter), "auto", src], input=raw, env=env,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=4)
        event = data.get("hook_event_name")
        if cfg.get("auto_index") is True and (event in ("SessionStart", "SessionEnd", "Stop") or
                (event == "PostToolUse" and data.get("tool_name") in ("Write", "Edit", "MultiEdit", "apply_patch", "Bash"))):
            cmd = [sys.executable, str(HERE / "project_index.py"), str(root), "--profile", str(p)]
            if event in ("SessionEnd", "Stop"):
                cmd.append("--force")
            subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             start_new_session=True, close_fds=True)
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        pass  # monitoring must not break the coding agent
    print("{}")

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="mode", required=True)
    setup = sub.add_parser("install")
    setup.add_argument("project", type=Path)
    setup.add_argument("--url", required=True)
    setup.add_argument("--no-index", action="store_true", help="Disable automatic project graph uploads")
    hook = sub.add_parser("hook")
    hook.add_argument("--project", type=Path, required=True)
    hook.add_argument("--source", choices=("claude", "codex"), required=True)
    hook.add_argument("--adapter", type=Path, required=True)
    a = parser.parse_args()
    if a.mode == "hook":
        run_hook(a.project, a.source, a.adapter)
    else:
        try:
            install(a.project, a.url, os.environ.get("NEXUS_CONNECT_KEY") or getpass.getpass("Ingest key (not echoed): "), auto_index=not a.no_index)
        except (OSError, ValueError, TypeError, KeyError) as exc:
            parser.exit(2, f"Connection not installed: {exc}\n")

if __name__ == "__main__":
    main()
