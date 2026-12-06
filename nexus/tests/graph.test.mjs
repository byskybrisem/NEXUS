import test from "node:test";
import assert from "node:assert/strict";
import { NexusStore } from "../core/store.mjs";
import { normalizeGraph, normalizeGraphs } from "../core/schema.mjs";
import { memorySql, at } from "./helpers.mjs";

const H = "0123456789abcdef0123";
const graph = (over = {}) => ({
  project: "Alfa", hash: H, aliases: ["alfa-repo"], truncated: 0,
  nodes: [{ path: "Alfa/src/a.ts", kind: "code", label: "a.ts" }, { path: "Alfa/src/b.ts", kind: "code", label: "b.ts" }, { path: "AI-BRAIN/Alfa/HANDOFF.md", kind: "note", label: "HANDOFF" }],
  edges: [[0, 1, 0], [2, 0, 1]], x: [[2, "AI-BRAIN/MEMORY.md", 0]], ...over,
});
const file = (id, project, path, op = "read") => ({ id, src: "claude", project, path, op, at: at(), session: "a".repeat(20) });

test("şema: gizli yol, OLVEX, geçersiz tür ve dizin dışı kenar ayıklanır, dizinler yeniden eşlenir", () => {
  const g = normalizeGraph(graph({
    nodes: [{ path: "Alfa/.env", kind: "code", label: "x" }, { path: "Alfa/src/a.ts", kind: "code", label: "a" }, { path: "Alfa/olvex/x.ts", kind: "code", label: "o" },
      { path: "Alfa/src/b.ts", kind: "weird", label: "b" }, { path: "Alfa/src/c.ts", kind: "code", label: "c" }],
    edges: [[1, 4, 0], [0, 1, 0], [1, 99, 0], [4, 4, 0]], x: [[1, "OLVEX/HANDOFF.md", 0], [4, "AI-BRAIN/MEMORY.md", 1]],
  }));
  assert.deepEqual(g.nodes.map((n) => n.path), ["Alfa/src/a.ts", "Alfa/src/c.ts"]);
  assert.deepEqual(g.edges, [[0, 1, 0]]);
  assert.deepEqual(g.x, [[1, "AI-BRAIN/MEMORY.md", 1]]);
});

test("şema: OLVEX projesi, hash'siz ve fazla büyük grafik reddedilir", () => {
  assert.equal(normalizeGraph(graph({ project: "OLVEX" })), null);
  assert.equal(normalizeGraph(graph({ hash: "x" })), null);
  assert.equal(normalizeGraphs({ graphs: [graph(), graph()] }), null);
  assert.equal(normalizeGraphs({ graphs: [] }), null);
});

test("depo: ağ kalıcı, aynı hash yazmaz, değişen hash değiştirir, complete eksik projeyi siler", () => {
  const s = new NexusStore(memorySql());
  let r = s.setGraphs(normalizeGraphs({ graphs: [graph(), graph({ project: "Beta", nodes: [{ path: "Beta/a.ts", kind: "code", label: "a" }], edges: [], x: [] })], complete: true }));
  assert.deepEqual(r.changed.sort(), ["Alfa", "Beta"]);
  r = s.setGraphs(normalizeGraphs({ graphs: [graph()], complete: false }));
  assert.deepEqual([r.changed, r.removed], [[], []]);
  r = s.setGraphs(normalizeGraphs({ graphs: [graph({ hash: "f".repeat(20), nodes: graph().nodes.slice(0, 2), edges: [[0, 1, 0]], x: [] })], complete: true }));
  assert.deepEqual([r.changed, r.removed], [["Alfa"], ["Beta"]]);
  const [g] = s.graphs();
  assert.equal(g.nodes.length, 2);
  assert.equal(s.graphs().length, 1);
});

test("canonical proje: fabrikator/… olayı grafikteki Alfa düğümüyle aynı yola yazılır", () => {
  const s = new NexusStore(memorySql());
  s.setGraphs(normalizeGraphs({ graphs: [graph()] }));
  const { fresh } = s.ingest([file("e1", "alfa-repo", "alfa-repo/src/a.ts"), file("e2", "ALFA", "ALFA/src/b.ts", "write")]);
  assert.deepEqual(fresh.map((e) => [e.project, e.path]), [["Alfa", "Alfa/src/a.ts"], ["Alfa", "Alfa/src/b.ts"]]);
  assert.deepEqual(s.projects().map((p) => p.name), ["Alfa"]);
});

test("kg_seen: grafikte olmayan yeni dosya kalıcı kalır; indeks yetişince düşer; bilinen dosya yazılmaz", () => {
  const s = new NexusStore(memorySql());
  s.setGraphs(normalizeGraphs({ graphs: [graph()] }));
  s.ingest([file("n1", "Alfa", "Alfa/src/yeni.ts", "write"), file("n2", "Alfa", "Alfa/src/a.ts")]);
  assert.deepEqual(s.graphs()[0].seen, ["Alfa/src/yeni.ts"]);
  s.setGraphs(normalizeGraphs({ graphs: [graph({ hash: "e".repeat(20), nodes: [...graph().nodes, { path: "Alfa/src/yeni.ts", kind: "code", label: "yeni.ts" }], edges: [], x: [] })] }));
  assert.deepEqual(s.graphs()[0].seen, []);
});

test("yalnız dosya görülen proje (ağda yok) de grafik olarak döner", () => {
  const s = new NexusStore(memorySql());
  s.ingest([file("z1", "Yeni", "Yeni/a.ts")]);
  const g = s.graphs();
  assert.deepEqual([g[0].project, g[0].nodes.length, g[0].seen], ["Yeni", 0, ["Yeni/a.ts"]]);
});
