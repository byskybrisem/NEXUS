#!/usr/bin/env python3
"""AI-BRAIN kasasından kalıcı bilgi ağını çıkarır ve NEXUS Worker'ına yükler.

Kaynaklar: <PROJE>/CODE-GRAPH/*.md (gerçek kaynak dosya yolu + AST ilişkileri) ve kasadaki diğer notlar
(yalnız dosya adı ve wikilink'ler). Not gövdesi, kaynak içeriği ve kimlik bilgisi gönderilmez; yalnız yol,
ad ve ilişki. Projeler kasadaki klasörlerden dinamik bulunur (sabit liste yok). OLVEX dışarıda tutulur.
Hiçbir LLM çağrısı yapılmaz.

  graph_sync.py --dry-run          özet yaz, ağ yok
  graph_sync.py --out graf.json    JSON'u dosyaya yaz
  graph_sync.py --push             Worker'a yükle (NEXUS_INGEST_KEY veya NEXUS_NETWORK_AUTH=1)
  graph_sync.py --auto             hook için: değişmediyse ve kısıt içindeyse sessizce çık
"""
import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
import time
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
import telemetry as T  # noqa: E402

VAULT_PROJECT = "AI-BRAIN"
SKIP_DIRS = {"nexus", "brain-index", "node_modules"}
PATH_OK = re.compile(r"[\w./@()+ -]{1,200}")
WIKI = re.compile(r"!?\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]")
CONN = re.compile(r"^- \[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\](?:\s*-\s*`[^`]*`)?(?:\s*\[(\w+)\])?")
MAX_NODES, MAX_NOTES, MAX_LINKS_PER_NOTE, MAX_BODY = 4000, 600, 200, 900_000


def blocked(part):
    return part.lower() in T.BLOCKED_PROJECTS or part.lower().startswith("olvex")


def valid_name(value):
    return T.valid_project(value)


def read_text(path, limit=400_000):
    try:
        if path.is_symlink() or path.stat().st_size > limit:
            return ""
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def frontmatter_source(text):
    if not text.startswith("---"):
        return None
    end = text.find("\n---", 3)
    head = text[3:end] if end > 0 else ""
    m = re.search(r"^source_file:\s*(.+)$", head, re.M)
    if not m:
        return None
    raw = m.group(1).strip()
    try:
        value = json.loads(raw) if raw.startswith('"') else raw.strip("'")
    except ValueError:
        return None
    return value if isinstance(value, str) else None


def discover_projects(vault):
    out = []
    for d in sorted(vault.iterdir()):
        if not d.is_dir() or d.is_symlink() or d.name.startswith(".") or d.name in SKIP_DIRS or blocked(d.name):
            continue
        if valid_name(d.name) and ((d / "HANDOFF.md").is_file() or (d / "CODE-GRAPH").is_dir()):
            out.append(d.name)
    return out


def load_aliases(vault, projects):
    """brain-index/projects.json dizin adlarını (ör. VAYYMATIK → vayymatik) ve küçük harf biçimini takma ad yapar."""
    aliases = {p: {p.lower()} for p in projects}
    try:
        cfg = json.loads((vault / "brain-index" / "projects.json").read_text())
        for name, meta in (cfg.get("projects") or {}).items():
            d = meta.get("dir") if isinstance(meta, dict) else None
            if name in aliases and isinstance(d, str) and valid_name(d):
                aliases[name].add(d.lower())
    except (OSError, ValueError, AttributeError):
        pass
    return {p: sorted(a - {p}) for p, a in aliases.items()}


