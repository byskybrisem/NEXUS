#!/usr/bin/env python3
"""Build and run a private, loopback-only NEXUS instance for one Git project."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import webbrowser

if sys.version_info < (3, 11):
    raise SystemExit("NEXUS requires Python 3.11 or newer.")
import connect

HERE = Path(__file__).resolve().parent
CONFIG_ROOT = Path(os.environ.get("NEXUS_LOCAL_DIR", str(Path.home() / ".config/nexus-oss/local"))).expanduser()

def checked_project(path):
    result = subprocess.run(["git", "-C", str(path), "rev-parse", "--show-toplevel"],
                            check=True, capture_output=True, text=True)
    root = Path(result.stdout.strip()).resolve(strict=True)
    if root.name.casefold() in {"ai-brain", "olvex"}:
        raise ValueError("Choose a separate project; this installer does not change AI-BRAIN or OLVEX.")
    if root == HERE.parent:
        raise ValueError("Pass the Git project you want to monitor, not the NEXUS source checkout.")
    allowed = {connect.hook_command(root, src) for src in ("claude", "codex")}
    if any(cmd not in allowed for cmd in connect.configured_commands(root)):
        raise ValueError("Existing NEXUS hooks found. Choose a separate project to avoid changing another installation.")
    return root

def private_write(path, text):
    if path.is_symlink():
        raise ValueError("Refusing symlink: " + str(path))
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        os.fchmod(f.fileno(), 0o600)
        f.write(text)
    try:
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)

def local_config(root):
    runtime = CONFIG_ROOT.resolve() / hashlib.sha256(os.fsencode(root)).hexdigest()
    runtime.mkdir(mode=0o700, parents=True, exist_ok=True)
    if runtime.is_symlink() or stat.S_IMODE(runtime.stat().st_mode) & 0o077:
        raise ValueError("Runtime directory must be private: " + str(runtime))
    keyfile = runtime / ".dev.vars"
    if keyfile.exists():
        if keyfile.is_symlink() or stat.S_IMODE(keyfile.stat().st_mode) & 0o077:
            raise ValueError("Unsafe local credential file.")
        keys = dict(line.split("=",1) for line in keyfile.read_text().splitlines() if line)
    else:
        keys = {k:secrets.token_hex(24) for k in ("INGEST_KEY","VIEW_KEY","LINK_KEY_CLAUDE","LINK_KEY_CODEX","LINK_KEY_CHATGPT")}
        private_write(keyfile, "".join(f"{k}={v}\n" for k,v in keys.items()))
    if any(not re.fullmatch(r"[0-9a-f]{48}", keys.get(k,"")) for k in ("INGEST_KEY","VIEW_KEY")) or keys["INGEST_KEY"] == keys["VIEW_KEY"]:
        raise ValueError("Invalid or reused local credentials.")
    config = runtime / "wrangler.toml"
    private_write(config, 'name = "nexus-local"\nmain = ' + json.dumps(str(HERE / "worker.mjs")) +
                  '\ncompatibility_date = "2026-01-01"\nworkers_dev = false\n\n[[durable_objects.bindings]]\nname = "HUB"\nclass_name = "NexusHub"\n\n[[migrations]]\ntag = "v1"\nnew_sqlite_classes = ["NexusHub"]\n')
    return runtime, config, keys

def request(base, path, body=None, headers=None):
    headers = dict(headers or {})
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(base+path, data=None if body is None else json.dumps(body).encode(), headers=headers)
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=3) as response:
        return json.load(response), response.headers

def port_available(port):
    with socket.socket() as s:
        s.bind(("127.0.0.1", port))

def stop(proc):
    if proc.poll() is None:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", nargs="?", type=Path, default=Path.cwd())
    parser.add_argument("--port",type=int,default=8797)
    parser.add_argument("--no-browser",action="store_true")
    parser.add_argument("--no-index",action="store_true")
    args=parser.parse_args()
    if os.name != "posix":
        parser.exit(2,"Use Linux, macOS or WSL. Native Windows is not supported by this installer.\n")
    if not 1024 <= args.port <= 65535:
        parser.exit(2,"Choose a port between 1024 and 65535.\n")
    proc=None
    try:
        for cmd in ("git","node","npm"):
            if not shutil.which(cmd):
                raise ValueError(f"Install {cmd} first; no system packages are installed automatically.")
        ver=subprocess.check_output(["node","--version"],text=True).strip()
        if int(ver.lstrip("v").split(".")[0]) < 22:
            raise ValueError("Node.js 22 or newer is required.")
        root=checked_project(args.project)
        port_available(args.port)
        runtime, config, keys=local_config(root)
        print("Installing locked NEXUS dependencies and building the application…",flush=True)
        subprocess.run(["npm","ci"],cwd=HERE,check=True)
        subprocess.run(["node","build.mjs","--obsidian"],cwd=HERE,check=True)
        # No Cloudflare account/token is needed. Do not inherit unrelated production credentials.
        env={k:v for k,v in os.environ.items() if not k.startswith(("CLOUDFLARE_","CF_","NEXUS_"))}
        env["WRANGLER_SEND_METRICS"]="false"
        base=f"http://127.0.0.1:{args.port}"
        port_available(args.port)
        log=runtime/"server.log"
        if log.is_symlink():
            raise ValueError("Refusing symlinked server log.")
        fd=os.open(log,os.O_WRONLY|os.O_CREAT|os.O_TRUNC|getattr(os,"O_NOFOLLOW",0),0o600)
        with os.fdopen(fd,"w") as output:
            proc=subprocess.Popen(["node",str(HERE/"node_modules/wrangler/bin/wrangler.js"),"dev",
                "--config",str(config),"--local","--ip","127.0.0.1","--port",str(args.port),
                "--persist-to",str(runtime/"storage")],cwd=HERE,env=env,stdout=output,stderr=subprocess.STDOUT,start_new_session=True)
            deadline=time.monotonic()+90
            while time.monotonic()<deadline:
                if proc.poll() is not None:
                    raise RuntimeError("Local Worker exited; see "+str(log))
                try:
                    health,_=request(base,"/health")
                    if health.get("service")=="nexus":
                        login,headers=request(base,"/api/login",{"key":keys["VIEW_KEY"]},{"Origin":base})
                        if headers.get("Set-Cookie"):
                            break
                except (OSError,ValueError,urllib.error.URLError):
                    pass
                time.sleep(.5)
            else:
                raise RuntimeError("Local Worker did not become ready; see "+str(log))
            connect.install(root,base,keys["INGEST_KEY"],auto_index=not args.no_index)
            print(f"NEXUS READY: {base}",flush=True)
            print("Viewing key: "+keys["VIEW_KEY"],flush=True)
            print("Restart Claude Code/Codex and review or approve the new project hooks when prompted.",flush=True)
            print("Keep this terminal open. Ctrl+C stops only this local server.",flush=True)
            if not args.no_browser:
                with contextlib.suppress(Exception):
                    webbrowser.open(base)
            return proc.wait()
    except KeyboardInterrupt:
        return 0
    except (OSError,ValueError,RuntimeError,subprocess.CalledProcessError) as exc:
        print(f"NEXUS setup failed: {exc}",file=sys.stderr,flush=True)
        return 1
    finally:
        if proc is not None:
            stop(proc)

if __name__=="__main__":
    signal.signal(signal.SIGTERM,lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    sys.exit(main())
