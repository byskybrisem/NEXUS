#!/usr/bin/env python3
"""Exercise the exact quickstart command from a clean, isolated Git project."""
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import tomllib
import urllib.request

HERE=Path(__file__).resolve().parents[1]

def main():
    with tempfile.TemporaryDirectory(prefix="nexus-quickstart-") as tmp:
        root=Path(tmp)
        project=root/"QuickstartDemo"
        project.mkdir()
        subprocess.run(["git","init","-q",str(project)],check=True)
        (project/"README.md").write_text("Synthetic quickstart project\n")
        (project/"main.py").write_text("import helper\n")
        (project/"helper.py").write_text("x=1\n")
        (project/".env").write_text("PRIVATE=never-send\n")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0))
            port=sock.getsockname()[1]
        base=f"http://127.0.0.1:{port}"
        env={**os.environ,"NEXUS_LOCAL_DIR":str(root/"runtime"),"NEXUS_PROFILE_DIR":str(root/"profiles"),"NEXUS_CLAUDE_TRANSCRIPT":"0"}
        log=root/"quickstart.log"
        with log.open("w") as out:
            proc=subprocess.Popen([sys.executable,str(HERE/"quickstart.py"),str(project),"--port",str(port),"--no-browser"],env=env,stdout=out,stderr=subprocess.STDOUT)
            try:
                deadline=time.monotonic()+150
                while time.monotonic()<deadline:
                    if proc.poll() is not None:
                        raise RuntimeError("Quickstart exited early")
                    if "NEXUS READY:" in log.read_text():
                        break
                    time.sleep(.5)
                else:
                    raise RuntimeError("Quickstart timed out")
                assert "NEXUS READY: "+base in log.read_text()
                runtime=next((root/"runtime").iterdir())
                keys=dict(x.split("=",1) for x in (runtime/".dev.vars").read_text().splitlines())
                assert (runtime/".dev.vars").stat().st_mode & 0o777 == 0o600
                claude=json.loads((project/".claude/settings.json").read_text())
                codex=tomllib.loads((project/".codex/config.toml").read_text())
                for cfg in (claude,codex):
                    assert keys["INGEST_KEY"] not in json.dumps(cfg)
                    assert keys["VIEW_KEY"] not in json.dumps(cfg)
                req=urllib.request.Request(base+"/api/login",data=json.dumps({"key":keys["VIEW_KEY"]}).encode(),headers={"Content-Type":"application/json","Origin":base})
                with urllib.request.urlopen(req,timeout=5) as res:
                    cookie=res.headers["Set-Cookie"].split(";")[0]
                req=urllib.request.Request(base+"/api/graph",headers={"Cookie":cookie})
                with urllib.request.urlopen(req,timeout=5) as res:
                    graph=next(g for g in json.load(res)["graphs"] if g["project"]=="QuickstartDemo")
                paths=[n["path"] for n in graph["nodes"]]
                assert "QuickstartDemo/main.py" in paths and "QuickstartDemo/helper.py" in paths
                assert not any(".env" in p for p in paths)
                assert any(paths[e[0]]=="QuickstartDemo/main.py" and paths[e[1]]=="QuickstartDemo/helper.py" for e in graph["edges"])
                for source,cfg in (("claude",claude),("codex",codex)):
                    sid="quickstart-"+source
                    for event,extra in (("SessionStart",{"model":"claude-sonnet-5-5" if source=="claude" else "gpt-5.1-codex"}),("PostToolUse",{"tool_name":"Read","tool_input":{"file_path":str(project/"README.md")}}),("SessionEnd",{})):
                        command=cfg["hooks"][event][0]["hooks"][0]["command"]
                        p=subprocess.run(["sh","-c",command],input=json.dumps({"cwd":str(project),"session_id":sid,"hook_event_name":event,**extra}),text=True,cwd=project,env=env,capture_output=True,check=True)
                        assert json.loads(p.stdout)=={}
                    req=urllib.request.Request(base+"/api/history",headers={"Cookie":cookie})
                    with urllib.request.urlopen(req,timeout=5) as res:
                        events=json.load(res)["events"]
                    session=hashlib.sha256(sid.encode()).hexdigest()[:20]
                    mine=[e for e in events if e.get("session")==session and e.get("src")==source]
                    assert {"session_start","session_end"} <= {e.get("event") for e in mine}, source
                    if source=="claude":
                        assert any(e.get("op")=="read" and e.get("path")=="QuickstartDemo/README.md" for e in mine)
                print("Quickstart: clean project, private credentials, local Worker, Claude/Codex hook delivery — PASS")
            except Exception:
                # Do not print the viewing key or the local credential file.
                print("\n".join(x for x in log.read_text().splitlines() if not x.startswith("Viewing key:")),file=sys.stderr)
                for f in (root/"runtime").glob("*/server.log"):
                    print("\n".join(x for x in f.read_text().splitlines() if "KEY" not in x),file=sys.stderr)
                raise
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=20)

if __name__=="__main__":
    main()