def collect(vault):
    vault = Path(vault).resolve()
    projects = discover_projects(vault)
    aliases = load_aliases(vault, projects)
    nodes = {}          # yol -> {"path","kind","label","galaxy"}
    code_by_note = {}   # CODE-GRAPH not yolu (uzantısız) -> düğüm yolu
    stems = {}          # ad -> [vault göreli yol (uzantısız)]
    note_text = {}
    conn_text = []      # (düğüm yolu, metin)

    for dirpath, dirnames, filenames in os.walk(vault, followlinks=False):
        rel_dir = Path(dirpath).relative_to(vault)
        dirnames[:] = sorted(d for d in dirnames if not d.startswith(".") and not (rel_dir == Path(".") and d in SKIP_DIRS)
                             and not blocked(d) and not (Path(dirpath) / d).is_symlink())
        for fn in sorted(filenames):
            if not fn.endswith(".md") or blocked(fn):
                continue
            rel = (rel_dir / fn).as_posix() if str(rel_dir) != "." else fn
            parts = rel.split("/")
            noext = rel[:-3]
            stems.setdefault(Path(fn).stem, []).append(noext)
            full = Path(dirpath) / fn
            if len(parts) >= 3 and parts[1] == "CODE-GRAPH" and parts[0] in projects:
                if fn == "Index.md":
                    continue
                text = read_text(full)
                src = frontmatter_source(text)
                if not src or T.is_private(src) or not PATH_OK.fullmatch(src) or ".." in src.split("/") or src.startswith("/"):
                    continue
                path = parts[0] + "/" + src
                nodes[path] = {"path": path, "kind": "code", "label": src.split("/")[-1], "galaxy": parts[0]}
                code_by_note[noext] = path
                conn_text.append((path, text))
                continue
            if T.is_private(rel) or not PATH_OK.fullmatch(VAULT_PROJECT + "/" + rel):
                continue
            path = VAULT_PROJECT + "/" + rel
            galaxy = parts[0] if len(parts) > 1 and parts[0] in projects else VAULT_PROJECT
            nodes[path] = {"path": path, "kind": "note", "label": Path(fn).stem, "galaxy": galaxy}
            note_text[path] = read_text(full)
            code_by_note.setdefault(noext, path)  # not wikilink çözümü için

    def resolve(target):
        t = target.strip().removesuffix(".md")
        if t in code_by_note:
            return code_by_note[t]
        low = {k.lower(): v for k, v in code_by_note.items()}
        if t.lower() in low:
            return low[t.lower()]
        if "/" not in t and t in stems:
            best = sorted(stems[t], key=lambda x: (x.count("/"), x))[0]
            return code_by_note.get(best)
        return None

    edges = {}

    def add_edge(a, b, flag=0):
        if a == b or a not in nodes or b not in nodes:
            return
        key = (a, b) if a < b else (b, a)
        edges[key] = min(edges.get(key, 1), flag)

    for path, text in conn_text:
        section = text.split("## Connections", 1)[-1] if "## Connections" in text else ""
        for line in section.splitlines():
            m = CONN.match(line)
            if not m:
                continue
            target = resolve(m.group(1))
            if target:
                add_edge(path, target, 1 if (m.group(2) or "").upper() == "INFERRED" else 0)
    for path, text in note_text.items():
        seen = 0
        for m in WIKI.finditer(text):
            target = resolve(m.group(1))
            if target:
                add_edge(path, target, 0)
                seen += 1
                if seen >= MAX_LINKS_PER_NOTE:
                    break
    return projects, aliases, nodes, edges


