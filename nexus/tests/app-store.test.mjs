import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../app/src/store.js";
import { Layout, L } from "../app/src/layout.js";

const S = "a".repeat(20), A = "b".repeat(20);
const iso = (s) => new Date(Date.now() - s * 1000).toISOString();
const ev = (id, over) => ({ id, src: "claude", project: "P", session: S, at: iso(0), ...over });
const tel = (id, event, over = {}) => ev(id, { kind: "telemetry", event, ...over });

test("dosya okuma: ajan→dosya akışı yalnız canlı olayda efekt üretir", () => {
  const st = createStore();
  const read = ev("r1", { op: "read", path: "P/src/a.ts", tool: "Read" });
  assert.deepEqual(st.ingest([read], false), []);
  const fx = st.ingest([ev("r2", { op: "write", path: "P/src/a.ts" })], true);
  assert.ok(fx.some((f) => f.type === "pulse" && f.kind === "write" && f.to === "file/P/src/a.ts"));
  assert.ok(fx.every((f) => f.power === 1 && f.late === false), "taze olay tam güçte");
  assert.ok(st.nodes.has("agent/P/claude/" + S) && st.nodes.has("project/P") && st.nodes.has("file/P/src/a.ts"));
});

test("aynı olay iki kez gelirse tek efekt", () => {
  const st = createStore();
  const e = ev("x", { op: "read", path: "P/a.ts" });
  assert.equal(st.ingest([e], true).length, 1);
  assert.equal(st.ingest([e], true).length, 0);
});

test("alt ajan dinamik doğar ve devir akışı üretir", () => {
  const st = createStore();
  st.ingest([tel("s", "session_start")], true);
  const fx = st.ingest([tel("sa", "agent_start", { agent: A, agentName: "Explore" })], true);
  assert.ok(st.nodes.has(`sub/P/claude/${S}/${A}`));
  assert.ok(fx.some((f) => f.type === "spawn"));
  assert.ok(fx.some((f) => f.kind === "handoff"));
  const end = st.ingest([tel("se", "agent_end", { agent: A, agentName: "Explore" })], true);
  assert.ok(end.some((f) => f.kind === "handoff-return" && f.to === "agent/P/claude/" + S));
  assert.equal(st.status(st.nodes.get(`sub/P/claude/${S}/${A}`)), "ended");
});

test("durum: son etkinlik eskiyse 'aktif' denmez", () => {
  const st = createStore();
  st.ingest([tel("s", "session_start", { at: iso(600) })], false);
  assert.equal(st.status(st.nodes.get("agent/P/claude/" + S)), "stale");
  st.ingest([ev("r", { op: "read", path: "P/a.md", at: iso(1) })], false);
  assert.equal(st.status(st.nodes.get("agent/P/claude/" + S)), "active");
});

test("plan adımı yüzdesi proje yüzdesinden ayrı; proje ilerlemesi ölçülemiyor", () => {
  const st = createStore();
  st.ingest([tel("p", "plan", { done: 3, total: 7 })], true);
  const rows = Object.fromEntries(st.detail(st.nodes.get("agent/P/claude/" + S)));
  assert.match(rows["Plan adımı"], /3\/7 \(%43\)/);
  assert.match(rows["Plan adımı"], /proje ilerlemesi değil/);
  const proj = Object.fromEntries(st.detail(st.nodes.get("project/P")));
  assert.match(proj["Proje ilerlemesi"], /ölçülemiyor/);
});

test("test sonucu: başarısız → kırmızı efekt; sayılar yalnız olaydan", () => {
  const st = createStore();
  const fx = st.ingest([tel("t", "test", { runner: "pytest", exit: 1, passed: 4, failed: 2 })], true);
  assert.ok(fx.some((f) => f.type === "test" && f.ok === false && f.passed === 4 && f.failed === 2));
  const rows = Object.fromEntries(st.detail(st.nodes.get("agent/P/claude/" + S)));
  assert.match(rows["Testler"], /1 çalıştırma · 1 başarısız/);
  assert.match(rows["Son test"], /^4 geçti \/ 2 kaldı · çıkış 1 · pytest$/);
  const st2 = createStore();
  st2.ingest([tel("t", "test", { runner: "go", exit: 0 })], true);
  assert.match(Object.fromEntries(st2.detail(st2.nodes.get("agent/P/claude/" + S)))["Testler"], /^1 çalıştırma · 0 başarısız$/);
  assert.match(Object.fromEntries(st2.detail(st2.nodes.get("agent/P/claude/" + S)))["Son test"], /sayı ölçülemiyor · çıkış 0 · go/);
});

