#!/usr/bin/env python3
"""Project-local, incremental source graph. Only relative filenames and edges leave the machine."""
import argparse
import ast
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import posixpath
import re
import stat
import subprocess
import tempfile
import time
import urllib.request

import telemetry as T

MAX_FILES=4000
MAX_EDGES=20000
MAX_BYTES=750000
MAX_SOURCE=256000
MAX_TOTAL_READ=32000000
SKIP={"node_modules","vendor","dist","build","coverage","target","__pycache__","venv","Pods","DerivedData"}
EXT={".py",".js",".jsx",".ts",".tsx",".mjs",".cjs",".mts",".cts",".json",".md",".mdx",".toml",".yaml",".yml",".css",".scss",".html",".sql",".go",".rs",".java",".kt",".swift",".c",".h",".cpp",".hpp",".rb",".php",".sh",".vue",".svelte",".txt"}
JS={".js",".jsx",".ts",".tsx",".mjs",".cjs",".mts",".cts"}
# Deliberately limited to explicit static local imports, not runtime resolution or package dependencies.
IMPORT=re.compile(r"""(?m)^\s*(?:import|export)\s+(?:(?:[^;\n'"]+?)\s+from\s+)?['"](\.{1,2}/[^'"\r\n]+)['"]""")
REQUIRE=re.compile(r"""(?m)^\s*(?:(?:const|let|var)\s+[^=\n]+=\s*)?require\(\s*['"](\.{1,2}/[^'"\r\n]+)['"]\s*\)""")
PATH=re.compile(r"[\w./@()+ -]{1,200}")
def safe_name(project,rel):
    parts=PurePosixPath(rel).parts
    return bool(parts and all(x not in (".","..") and x not in SKIP and not x.lower().startswith("olvex") for x in parts)
                and not T.is_private(rel) and PATH.fullmatch(project+"/"+rel)
                and Path(rel).suffix.lower() in EXT)

def files(root,project):
    # Git ignored files are excluded, even if already tracked. No shell or repository content execution.
    raw=subprocess.check_output(["git","-C",str(root),"ls-files","-z","--cached","--others","--exclude-standard"],timeout=15)
    ignored=subprocess.check_output(["git","-C",str(root),"ls-files","-z","--cached","--ignored","--exclude-standard"],timeout=15)
    excluded=set(ignored.split(b"\0"))
    for item in sorted(set(raw.split(b"\0"))-excluded):
        if not item: continue
        try:
            rel=item.decode("utf-8")
            if not safe_name(project,rel): continue
            file=root/rel
            if file.resolve(strict=True)!=file or not file.is_file(): continue
            info=file.stat()
            if not stat.S_ISREG(info.st_mode): continue
            yield rel,file,info
        except (OSError,UnicodeError,ValueError,RuntimeError): continue

def imports(rel,source):
    ext=Path(rel).suffix.lower()
    if ext in JS:
        # Ignore comment lines; multiline/dynamic imports and aliases are intentionally not resolved.
        source=re.sub(r"/\*[\s\S]*?\*/","",source)
        return [["js",m] for m in IMPORT.findall(source)+REQUIRE.findall(source)][:200]
    if ext==".py":
        try: tree=ast.parse(source)
        except (SyntaxError,ValueError,RecursionError): return []
        out=[]
        for node in ast.walk(tree):
            if isinstance(node,ast.Import): out.extend(["py",a.name,0] for a in node.names)
            if isinstance(node,ast.ImportFrom):
                module=node.module or ""
                if module: out.append(["py",module,node.level])
                for a in node.names:
                    if a.name!="*": out.append(["py",(module+"." if module else "")+a.name,node.level])
        return out[:200]
    return []

def resolve_import(rel,spec,names):
    if spec[0]=="js":
        base=posixpath.normpath(posixpath.join(posixpath.dirname(rel),spec[1]))
        candidates=[base]+[base+e for e in sorted(JS)]+[base+"/index"+e for e in sorted(JS)]
        if base.endswith(".js"): candidates += [base[:-3]+".ts",base[:-3]+".tsx"]
    else:
        _,module,level=spec
        if level:
            parent=PurePosixPath(rel).parent
            for _ in range(level-1): parent=parent.parent
            base=posixpath.normpath(str(parent/module.replace(".","/")))
            roots=[base]
        else: roots=[module.replace(".","/"),"src/"+module.replace(".","/")]
        candidates=[x+suffix for x in roots for suffix in (".py","/__init__.py")]
    return next((p for p in candidates if p in names and p!=rel),None)

