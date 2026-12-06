#!/usr/bin/env python3
"""Yeni projelere NEXUS (ve mevcut brain-index) hook'larını idempotent biçimde ekler.

  bootstrap.py apply <depo_dizini>   .claude/settings.json ve Codex hook dosyasını (.codex/hooks.json varsa o, yoksa .codex/config.toml) birleştirir
  bootstrap.py discover              yetkili GitHub depolarından NEXUS hook'u olmayanları listeler (salt okunur)

Mevcut hook'lar ve ayarlar korunur; yalnızca NEXUS girişleri eklenir. OLVEX her zaman atlanır.
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path

BLOCKED = {"olvex"}
MARK_BEGIN, MARK_END = "# >>> nexus (managed) >>>", "# <<< nexus (managed) <<<"
CLAUDE_EVENTS = {
    "SessionStart": None, "SessionEnd": None, "UserPromptSubmit": None, "Stop": None,
    "SubagentStart": "*", "SubagentStop": "*", "PreToolUse": "*", "PostToolUse": "*", "PostToolUseFailure": "*",
}
CODEX_EVENTS = {"SessionStart": None, "UserPromptSubmit": None, "Stop": None, "PreToolUse": "*", "PostToolUse": "*", "PostModelRequest": None, "PreModelRequest": None, "SubagentStart": None, "SubagentStop": None, "SessionEnd": None, "Interrupt": None}


def command(src):
    # Resolve the standalone checkout, never silently fall back to a private AI-BRAIN installation.
    if src == "claude":
        return "for d in \"${CLAUDE_PROJECT_DIR:-$PWD}\" \"$NEXUS_DIR\" \"${CLAUDE_PROJECT_DIR:-$PWD}/../NEXUS\" \"$HOME/NEXUS\"; do if [ -n \"$d\" ] && [ -f \"$d/nexus/telemetry.py\" ]; then NEXUS_CLAUDE_TRANSCRIPT=1 exec python3 \"$d/nexus/telemetry.py\" auto claude; fi; done; echo '{}'"
    if src == "codex":
        return "root=\"$(git rev-parse --show-toplevel 2>/dev/null || printf %s \"$PWD\")\"; for d in \"$root\" \"$NEXUS_DIR\" \"$root/../NEXUS\" \"$HOME/NEXUS\"; do if [ -n \"$d\" ] && [ -f \"$d/nexus/telemetry.py\" ]; then exec python3 \"$d/nexus/telemetry.py\" auto codex; fi; done; echo '{}'"
    raise ValueError("unknown agent source")


def has_nexus(groups):
    return any("nexus/telemetry.py" in h.get("command", "") for g in groups for h in g.get("hooks", []))


def merge_claude(path):
    data = json.loads(path.read_text()) if path.exists() else {}
    hooks = data.setdefault("hooks", {})
    added = []
    for event, matcher in CLAUDE_EVENTS.items():
        groups = hooks.setdefault(event, [])
        if has_nexus(groups):
            continue
        group = {"hooks": [{"type": "command", "command": command("claude"), "timeout": 5}]}
        if matcher:
            group = {"matcher": matcher, **group}
        groups.append(group)
        added.append(event)
    if added:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
    return added


def merge_codex_json(path):
    """Depo Codex hook'larını zaten .codex/hooks.json'da tutuyorsa aynı biçimde birleştirir (ikinci kaynak açılmaz)."""
    data = json.loads(path.read_text())
    hooks = data.setdefault("hooks", {})
    added = []
    for event, matcher in CODEX_EVENTS.items():
        groups = hooks.setdefault(event, [])
        if has_nexus(groups):
            continue
        group = {"hooks": [{"type": "command", "command": command("codex"), "timeout": 5}]}
        if matcher:
            group = {"matcher": "^(Bash|exec_command|apply_patch|Edit|Write)$" if event in ("PreToolUse", "PostToolUse") else matcher, **group}
        groups.append(group)
        added.append(event)
    if added:
        path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
    return added


def toml_str(value):
    return json.dumps(value, ensure_ascii=False)  # JSON dizgesi geçerli bir TOML temel dizgesidir


def merge_codex(path):
    text = path.read_text() if path.exists() else ""
    if "nexus/telemetry.py" in text:
        return []
    lines = [MARK_BEGIN]
    if "[hooks]" not in text:
        lines += ["[hooks]", ""]
    for event, matcher in CODEX_EVENTS.items():
        lines.append(f"[[hooks.{event}]]")
        if matcher:
            lines.append(f"matcher = {toml_str(matcher)}")
        lines += [f"[[hooks.{event}.hooks]]", 'type = "command"', f"command = {toml_str(command('codex'))}", "timeout = 5", ""]
    lines.append(MARK_END)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text.rstrip("\n") + ("\n\n" if text else "") + "\n".join(lines) + "\n")
    return list(CODEX_EVENTS)


def apply(repo):
    repo = Path(repo).resolve()
    if repo.name.lower() in BLOCKED:
        sys.exit(f"{repo.name} kapsam dışı; dokunulmadı.")
    if not (repo / ".git").exists():
        sys.exit("Git deposu değil.")
    claude = merge_claude(repo / ".claude" / "settings.json")
    codex_json = repo / ".codex" / "hooks.json"
    codex = merge_codex_json(codex_json) if codex_json.exists() else merge_codex(repo / ".codex" / "config.toml")
    print(json.dumps({"repo": repo.name, "claude_added": claude, "codex_added": codex}, ensure_ascii=False))


def gh(*args):
    return subprocess.run(["gh", "api", *args], capture_output=True, text=True, timeout=30)


def discover():
    listing = gh("-X", "GET", "user/repos", "-f", "affiliation=owner", "-f", "per_page=100", "--jq",
                 '.[] | select(.archived|not) | select(.fork|not) | .name')
    if listing.returncode:
        sys.exit("GitHub depo listesi alınamadı: " + listing.stderr.strip()[:200])
    missing = []
    for name in listing.stdout.split():
        if name.lower() in BLOCKED:
            continue
        r = gh(f"repos/{{owner}}/{name}/contents/.claude/settings.json", "--jq", ".content")
        if r.returncode or "nexus/telemetry.py" not in subprocess.run(["base64", "-d"], input=r.stdout, capture_output=True, text=True).stdout:
            missing.append(name)
    print(json.dumps({"nexus_hook_missing": missing}, ensure_ascii=False))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("discover")
    sub.add_parser("apply").add_argument("repo")
    a = p.parse_args()
    apply(a.repo) if a.cmd == "apply" else discover()