test("test efekti yalnız ajanın yazdığı dosyaları hedefler; yazılmadıysa proje", () => {
  const st = createStore();
  st.ingest([ev("w1", { op: "write", path: "P/src/engine.ts" })], true);
  const fx = st.ingest([tel("t", "test", { runner: "vitest", exit: 0, passed: 24, failed: 0 })], true);
  const t = fx.find((f) => f.type === "test");
  assert.deepEqual(t.targets, ["file/P/src/engine.ts"]);
  assert.equal(t.to, "project/P");
  const st2 = createStore();
  assert.deepEqual(st2.ingest([tel("t2", "test", { runner: "go", exit: 1 })], true).find((f) => f.type === "test").targets, []);
});

test("gecikmiş canlı olay soluk (power 0.3, late) ve beslemede işaretli; snapshot animasyonsuz", () => {
  const st = createStore();
  const old = ev("l1", { op: "read", path: "P/a.ts", at: iso(60) });
  const fx = st.ingest([old], true);
  assert.ok(fx.length && fx.every((f) => f.late === true && f.power === 0.3));
  assert.match(st.feed.at(-1).text, /gecikmiş$/);
  const st2 = createStore();
  assert.deepEqual(st2.ingest([ev("l2", { op: "read", path: "P/a.ts", at: iso(60) })], false), []);
  assert.ok(!/gecikmiş/.test(st2.feed.at(-1).text));
});

test("eski olay daha yeni 'şu an' bilgisini ezmez; zaman çizelgesi zaman sırasında", () => {
  const st = createStore();
  st.ingest([ev("n1", { op: "write", path: "P/new.ts" })], true);
  st.ingest([ev("o1", { op: "read", path: "P/old.ts", at: iso(90) })], true);
  const a = st.nodes.get("agent/P/claude/" + S);
  assert.match(a.now.text, /new\.ts/);
  assert.deepEqual(st.timeline(a).map((r) => r.text.split("/").at(-1)), ["new.ts", "old.ts"]);
});

test("şerit/zaman çizelgesi metinleri gerçek olaydan; veri yoksa bilinmiyor", () => {
  const st = createStore();
  st.ingest([ev("a", { op: "read", path: "FABRIKATOR/README.md" })], true);
  assert.equal(st.feed.at(-1).text, "Claude Code · Dosya okuma · FABRIKATOR/README.md");
  st.ingest([tel("t", "test", { runner: "pytest", exit: 1, passed: 24, failed: 1 })], true);
  assert.equal(st.feed.at(-1).text, "Claude Code · Test · 24 geçti / 1 kaldı · başarısız");
  st.ingest([tel("sa", "agent_start", { agent: A })], true);
  assert.equal(st.feed.at(-1).text, "Claude Code · Alt ajan başlattı");
  st.ingest([tel("er", "error", { errclass: "test_failed" })], true);
  assert.equal(st.feed.at(-1).text, "Claude Code · Hata · Test hatası");
  const agent = st.nodes.get("agent/P/claude/" + S), rows = Object.fromEntries(st.detail(agent));
  assert.match(rows["Şu an"], /^Hata · Test hatası/);
  assert.match(rows["Hatalar"], /1 · son: Test hatası/);
  assert.match(rows["Mevcut görev"], /görev bilgisi alınmadı/);
  assert.equal(st.timeline(agent).length, 3); // okuma, test, hata (alt ajan olayı kendi düğümünde)
  const stale = createStore(); stale.ingest([tel("s", "session_start", { at: iso(300) })], false);
  assert.match(Object.fromEntries(stale.detail(stale.nodes.get("agent/P/claude/" + S)))["Şu an"], /^bilinmiyor · son olay \d+ sn önce: Oturum başladı$/);
});

test("token: eksik alan 'ölçülemiyor'; rollup sıfır uydurulmaz", () => {
  const st = createStore();
  st.ingest([tel("s", "session_start")], false);
  const n = st.nodes.get("agent/P/claude/" + S);
  assert.equal(Object.fromEntries(st.detail(n))["Token · girdi"], "ölçülemiyor");
  st.setMeta({ rollup: { byModel: [], bySession: [{ session: S, input: 1200, output: 30, cached: null, reasoning: null, requests: 2 }], excluded: 0 } });
  const rows = Object.fromEntries(st.detail(n));
  assert.match(rows["Token · girdi"], /1\.?200/);
  assert.equal(rows["Token · önbellek"], "ölçülemiyor");
});

