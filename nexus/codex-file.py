#!/usr/bin/env python3
"""Perform an explicitly instrumented file operation in an active Codex session."""
import argparse
import os
from pathlib import Path
import shutil
import sys
from tempfile import NamedTemporaryFile
from uuid import uuid4

from telemetry import allowed_file, detect_project, identifier, now, send, valid_project


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("operation", choices=["read", "write"])
    parser.add_argument("path")
    parser.add_argument("--project", help="atlanırsa .git bulunan depo dizin adı kullanılır")
    args = parser.parse_args()
    session = identifier(os.environ.get("CODEX_THREAD_ID") or os.environ.get("CODEX_SESSION_ID"))
    if not session:
        parser.error("an active Codex session is required")
    cwd = Path.cwd()
    project, root = detect_project(cwd)
    if args.project:
        if not valid_project(args.project):
            parser.error("project is not allowed")
        project = args.project
    if not project:
        parser.error("no git repository found for a NEXUS project")
    rel = allowed_file(project, cwd, args.path, root)
    if not rel:
        parser.error("file is outside the configured NEXUS scope")
    path = (cwd / args.path).resolve()

    if args.operation == "read":
        with path.open("rb") as source:
            shutil.copyfileobj(source, sys.stdout.buffer)
        sys.stdout.buffer.flush()
    else:
        temp = None
        try:
            with NamedTemporaryFile(dir=path.parent, delete=False) as target:
                temp = Path(target.name)
                shutil.copyfileobj(sys.stdin.buffer, target)
            if path.exists():
                shutil.copymode(path, temp)
            temp.replace(path)
        finally:
            if temp:
                temp.unlink(missing_ok=True)

    if not send([{"id": uuid4().hex, "session": session, "src": "codex",
                  "op": args.operation, "path": project + "/" + rel, "at": now()}]):
        print("NEXUS collector did not acknowledge the completed operation.", file=sys.stderr)


if __name__ == "__main__":
    main()