def build_graphs(vault):
    projects, aliases, nodes, edges = collect(vault)
    galaxies = sorted({n["galaxy"] for n in nodes.values()} | set(projects) | {VAULT_PROJECT})
    degree = {p: 0 for p in nodes}
    for a, b in edges:
        degree[a] += 1
        degree[b] += 1
    out = []
    for g in galaxies:
        members = sorted((n for n in nodes.values() if n["galaxy"] == g), key=lambda n: n["path"])
        notes = [n for n in members if n["kind"] == "note"]
        if len(notes) > MAX_NOTES:  # günlükler çoğalırsa en yeni adlar kalsın
            keep = {n["path"] for n in sorted(notes, key=lambda n: n["path"])[-MAX_NOTES:]}
            members = [n for n in members if n["kind"] != "note" or n["path"] in keep]
        truncated = 0
        if len(members) > MAX_NODES:
            members = sorted(sorted(members, key=lambda n: -degree[n["path"]])[:MAX_NODES], key=lambda n: n["path"])
            truncated = 1
        while True:
            index = {n["path"]: i for i, n in enumerate(members)}
            inner, cross = [], []
            for (a, b), flag in sorted(edges.items()):
                ia, ib = index.get(a), index.get(b)
                if ia is not None and ib is not None:
                    inner.append([ia, ib, flag])
                elif ia is not None or ib is not None:
                    own, other = (ia, b) if ia is not None else (ib, a)
                    cross.append([own, other, flag])
            body = {"project": g, "aliases": aliases.get(g, []),
                    "nodes": [{"path": n["path"], "kind": n["kind"], "label": n["label"]} for n in members],
                    "edges": inner, "x": cross, "truncated": truncated}
            size = len(json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode())
            if size <= MAX_BODY or len(members) <= 50:
                break
            members = sorted(sorted(members, key=lambda n: -degree[n["path"]])[: int(len(members) * 0.8)], key=lambda n: n["path"])
            truncated = 1
        digest = hashlib.sha256(json.dumps({k: body[k] for k in ("nodes", "edges", "x", "aliases")}, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:20]
        body["hash"] = digest
        if body["nodes"]:
            out.append(body)
    return out


# ---------------------------------------------------------------- gönderim
def target():
    """telemetry.send ile aynı kurallar: üretim URL'si veya 127.0.0.1 /api/events geçersiz kılması."""
    key = os.environ.get("NEXUS_INGEST_KEY", "")
    headers = {"Content-Type": "application/json", "User-Agent": "NEXUS-graph/4.1"}
    if re.fullmatch(r"[0-9a-f]{48}", key):
        headers["Authorization"] = "Bearer " + key
    elif os.environ.get("NEXUS_NETWORK_AUTH") != "1":
        return None, headers
    endpoint = os.environ.get("NEXUS_INGEST_URL", T.ENDPOINT)
    url = urlsplit(endpoint)
    if not ((url.scheme == "https" and bool(url.hostname) or url.scheme == "http" and url.hostname == "127.0.0.1") and url.path == "/api/events"
                                       and not (url.username or url.password or url.query or url.fragment)):
        return None, headers
    return endpoint.rsplit("/api/events", 1)[0] + "/api/graph", headers


def push(graphs, timeout=20):
    url, headers = target()
    if not url:
        return None
    req = urllib.request.Request(url, data=json.dumps({"graphs": graphs, "complete": True}, ensure_ascii=False).encode(), headers=headers, method="POST")
    try:
        with urllib.request.build_opener(T.NoRedirect).open(req, timeout=timeout) as res:
            return json.loads(res.read() or b"{}") if 200 <= res.status < 300 else None
    except (OSError, ValueError):
        return None


def state_file():
    base = os.environ.get("NEXUS_STATE_DIR") or str(Path(tempfile.gettempdir()) / "nexus-state")
    return Path(base) / "graph-sync.json"


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--vault")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--push", action="store_true")
    p.add_argument("--auto", action="store_true")
    p.add_argument("--out")
    args = p.parse_args()
    vault = Path(args.vault) if args.vault else Path(__file__).resolve().parent.parent
    if args.auto and not (vault / "brain-index" / "projects.json").is_file():
        return 0
    if args.auto:
        if not target()[0]:  # kimlik yoksa hiçbir iş yapma
            return 0
        sf = state_file()
        try:
            st = json.loads(sf.read_text())
        except (OSError, ValueError):
            st = {}
        now = time.time()
        if now - st.get("checked", 0) < 60 or now - st.get("failed", 0) < 120:
            return 0
        graphs = build_graphs(vault)
        hashes = {g["project"]: g["hash"] for g in graphs}
        st["checked"] = now
        if st.get("hashes") != hashes:
            result = push(graphs, timeout=15)
            if result is not None:
                st["hashes"] = hashes
            else:
                st["failed"] = now
        try:
            sf.parent.mkdir(parents=True, exist_ok=True)
            sf.write_text(json.dumps(st))
        except OSError:
            pass
        return 0
    graphs = build_graphs(vault)
    hashes = {g["project"]: g["hash"] for g in graphs}
    if args.out:
        Path(args.out).write_text(json.dumps({"graphs": graphs, "complete": True}, ensure_ascii=False))
    summary = [{"project": g["project"], "nodes": len(g["nodes"]), "edges": len(g["edges"]), "cross": len(g["x"]), "hash": g["hash"], "truncated": g["truncated"]} for g in graphs]
    if args.push:
        result = push(graphs)
        print(json.dumps({"pushed": result is not None, "server": result, "graphs": summary}, ensure_ascii=False))
        return 0 if result is not None else 1
    print(json.dumps({"graphs": summary}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