test("GitHub: PR ve CI düğümü, push efekti", () => {
  const st = createStore();
  st.ingest([{ kind: "github", id: "g1", project: "P", event: "pr_opened", number: 7, state: "open", sha: "abc1234", at: iso(0) }], true);
  assert.ok(st.nodes.has("pr/P/7"));
  const fx = st.ingest([{ kind: "github", id: "g2", project: "P", event: "check", state: "completed", conclusion: "failure", sha: "abc1234", name: "CI", at: iso(0) }], true);
  assert.ok(fx.some((f) => f.type === "ring" && f.color === "#ff4d5e"));
  const push = st.ingest([{ kind: "github", id: "g3", project: "P", event: "push", sha: "def5678", at: iso(0) }], true);
  assert.ok(push.some((f) => f.kind === "push"));
});

test("dosya düğümü sayısı sınırlanır", () => {
  const st = createStore();
  const many = Array.from({ length: 200 }, (_, i) => ev("f" + i, { op: "read", path: `P/f${i}.ts`, at: iso(300 - i) }));
  st.ingest(many, false);
  assert.ok([...st.nodes.values()].filter((n) => n.kind === "file").length <= 160);
});

test("snapshot önceki durumu temizler ve animasyon üretmez", () => {
  const st = createStore();
  st.ingest([ev("old", { op: "read", path: "P/a.ts" })], true);
  st.snapshot({ events: [ev("n1", { op: "read", path: "P/b.ts" })], server_time: new Date().toISOString() });
  assert.ok(!st.nodes.has("file/P/a.ts") && st.nodes.has("file/P/b.ts"));
});

test("yerleşim: hiçbir düğüm konumu NaN olmaz (proje/model/dosya çapaları)", async () => {
  const { Layout } = await import("../app/src/layout.js");
  const st = createStore();
  const names = ["FABRIKATOR", "PAYTIME", "VAYYMATIK", "Yeni-Proje", "x", "AI-BRAIN"];
  const events = names.flatMap((p, i) => [
    tel("s" + i, "session_start", { project: p, model: "claude-opus-5-5", session: String(i).repeat(20).slice(0, 20) }),
    ev("f" + i, { op: "read", path: p + "/a.ts", project: p, session: String(i).repeat(20).slice(0, 20) }),
  ]);
  st.ingest(events, false);
  const layout = new Layout(st);
  for (let i = 0; i < 80; i++) layout.step();
  for (const n of st.nodes.values()) assert.ok([n.x, n.y, n.z].every(Number.isFinite), n.key);
});

test("alt ajan modeli üst ajana yazılmaz", () => {
  const st = createStore();
  st.ingest([tel("m1", "usage", { model: "claude-sonnet-5-5", input: 1 }), tel("m2", "usage", { agent: A, agentName: "Explore", model: "claude-haiku-5-5", input: 1 })], true);
  assert.deepEqual([...st.nodes.get("agent/P/claude/" + S).models], ["claude-sonnet-5-5"]);
  assert.deepEqual([...st.nodes.get("sub/P/claude/" + S + "/" + A).models], ["claude-haiku-5-5"]);
});

// ---- kalıcı bilgi ağı ----
const G = (project, paths, edges = [], over = {}) => ({ type: "graph", project, hash: "a".repeat(20), aliases: [project.toLowerCase()], truncated: 0, x: [], seen: [],
  nodes: paths.map((p) => ({ path: p, kind: p.endsWith(".md") ? "note" : "code", label: p.split("/").at(-1) })), edges, ...over });
const files = (st) => [...st.nodes.values()].filter((n) => n.kind === "file");

test("ağ olaysız da düğüm ve ilişki üretir; bileşen hub'ı projeye bağlanır", () => {
  const st = createStore();
  st.setGraph(G("Alfa", ["Alfa/a.ts", "Alfa/b.ts", "Alfa/c.ts", "Alfa/yalniz.ts"], [[0, 1, 0], [1, 2, 1]]));
  assert.equal(files(st).length, 4);
  assert.ok(st.nodes.has("project/Alfa") && st.nodes.get("file/Alfa/a.ts").persistent);
  const refs = [...st.edges.values()].filter((e) => e.kind === "ref"), contain = [...st.edges.values()].filter((e) => e.kind === "contain");
  assert.equal(refs.length, 2);
  assert.equal(contain.length, 2); // bir bileşen hub'ı + yalnız düğüm
  assert.deepEqual(st.graphStats(), { projects: 1, nodes: 4, edges: 2 });
});