def build(root,cache=None):
    project=root.name
    if not T.valid_project(project): raise ValueError("Unsupported project name")
    previous=cache or {}; current={}; truncated=False; parsed=0; total=0
    for rel,path,info in files(root,project):
        if len(current)>=MAX_FILES: truncated=True;break
        fingerprint=[info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_ctime_ns]
        old=previous.get(rel,{})
        if old.get("stat")==fingerprint and old.get("complete"):
            current[rel]=old;continue
        refs=[];complete=True
        if path.suffix.lower() in JS|{".py"} and info.st_size<=MAX_SOURCE:
            if total+info.st_size>MAX_TOTAL_READ: complete=False;truncated=True
            else:
                try:
                    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
                    with os.fdopen(fd,"rb") as f: raw=f.read(MAX_SOURCE+1)
                    total+=len(raw)
                    if len(raw)<=MAX_SOURCE: refs=imports(rel,raw.decode("utf-8"));parsed+=1
                except (OSError,UnicodeError,ValueError,RecursionError): pass
        current[rel]={"stat":fingerprint,"imports":refs,"complete":complete}
    names=set(current); ordered=sorted(names); ids={p:i for i,p in enumerate(ordered)}
    nodes=[{"path":project+"/"+p,"kind":"note" if Path(p).suffix.lower() in {".md",".mdx",".txt"} else "code","label":PurePosixPath(p).name[:120]} for p in ordered]
    edges=set()
    for p in ordered:
        for spec in current[p]["imports"]:
            target=resolve_import(p,spec,names)
            if target is not None: edges.add((ids[p],ids[target],1))
    if len(edges)>MAX_EDGES: truncated=True
    edges=sorted(edges)[:MAX_EDGES]
    graph={"project":project,"aliases":[],"nodes":nodes,"edges":edges,"x":[],"truncated":int(truncated)}
    while len(json.dumps(graph,ensure_ascii=False).encode())>MAX_BYTES:
        graph["truncated"]=1
        n=max(0,int(len(graph["nodes"])*.8))
        graph["nodes"]=graph["nodes"][:n];graph["edges"]=[e for e in graph["edges"] if e[0]<n and e[1]<n]
    graph["hash"]=hashlib.sha256(json.dumps(graph,sort_keys=True,ensure_ascii=False).encode()).hexdigest()[:20]
    return graph,current,parsed

def atomic(path,body):
    with tempfile.NamedTemporaryFile(mode="w",dir=path.parent,delete=False) as f:
        tmp=Path(f.name);os.fchmod(f.fileno(),0o600);json.dump(body,f,ensure_ascii=False)
    try: tmp.replace(path)
    finally: tmp.unlink(missing_ok=True)

def sync(root,profile_path,force=False):
    root=root.resolve(strict=True)
    if root.name.casefold() in {"ai-brain","olvex"}: raise ValueError("Private workspace excluded")
    if profile_path.is_symlink() or stat.S_IMODE(profile_path.stat().st_mode)&0o077: raise ValueError("Unsafe profile")
    cfg=json.loads(profile_path.read_text())
    if cfg.get("project")!=str(root) or cfg.get("auto_index") is not True: return {"status":"disabled"}
    from connect import endpoint
    url=endpoint(cfg["endpoint"]).rsplit("/api/events",1)[0]+"/api/graph"
    key=cfg["key"]
    if not re.fullmatch(r"[0-9a-f]{48}",key): raise ValueError("Invalid key")
    folder=profile_path.parent.parent/"index"/profile_path.stem
    folder.mkdir(parents=True,mode=0o700,exist_ok=True)
    if folder.is_symlink() or stat.S_IMODE(folder.stat().st_mode)&0o077: raise ValueError("Unsafe index directory")
    with os.fdopen(os.open(folder/"lock",os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600),"w") as lock:
        try: fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError: return {"status":"busy"}
        sf=folder/"state.json"
        try: state=json.loads(sf.read_text()) if not sf.is_symlink() else {}
        except (OSError,ValueError): state={}
        now=time.time()
        if not force and now-state.get("checked",0)<15: return {"status":"throttled"}
        graph,cache,parsed=build(root,state.get("files"))
        previous=state.get("uploaded")
        dest=hashlib.sha256((url+"\0"+key).encode()).hexdigest()
        changed=previous!=[dest,graph["hash"]]
        if changed:
            # Partial update is essential: never replace or delete other projects' graphs.
            req=urllib.request.Request(url,data=json.dumps({"graphs":[graph],"complete":False},ensure_ascii=False).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+key},method="POST")
            try:
                with urllib.request.build_opener(urllib.request.ProxyHandler({}),T.NoRedirect).open(req,timeout=8) as res:
                    result=json.load(res)
                    if not (graph["project"] in result.get("changed",[]) or result.get("unchanged")==1): raise ValueError("Unconfirmed graph")
                previous=[dest,graph["hash"]]
            except (OSError,ValueError): pass
        atomic(sf,{"checked":now,"files":cache,"uploaded":previous})
        return {"status":"ok" if previous==[dest,graph["hash"]] else "retry","nodes":len(graph["nodes"]),"edges":len(graph["edges"]),"parsed":parsed,"truncated":bool(graph["truncated"])}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("project",type=Path);p.add_argument("--profile",type=Path,required=True);p.add_argument("--force",action="store_true")
    a=p.parse_args()
    try: print(json.dumps(sync(a.project,a.profile,a.force)))
    except (OSError,ValueError,RuntimeError,KeyError,subprocess.SubprocessError): return 1
    return 0
if __name__=="__main__": raise SystemExit(main())
