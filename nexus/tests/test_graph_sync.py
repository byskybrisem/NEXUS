import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import graph_sync as G  # noqa: E402


def note(code, source, links, inferred=()):
    lines = ["---", f'source_file: "{source}"', 'type: "code"', "---", "", f"# {code}", "", "## Connections"]
    for l in links:
        tag = "INFERRED" if l in inferred else "EXTRACTED"
        lines.append(f"- [[{l}]] - `source relationship` [{tag}]")
    return "\n".join(lines) + "\n"


class Vault(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        v = self.v = Path(self.tmp.name)
        (v / "brain-index").mkdir()
        (v / "brain-index/projects.json").write_text(json.dumps({"projects": {"Alfa": {"dir": "alfa-repo"}}}))
        for p in ("Alfa", "OLVEX"):
            (v / p / "CODE-GRAPH").mkdir(parents=True)
            (v / p / "HANDOFF.md").write_text("# devir\nGizli içerik burada\n")
        (v / "Alfa/CODE-GRAPH/Alfa-a.ts-1.md").write_text(note("a", "src/a.ts", ["Alfa-b.ts-2", "Alfa-env.ts-3"]))
        (v / "Alfa/CODE-GRAPH/Alfa-b.ts-2.md").write_text(note("b", "src/b.ts", ["Alfa-a.ts-1"], inferred=["Alfa-a.ts-1"]))
        (v / "Alfa/CODE-GRAPH/Alfa-env.ts-3.md").write_text(note("e", "config/.env.ts", []))
        (v / "Alfa/CODE-GRAPH/Index.md").write_text("# Index\n[[Alfa/HANDOFF]]\n- [[Alfa/CODE-GRAPH/Alfa-a.ts-1|src/a.ts]]\n")
        (v / "Alfa/KNOWLEDGE").mkdir()
        (v / "Alfa/KNOWLEDGE/Karar.md").write_text("Bkz `x` [[Alfa/CODE-GRAPH/Alfa-a.ts-1|a]] ve [[HANDOFF]] ve [[Olmayan]]\n")
        (v / "OLVEX/CODE-GRAPH/OLVEX-x.ts-9.md").write_text(note("x", "src/x.ts", []))
        (v / "MEMORY.md").write_text("[[Alfa/HANDOFF]] [[OLVEX/HANDOFF]]\n")
        (v / ".obsidian").mkdir()
        (v / ".obsidian/x.md").write_text("[[MEMORY]]")
        (v / "nexus").mkdir()
        (v / "nexus/README.md").write_text("[[MEMORY]]")

    def graphs(self):
        return {g["project"]: g for g in G.build_graphs(self.v)}

    def test_dynamic_projects_and_olvex_blocked(self):
        g = self.graphs()
        self.assertEqual(set(g), {"Alfa", "AI-BRAIN"})
        paths = [n["path"] for x in g.values() for n in x["nodes"]]
        self.assertFalse([p for p in paths if "olvex" in p.lower()])
        self.assertFalse([p for p in paths if p.startswith("AI-BRAIN/nexus") or ".obsidian" in p])

    def test_code_nodes_use_real_source_path_and_aliases(self):
        a = self.graphs()["Alfa"]
        paths = {n["path"]: n for n in a["nodes"]}
        self.assertIn("Alfa/src/a.ts", paths)
        self.assertEqual(paths["Alfa/src/a.ts"]["kind"], "code")
        self.assertEqual(paths["Alfa/src/a.ts"]["label"], "a.ts")
        self.assertEqual(a["aliases"], ["alfa", "alfa-repo"])

    def test_private_sources_excluded_and_index_skipped(self):
        a = self.graphs()["Alfa"]
        self.assertFalse([n for n in a["nodes"] if ".env" in n["path"]])
        self.assertFalse([n for n in a["nodes"] if n["label"] == "Index"])

    def test_edges_dedup_and_flags(self):
        a = self.graphs()["Alfa"]
        idx = {n["path"]: i for i, n in enumerate(a["nodes"])}
        pair = sorted([idx["Alfa/src/a.ts"], idx["Alfa/src/b.ts"]])
        ours = [e for e in a["edges"] if sorted(e[:2]) == pair]
        self.assertEqual(len(ours), 1)       # a→b ve b→a tek kenar
        self.assertEqual(ours[0][2], 0)      # EXTRACTED olan kazanır

    def test_wikilink_resolution_notes(self):
        a = self.graphs()["Alfa"]
        idx = {n["path"]: i for i, n in enumerate(a["nodes"])}
        k = idx["AI-BRAIN/Alfa/KNOWLEDGE/Karar.md"]
        linked = {e[1] if e[0] == k else e[0] for e in a["edges"] if k in e[:2]}
        self.assertIn(idx["Alfa/src/a.ts"], linked)                 # tam yol + alias
        self.assertIn(idx["AI-BRAIN/Alfa/HANDOFF.md"], linked)      # yalın ad → benzersiz not
        # kök not başka galaksiye çapraz bağ kurar, OLVEX bağı yok
        root = self.graphs()["AI-BRAIN"]
        self.assertTrue(any(c[1] == "AI-BRAIN/Alfa/HANDOFF.md" for c in root["x"]))
        self.assertFalse(any("OLVEX" in c[1] for c in root["x"]))

    def test_no_note_body_in_payload_and_hash_stable(self):
        raw = json.dumps(self.graphs())
        self.assertNotIn("Gizli içerik", raw)
        before = self.graphs()["Alfa"]["hash"]
        self.assertEqual(before, self.graphs()["Alfa"]["hash"])
        (self.v / "Alfa/KNOWLEDGE/Yeni.md").write_text("[[Alfa/HANDOFF]]")
        self.assertNotEqual(before, self.graphs()["Alfa"]["hash"])

    def test_new_project_appears_without_config(self):
        (self.v / "Beta").mkdir()
        (self.v / "Beta/HANDOFF.md").write_text("x")
        self.assertIn("Beta", self.graphs())

    def test_push_refuses_without_key_or_foreign_url(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("NEXUS_")}
        r = subprocess.run([sys.executable, str(ROOT / "graph_sync.py"), "--vault", str(self.v), "--push"], capture_output=True, text=True, env=env)
        self.assertEqual(r.returncode, 1)
        env.update(NEXUS_INGEST_KEY="a" * 48, NEXUS_INGEST_URL="https://evil.example/api/events")
        r = subprocess.run([sys.executable, str(ROOT / "graph_sync.py"), "--vault", str(self.v), "--push"], capture_output=True, text=True, env=env)
        self.assertEqual(r.returncode, 1)


@unittest.skipUnless((ROOT.parent / "brain-index/projects.json").is_file() and (ROOT.parent / "FABRIKATOR/CODE-GRAPH").is_dir(), "gerçek kasa yok")
class RealVault(unittest.TestCase):
    def test_real_vault_graph(self):
        graphs = G.build_graphs(ROOT.parent)
        names = {g["project"] for g in graphs}
        self.assertTrue({"FABRIKATOR", "PAYTIME", "VAYYMATIK", "AI-BRAIN"} <= names)
        nodes = [n for g in graphs for n in g["nodes"]]
        self.assertGreaterEqual(len([n for n in nodes if n["kind"] == "code"]), 390)
        self.assertEqual(len({n["path"] for n in nodes}), len(nodes))
        self.assertFalse([n for n in nodes if "olvex" in n["path"].lower()])
        self.assertTrue(all(len(json.dumps(g)) < G.MAX_BODY for g in graphs))


if __name__ == "__main__":
    unittest.main()


class AutoSync(Vault):
    """--auto: değişmedi → ağ yok; değişti → yeniden gönderir; kimlik yok → hiçbir şey."""

    def run_auto(self, port, state, key="a" * 48):
        env = {k: v for k, v in os.environ.items() if not k.startswith("NEXUS_")}
        env.update(NEXUS_INGEST_KEY=key, NEXUS_INGEST_URL=f"http://127.0.0.1:{port}/api/events", NEXUS_STATE_DIR=str(state))
        return subprocess.run([sys.executable, str(ROOT / "graph_sync.py"), "--vault", str(self.v), "--auto"], capture_output=True, text=True, env=env, timeout=30)

    def test_auto_pushes_only_on_change(self):
        import http.server
        import threading
        seen = []

        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                seen.append((self.path, self.headers.get("Authorization"), [g["project"] for g in body["graphs"]], body["complete"]))
                self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(b"{}")

            def log_message(self, *a):
                pass

        srv = http.server.HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        state = Path(self.tmp.name) / "state"
        self.run_auto(srv.server_port, state)
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0][0], "/api/graph")
        self.assertEqual(seen[0][1], "Bearer " + "a" * 48)
        self.assertEqual(sorted(seen[0][2]), ["AI-BRAIN", "Alfa"])
        self.assertTrue(seen[0][3])
        self.run_auto(srv.server_port, state)           # 60 sn kısıtı içinde: hiçbir şey
        self.assertEqual(len(seen), 1)
        st = json.loads((state / "graph-sync.json").read_text())
        st["checked"] = 0
        (state / "graph-sync.json").write_text(json.dumps(st))
        self.run_auto(srv.server_port, state)           # kısıt geçti ama hash aynı: gönderme yok
        self.assertEqual(len(seen), 1)
        (self.v / "Alfa/KNOWLEDGE/Yeni.md").write_text("[[Alfa/HANDOFF]]")
        st = json.loads((state / "graph-sync.json").read_text()); st["checked"] = 0
        (state / "graph-sync.json").write_text(json.dumps(st))
        self.run_auto(srv.server_port, state)           # değişti: tekrar gönder
        self.assertEqual(len(seen), 2)

    def test_auto_without_credentials_does_nothing(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("NEXUS_")}
        env["NEXUS_STATE_DIR"] = str(Path(self.tmp.name) / "s2")
        r = subprocess.run([sys.executable, str(ROOT / "graph_sync.py"), "--vault", str(self.v), "--auto"], capture_output=True, text=True, env=env, timeout=30)
        self.assertEqual((r.returncode, r.stdout), (0, ""))
        self.assertFalse((Path(self.tmp.name) / "s2").exists())