test("ajan olayı ağdaki aynı düğüme bağlanır; takma ad/büyük-küçük harf ikinci düğüm üretmez", () => {
  const st = createStore();
  st.setGraph(G("Alfa", ["Alfa/src/a.ts"], [], { aliases: ["alfa", "alfa-repo"] }));
  const n0 = st.nodes.size;
  st.ingest([ev("c1", { project: "alfa-repo", op: "read", path: "alfa-repo/src/a.ts" }), ev("c2", { project: "ALFA", op: "write", path: "ALFA/src/a.ts" })], true);
  const f = st.nodes.get("file/Alfa/src/a.ts");
  assert.equal([...st.nodes.keys()].filter((k) => k.startsWith("file/")).length, 1);
  assert.deepEqual([f.readers, f.writers], [1, 1]);
  assert.equal([...st.nodes.keys()].filter((k) => k.startsWith("project/")).length, 1);
  assert.ok(st.nodes.size <= n0 + 2); // yalnız ajan ve (varsa) görev/oturum düğümleri eklendi
});

test("ajan olayı ağda olmayan dosyayı geçici düğüm yapar; ağ düğümleri eviction'a uğramaz", () => {
  const st = createStore();
  st.setGraph(G("Alfa", Array.from({ length: 200 }, (_, i) => `Alfa/f${i}.ts`)));
  for (let i = 0; i < 300; i++) st.ingest([ev("p" + i, { op: "read", path: `Alfa/gecici${i}.ts`, project: "Alfa" })], true);
  assert.equal(files(st).filter((n) => n.persistent).length, 200);
  assert.ok(files(st).filter((n) => !n.persistent).length <= 160);
});

test("snapshot kalıcı düğümleri konumlarıyla korur, olay durumunu sıfırlar", () => {
  const st = createStore();
  st.setGraph(G("Alfa", ["Alfa/a.ts", "Alfa/b.ts"], [[0, 1, 0]]));
  st.ingest([ev("s1", { project: "Alfa", op: "read", path: "Alfa/a.ts" }), ev("s2", { project: "Alfa", op: "read", path: "Alfa/tmp.ts" })], true);
  const a = st.nodes.get("file/Alfa/a.ts"); a.x = 12; a.y = 3; a.z = -4;
  st.snapshot({ events: [], server_time: new Date().toISOString() });
  const a2 = st.nodes.get("file/Alfa/a.ts");
  assert.deepEqual([a2.x, a2.y, a2.z, a2.readers], [12, 3, -4, 0]);
  assert.equal(st.nodes.has("file/Alfa/tmp.ts"), false);
  assert.equal([...st.edges.values()].filter((e) => e.kind === "ref").length, 1);
  assert.ok(st.nodes.has("project/Alfa") && [...st.edges.values()].some((e) => e.kind === "spine"));
});

test("ağ güncellenince silinen dosya düşer, çapraz ilişki sonradan gelen ağ ile çözülür, removed projeyi kaldırır", () => {
  const st = createStore();
  st.setGraph(G("Alfa", ["Alfa/a.ts", "AI-BRAIN/Alfa/HANDOFF.md"], [], { x: [[0, "AI-BRAIN/MEMORY.md", 0]] }));
  assert.equal([...st.edges.values()].filter((e) => e.kind === "ref").length, 0);
  st.setGraph(G("AI-BRAIN", ["AI-BRAIN/MEMORY.md"]));
  assert.equal([...st.edges.values()].filter((e) => e.kind === "ref").length, 1);
  st.setGraph(G("Alfa", ["Alfa/a.ts"], [], { hash: "b".repeat(20) }));
  assert.equal(st.nodes.get("file/AI-BRAIN/Alfa/HANDOFF.md").persistent, false);
  st.setGraph({ type: "graph", project: "Alfa", removed: true });
  assert.equal(st.graphs.has("Alfa"), false);
});

test("detay: komşular ve tür; ağdaki dosyada 'ajan temasında bulunmadı'", () => {
  const st = createStore();
  st.setGraph(G("Alfa", ["Alfa/a.ts", "Alfa/b.ts", "Alfa/N.md"], [[0, 1, 0], [0, 2, 0]]));
  const n = st.nodes.get("file/Alfa/a.ts");
  assert.equal(st.neighbors(n).total, 2);
  const rows = Object.fromEntries(st.detail(n));
  assert.match(rows["Tür"], /CODE-GRAPH/);
  assert.equal(rows["Bilgi ağı bağlantısı"], "2");
  assert.match(rows["Son işlem"], /bulunmadı/);
});


