#!/usr/bin/env python3
"""Çevrimdışı rapor: Claude Code oturum klasöründe ajan başına İSTENEN ve GERÇEK model/efor ile token sayaçları.

Kullanım:
  agent_models.py <oturum-klasörü | oturum.jsonl>        # tablo
  agent_models.py --check-vendored <kopya>               # projeye kopyalanmış hook, nexus/telemetry.py ile aynı mı?

Ağ yok, LLM yok. Mesaj metni okunmaz/yazdırılmaz; yalnız model adı, efor ve sayaçlar. Gerçek model yalnız ajanın kendi
transcript satırlarından gelir; meta.json'daki model/efor yalnız "istenen"dir; pickedEffortModel (üst ajanın modeli) okunmaz.
"""
import hashlib
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import telemetry as t  # noqa: E402

FIELDS = ("input", "output", "cache_read", "cache_write")


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def check_vendored(copy, source=None):
    """(aynı mı, kaynağın sha256'sı). Proje depolarındaki hook kopyası eskiyse yeniden eşitlenmelidir."""
    source = Path(source) if source else Path(t.__file__)
    return sha256(copy) == sha256(source), sha256(source)


def scan(path, aid):
    models, efforts, seen = [], [], {}
    try:
        lines = path.read_text(errors="ignore").splitlines()
    except OSError:
        return [], [], {}
    for line in lines:
        if '"assistant"' not in line:
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue
        msg = row.get("message") if isinstance(row, dict) and row.get("type") == "assistant" else None
        if not isinstance(msg, dict) or (aid and row.get("agentId") not in (None, aid)):
            continue
        model = t.model_name(msg.get("model"))
        if not model:
            continue
        if model not in models:
            models.append(model)
        eff = t.effort_name(row.get("effort")) or t.effort_name(row.get("perTurnEffort"))
        if eff and eff not in efforts:
            efforts.append(eff)
        u = msg.get("usage") if isinstance(msg.get("usage"), dict) else {}
        key = row.get("requestId") or msg.get("id")
        if not key:
            continue
        cur = seen.setdefault(key, dict.fromkeys(FIELDS, 0))
        for f, src in zip(FIELDS, ("input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")):
            v = u.get(src)
            if isinstance(v, int) and v >= 0:
                cur[f] = max(cur[f], v)
    return models, efforts, seen


def report(session):
    session = Path(session)
    main = session if session.suffix == ".jsonl" else session.with_suffix(".jsonl")
    folder = main.with_suffix("") / "subagents"
    targets = [("main", main, None, "ana", None)]
    for p in sorted(folder.glob("agent-*.jsonl")):
        aid = p.name[len("agent-"):-len(".jsonl")]
        atype, req = t.meta_info(p)
        requested = f"{req.get('requestedModel', '?')} · {req.get('requestedEffort', '?')}" if req else None
        targets.append((aid, p, aid, atype, requested))
    rows = []
    for name, p, aid, atype, requested in targets:
        models, efforts, seen = scan(p, aid) if p.is_file() else ([], [], {})
        row = {"agent": name, "type": atype or "?", "requested": requested, "models": models, "efforts": efforts, "requests": len(seen)}
        for f in FIELDS:
            row[f] = sum(r[f] for r in seen.values())
        rows.append(row)
    return rows


def render(rows):
    head = ["agent", "tür", "istenen", "gerçek model", "gerçek efor", "istek", "girdi", "çıktı", "cache_okuma", "cache_yazma"]
    out = [head]
    for r in rows:
        out.append([r["agent"][:10], r["type"], r["requested"] or "-", ",".join(r["models"]) or "MODEL DOĞRULANMADI", ",".join(r["efforts"]) or "-",
                    str(r["requests"]), *(str(r[f]) for f in FIELDS)])
    widths = [max(len(x[i]) for x in out) for i in range(len(head))]
    return "\n".join("  ".join(c.ljust(w) for c, w in zip(line, widths)).rstrip() for line in out)


def main(argv):
    if len(argv) == 3 and argv[1] == "--check-vendored":
        same, digest = check_vendored(argv[2])
        print(("AYNI" if same else "ESKİ/FARKLI — yeniden eşitle") + " sha256=" + digest[:16])
        return 0 if same else 1
    if len(argv) != 2:
        print(__doc__)
        return 2
    print(render(report(argv[1])))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