test("gerçek görev adı, plan ve dosya işleminden türetilen başlık", () => {
  const st = createStore();
  const agent = () => st.nodes.get("agent/P/claude/" + S);
  st.ingest([tel("start", "turn_start", { title: "Ekonomiyi düzelt" })], true);
  st.ingest([ev("read", { op: "read", path: "P/workshop.ts" })], true);
  st.ingest([tel("plan", "plan", {done:1,total:2,steps:[{title:"İncele",status:"completed"},{title:"Düzelt",status:"in_progress"}]})], true);
  assert.match(Object.fromEntries(st.detail(agent()))["Mevcut görev"], /Ekonomiyi düzelt/);
  assert.equal(agent().plan.steps[1].title,"Düzelt");
  st.ingest([tel("end","turn_end")],true);
  assert.match(Object.fromEntries(st.detail(agent()))["Mevcut görev"], /tamamlandı/);
  const other = createStore();
  other.ingest([tel("start","turn_start"),ev("r",{op:"read",path:"P/a.ts"})],true);
  assert.match(Object.fromEntries(other.detail(other.nodes.get("agent/P/claude/" + S)))["Mevcut görev"], /Dosya okuma · a\.ts/);
});


test("tek büyük Claude merkezi, eski oturumlar gizli; selfcheck proje sayısını şişirmez", () => {
  const st = createStore();
  st.ingest([ev("old", {op:"read",path:"P/a.ts",at:iso(600)}),tel("old-test","session_start",{project:"nexus-selfcheck",session:"d".repeat(20),at:iso(500)}),tel("new","turn_start",{session:"c".repeat(20),model:"claude-opus-5-5"}),tel("parallel","turn_start",{session:"e".repeat(20),model:"claude-sonnet-5-5"})],false);
  assert.equal([...st.nodes.values()].filter(n=>n.kind==="provider"&&n.src==="claude").length,1,"tek Claude merkezi");
  assert.equal(st.providerActive("provider/codex"),0,"Codex merkezi var ama olay yok → boşta");
  assert.ok(st.nodes.has("agent/P/claude/"+S),"eski kayıt korunur");
  assert.equal(st.isVisible("agent/P/claude/"+S),false);
  assert.equal(st.isVisible("agent/P/claude/"+"c".repeat(20)),true);
  assert.equal(st.isVisible("agent/P/claude/"+"e".repeat(20)),true);
  assert.equal(st.providerActive("provider/claude"),2);
  assert.equal(st.connectionCounts().projects,1);
  st.ingest([tel("end","turn_end",{session:"c".repeat(20)})],true);
  st.refreshVisibility(Date.now()+5000);
  assert.equal(st.isVisible("agent/P/claude/"+"c".repeat(20)),true);
  assert.equal(st.providerActive("provider/claude"),1);
});

test("Opus ve Sonnet gerçek alt ajan devrinde ayrı aktörler; dosya ışını doğru ajandan", () => {
  const st = createStore(), parent="agent/P/claude/"+S, child="sub/P/claude/"+S+"/"+A;
  st.ingest([tel("start","turn_start",{model:"claude-opus-5-5"}),tel("child","agent_start",{agent:A})],true);
  assert.ok(st.activeBonds().some(([a,b,k])=>a===parent&&b===child&&k==="handoff"));
  assert.equal(st.nodes.get(child).models.size,0,"model bilinmeden Sonnet denmez");
  st.ingest([tel("measured","usage",{agent:A,model:"claude-sonnet-5-5"})],true);
  const fx=st.ingest([ev("read-child",{agent:A,op:"read",path:"P/engine.ts"})],true);
  assert.equal(fx[0].from,child);
  assert.deepEqual([...st.nodes.get(parent).models],["claude-opus-5-5"]);
  assert.deepEqual([...st.nodes.get(child).models],["claude-sonnet-5-5"]);
  st.ingest([tel("finish-child","agent_end",{agent:A})],true);
  assert.ok(!st.activeBonds().some(([a,b])=>a===parent&&b===child));
  st.refreshVisibility(Date.now()+5000);
  assert.equal(st.isVisible(child),true);
  assert.ok(st.nodes.has(child),"geçmiş silinmez");
});

test("quiet agent remains visible after timeout, without an active bond; next real event resumes it", () => {
  const st=createStore(), parent="agent/P/claude/"+S;
  st.ingest([tel("start","turn_start",{model:"claude-opus-5-5"})],true);
  const future=Date.now()+121000;
  st.refreshVisibility(future);
  assert.equal(st.isVisible(parent),true);
  assert.equal(st.status(st.nodes.get(parent),future),"stale");
  assert.equal(st.activeBonds(future).length,0);
  st.ingest([ev("read",{op:"read",path:"P/a.ts"})],true);
  assert.equal(st.status(st.nodes.get(parent)),"active");
  assert.ok(st.activeBonds().some(([,b])=>b===parent));
  st.ingest([tel("end","turn_end")],true);
  st.refreshVisibility(future);
  assert.equal(st.isVisible(parent),true);
  assert.equal(st.status(st.nodes.get(parent),future),"idle");
  assert.equal(st.activeBonds(future).length,0);
});

test("completed older duplicate model is archived while the newest actor remains", () => {
  const st=createStore(), newer="c".repeat(20);
  st.ingest([tel("older","turn_start",{model:"claude-opus-5-5",at:iso(500)}),tel("newer","turn_start",{session:newer,model:"claude-opus-5-5"}),tel("end","turn_end",{session:newer})],false);
  st.refreshVisibility(Date.now()+121000);
  assert.equal(st.isVisible("agent/P/claude/"+S),false);
  assert.equal(st.isVisible("agent/P/claude/"+newer),true);
});

test("alt ajana model yalnız kendi ölçümünden atanır; genel olayda taşınan üst ajan modeli yok sayılır", () => {
  const st = createStore();
  st.ingest([tel("o", "session_start", { model: "claude-opus-5-5" }), tel("c", "agent_start", { agent: A }), tel("leak", "tool_start", { agent: A, tool: "Grep", model: "claude-opus-5-5" })], true);
  const child = st.nodes.get(`sub/P/claude/${S}/${A}`);
  assert.equal(child.models.size, 0);
  assert.equal(st.identity(child).verified, false);
  assert.equal(st.identity(child).role, null);
  st.ingest([tel("u", "usage", { agent: A, model: "claude-sonnet-5-5", usage_src: "transcript", input: 1 })], true);
  assert.equal(st.identity(child).family, "sonnet"); assert.equal(st.identity(child).color, "#19e6d2");
  assert.equal(st.identity(st.nodes.get("agent/P/claude/" + S)).family, "opus"); assert.equal(st.identity(st.nodes.get("agent/P/claude/" + S)).color, "#a566ff");
});

test("enerji yalnız gerçek olay tazeliğinden: olay yoksa sönük, çalışırken tam, bitince sakin", () => {
  const st = createStore(), key = "agent/P/claude/" + S;
  assert.ok(st.energy(st.nodes.get("provider/claude")) < 0.2 && st.energy(st.nodes.get("provider/codex")) < 0.2, "olaysız merkezler sönük");
  st.ingest([tel("s", "turn_start", { model: "claude-opus-5-5" }), ev("r", { op: "read", path: "P/a.ts" })], true);
  assert.equal(st.energy(st.nodes.get(key)), 1);
  assert.ok(st.energy(st.nodes.get("provider/claude")) > 0.9);
  assert.ok(st.energy(st.nodes.get("provider/codex")) < 0.2, "diğer merkez bağımsız kalır");
  assert.ok(st.energy(st.nodes.get(key), Date.now() + 40000) < 0.5, "olay gelmezse enerji düşer");
  st.ingest([tel("e", "turn_end")], true);
  assert.ok(st.energy(st.nodes.get(key)) < 0.2);
});

test("yerleşim: merkezler/ajanlar/alt ajanlar/modeller/projeler birbirini dışlar (portre ve yatay)", () => {
  for (const portrait of [true, false]) {
    const st = createStore(), ids = ["1", "2", "3"].map((c) => c.repeat(20));
    const events = [];
    ["FABRIKATOR", "PAYTIME", "VAYYMATIK", "AI-BRAIN"].forEach((p, i) => events.push(ev("f" + i, { op: "read", path: p + "/a.ts", project: p })));
    ids.forEach((sid, i) => { events.push(tel("s" + i, "session_start", { session: sid, model: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"][i] })); events.push(tel("a" + i, "agent_start", { session: sid, agent: String(i + 4).repeat(20) })); events.push(tel("b" + i, "agent_start", { session: sid, agent: String(i + 7).repeat(20) })); });
    events.push(tel("cx", "session_start", { src: "codex", session: "9".repeat(20), model: "gpt-5.1-codex" }));
    st.ingest(events, true);
    const lay = new Layout(st); lay.setPortrait(portrait);
    for (let i = 0; i < 400; i++) lay.step();
    const rad = (n) => ({ core: L.coreR, provider: L.coreR, project: L.projR, agent: 17, subagent: 14, model: 10 }[n.kind]);
    const nodes = [...st.nodes.values()].filter((n) => st.isVisible(n.key) && rad(n) && n.x !== undefined);
    assert.ok(nodes.filter((n) => n.kind === "provider").length === 2 && nodes.some((n) => n.kind === "subagent") && nodes.filter((n) => n.kind === "project").length >= 4);
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j], d = Math.hypot(a.x - b.x, a.y - b.y, 0);
      assert.ok(d >= rad(a) + rad(b) - 1, `${portrait ? "portre" : "yatay"}: ${a.key} ↔ ${b.key} ${d.toFixed(0)} < ${rad(a) + rad(b)}`);
    }
  }
});

test("transcript'ten gelen kimlik: ana Opus, alt ajan Sonnet; geri doldurulan alt ajan türü sonradan etikete yazılır", () => {
  const st = createStore(), main = "agent/P/claude/" + S, sub = `sub/P/claude/${S}/${A}`;
  st.ingest([tel("u0", "usage", { agent: A, model: "claude-sonnet-5-5", usage_src: "transcript", input: 1 }), tel("t0", "tool_start", { tool: "Grep", model: "claude-opus-5-5" })], false);
  assert.equal(st.identity(st.nodes.get(main)).family, "opus");
  assert.equal(st.identity(st.nodes.get(sub)).family, "sonnet");
  assert.equal(st.identity(st.nodes.get(sub)).via, "usage:transcript");
  assert.match(st.nodes.get(sub).label, /^Alt ajan /);
  st.ingest([tel("t1", "tool_start", { agent: A, agentName: "general-purpose", tool: "Read" })], true);
  assert.equal(st.nodes.get(sub).label, "general-purpose");
});

test("kimlik en son doğrulanan model; gecikmiş eski olay yeni modeli ezmez", () => {
  const st = createStore(), key = "agent/P/claude/" + S;
  st.ingest([tel("a", "tool_start", { model: "claude-opus-5-5", at: iso(30) }), tel("b", "tool_start", { model: "claude-sonnet-5-5", at: iso(10) })], true);
  assert.equal(st.identity(st.nodes.get(key)).family, "sonnet");
  st.ingest([tel("c", "tool_start", { model: "claude-opus-5-5", at: iso(5) })], true);
  assert.equal(st.identity(st.nodes.get(key)).family, "opus");
  st.ingest([tel("d", "tool_start", { model: "claude-haiku-4-5", at: iso(60) })], true);
  assert.equal(st.identity(st.nodes.get(key)).family, "opus");
});

const link = (id, event, src, to, over = {}) => ({ kind: "link", id, src, to, event, thread: "c".repeat(20), at: iso(0), ...over });

test("NEXUS LINK: canlı olay iki ajan merkezi arasında darbe ve etiket üretir; geçmişte efekt yok", () => {
  const st = createStore();
  const fx = st.ingest([link("l1", "link_ask", "claude", "codex")], true);
  assert.equal(fx.length, 1);
  assert.deepEqual([fx[0].type, fx[0].from, fx[0].to, fx[0].kind, fx[0].color], ["pulse", "provider/claude", "provider/codex", "handoff", "#7cc4ff"]);
  assert.equal(st.feed.at(-1).text, "Claude Code → Codex · soru");
  const back = st.ingest([link("l2", "link_reply", "codex", "claude")], true);
  assert.deepEqual([back[0].from, back[0].to, back[0].kind, back[0].color], ["provider/codex", "provider/claude", "handoff-return", "#8ef0b4"]);
  assert.equal(st.feed.at(-1).text, "Codex → Claude Code · yanıt");
  const colors = { link_task: "#ffb86b", link_review: "#c39bff", link_notify: "#9aa4b2", link_cancel: "#ff6b6b", link_expire: "#ff6b6b", link_done: "#ffe082" };
  for (const [ev, c] of Object.entries(colors)) assert.equal(st.ingest([link("x" + ev, ev, "claude", "codex")], true)[0].color, c, ev);
  assert.equal(st.ingest([link("hist", "link_ask", "claude", "codex")], false).length, 0);
  assert.equal(st.ingest([link("hist", "link_ask", "claude", "codex")], true).length, 0, "aynı olay tekrarında efekt yok");
  assert.ok(![...st.nodes.keys()].some((k) => k.startsWith("project/undefined") || k.startsWith("agent/")), "link olayı proje/ajan düğümü üretmez");
  assert.equal(st.nodes.get("provider/claude").kind, "provider");
});

test("NEXUS LINK: diğer olay türlerinin görünümü değişmez", () => {
  const st = createStore();
  st.ingest([link("l1", "link_notify", "codex", "claude", { project: "P" })], true);
  const fx = st.ingest([ev("r1", { op: "read", path: "P/a.ts" })], true);
  assert.ok(fx.length === 1 && fx[0].kind === "read");
  assert.equal(st.feed.at(-1).text, "Claude Code · Dosya okuma · P/a.ts");
});

test("alt ajan: istenen ve gerçek model/efor ayrı; üst ajan modeli çocuğa atanmaz; token toplamı", () => {
  const st = createStore();
  st.ingest([
    tel("p", "usage", { model: "claude-opus-5-5", effort: "high", input: 100, usage_key: "p".repeat(20), usage_src: "transcript" }),
    tel("c1", "usage", { agent: A, agentName: "uygulayici", model: "claude-sonnet-5-5", effort: "medium", requestedModel: "sonnet", requestedEffort: "medium", input: 3, output: 2, usage_key: "q".repeat(20), usage_src: "transcript" }),
    tel("c2", "usage", { agent: A, agentName: "uygulayici", model: "claude-sonnet-5-5", effort: "medium", input: 5, output: 1, usage_key: "r".repeat(20), usage_src: "transcript" }),
    tel("c3", "usage", { agent: A, input: 9, usage_key: "q".repeat(20) }), // aynı istek yinelenir: toplanmaz, en büyük kalır
  ], false);
  const sub = [...st.nodes.values()].find((n) => n.kind === "subagent");
  assert.equal(sub.label, "uygulayici");
  const mi = st.modelInfo(sub);
  assert.equal(mi.requested, "sonnet · medium");
  assert.equal(mi.actual, "claude-sonnet-5-5 · medium");
  assert.equal(mi.mismatch, false);
  assert.deepEqual([mi.tokens.input, mi.tokens.output, mi.requests], [14, 3, 2]);
  const detail = Object.fromEntries(st.detail(sub));
  assert.equal(detail["İstenen"], "sonnet · medium");
  assert.equal(detail["Gerçek"], "claude-sonnet-5-5 · medium");
  st.setMeta({ rollup: { byModel: [], bySession: [], byAgent: [
    { session: S, agent: A, src: "claude", input: 200, output: 9, cached: null, reasoning: 2, requests: 5 },
  ] } });
  const storedDetail = Object.fromEntries(st.detail(sub));
  assert.equal(storedDetail["Token · girdi"], "200");
  assert.equal(storedDetail["Token · önbellek okuma"], "ölçülemiyor");
  assert.equal(storedDetail["Token · akıl yürütme"], "2");
});

test("alt ajan: istenen ≠ gerçek aile → MODEL FARKLI; gerçek yoksa MODEL DOĞRULANMADI", () => {
  const st = createStore();
  st.ingest([tel("c1", "usage", { agent: A, agentName: "uygulayici", model: "claude-opus-5-5", requestedModel: "sonnet", requestedEffort: "low", input: 1, usage_key: "q".repeat(20) })], false);
  const sub = [...st.nodes.values()].find((n) => n.kind === "subagent");
  assert.equal(st.modelInfo(sub).mismatch, true);
  assert.ok(st.detail(sub).some(([k, v]) => k === "Uyarı" && /MODEL FARKLI/.test(v)));
  const st2 = createStore();
  st2.ingest([tel("m", "usage", { model: "claude-opus-5-5", input: 1 }), tel("s", "agent_start", { agent: A, agentName: "uygulayici", requestedModel: "sonnet" })], false);
  const s2 = [...st2.nodes.values()].find((n) => n.kind === "subagent");
  const mi = st2.modelInfo(s2);
  assert.equal(mi.actual, null);
  assert.equal(mi.verified, false);
  assert.equal(Object.fromEntries(st2.detail(s2))["Gerçek"], "MODEL DOĞRULANMADI");
});
