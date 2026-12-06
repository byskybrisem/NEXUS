#!/usr/bin/env node
// Dağıtım sonrası doğrulama. Kullanım:
//   NEXUS_URL=https://nexus.example.invalid node tests/post-deploy-check.mjs
// İsteğe bağlı (sohbete/loga yazılmaz): VIEW_KEY → giriş+WebSocket+history, INGEST_KEY → ingest alım testi.
const BASE = (process.env.NEXUS_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const results = [];
const check = async (name, fn) => { try { await fn(); results.push([name, "ok"]); } catch (e) { results.push([name, "HATA: " + e.message]); } };
const expect = (c, m) => { if (!c) throw new Error(m); };
const wsReject = (path, protos = []) => new Promise((res) => { const ws = new WebSocket(BASE.replace(/^http/, "ws") + path, protos); ws.onopen = () => { ws.close(); res(false); }; ws.onerror = () => res(true); });

await check("health sürümü ≥ 4.1 (bilgi ağı sürümü)", async () => { const h = await (await fetch(BASE + "/health")).json(); expect(h.service === "nexus" && /^4\.(?:[1-9]|\d{2,})\./.test(h.version), JSON.stringify(h)); });
await check("PWA kabuğu + CSP", async () => { const r = await fetch(BASE + "/"); expect(r.status === 200, "status " + r.status); expect((r.headers.get("content-security-policy") || "").includes("script-src 'self'"), "CSP yok"); expect((await fetch(BASE + "/app.js")).status === 200, "app.js"); expect((await fetch(BASE + "/manifest.webmanifest")).status === 200, "manifest"); });
await check("anahtarsız history 401", async () => expect((await fetch(BASE + "/api/history")).status === 401, "401 değil"));
await check("anahtarsız ingest 401", async () => expect((await fetch(BASE + "/api/events", { method: "POST", headers: { "Content-Type": "application/json" }, body: "[]" })).status === 401, "401 değil"));
await check("anahtarsız OTLP 401", async () => expect((await fetch(BASE + "/v1/logs", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status === 401, "401 değil"));
await check("imzasız GitHub webhook 401", async () => expect((await fetch(BASE + "/api/github", { method: "POST", headers: { "X-GitHub-Event": "push", "X-Hub-Signature-256": "sha256=00" }, body: "{}" })).status === 401, "401 değil"));
await check("anahtarsız /api/graph GET ve POST 401", async () => { expect((await fetch(BASE + "/api/graph")).status === 401, "GET 401 değil"); expect((await fetch(BASE + "/api/graph", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status === 401, "POST 401 değil"); });
await check("anahtarsız /api/link/whoami 401 (yapılandırılmadıysa 503)", async () => { const r = await fetch(BASE + "/api/link/whoami"); expect(r.status === 401 || r.status === 503, "durum " + r.status); console.log("  /api/link/whoami anahtarsız: " + r.status + (r.status === 503 ? " (LINK anahtarları tanımlı değil)" : "")); });
await check("anahtarsız /native ve /ws reddedilir", async () => { expect(await wsReject("/native"), "/native açıldı"); expect(await wsReject("/ws"), "/ws açıldı"); });
if (process.env.VIEW_KEY) {
  await check("giriş + oturum + history", async () => {
    const l = await fetch(BASE + "/api/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ key: process.env.VIEW_KEY }) });
    expect(l.status === 200, "giriş " + l.status);
    const cookie = l.headers.get("set-cookie").split(";")[0];
    expect(!cookie.includes(process.env.VIEW_KEY), "çerez ham anahtarı içeriyor");
    expect((await fetch(BASE + "/api/session", { headers: { Cookie: cookie } })).status === 200, "session");
    const h = await fetch(BASE + "/api/history", { headers: { Cookie: cookie } });
    expect(h.status === 200 && Array.isArray((await h.json()).events), "history");
    const g = await fetch(BASE + "/api/graph", { headers: { Cookie: cookie } });
    expect(g.status === 200 && (g.headers.get("cache-control") || "").includes("no-store"), "graph " + g.status);
    const gs = (await g.json()).graphs || [];
    const nodes = gs.reduce((n, x) => n + x.nodes.length, 0);
    expect(nodes > 0, "sunucuda bilgi ağı boş (python3 nexus/graph_sync.py --push çalıştırılmadı)");
    expect(!JSON.stringify(gs).toLowerCase().includes("olvex"), "OLVEX verisi ağda");
    console.log(`  bilgi ağı: ${gs.length} galaksi, ${nodes} düğüm`);
  });
  await check("/native WebSocket snapshot", () => new Promise((res, rej) => {
    const ws = new WebSocket(BASE.replace(/^http/, "ws") + "/native", ["nexus-v2", "auth." + process.env.VIEW_KEY]);
    const t = setTimeout(() => rej(new Error("snapshot gelmedi")), 8000);
    let graphs = 0;
    ws.onmessage = (m) => { if (m.data === "pong") return; const d = JSON.parse(m.data); if (d.type === "graph") graphs++; if (d.type === "snapshot") { clearTimeout(t); ws.close(); graphs ? res() : rej(new Error("snapshot'tan önce graph mesajı gelmedi")); } };
    ws.onerror = () => rej(new Error("ws hata"));
  }));
}
if (process.env.INGEST_KEY) {
  await check("ingest alımı (tek test olayı, proje nexus-selfcheck)", async () => {
    const id = "selfcheck" + Date.now().toString(36);
    const r = await fetch(BASE + "/api/events", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + process.env.INGEST_KEY }, body: JSON.stringify([{ kind: "telemetry", id, src: "claude", project: "nexus-selfcheck", event: "session_start", at: new Date().toISOString(), session: "c0".repeat(10) }]) });
    expect(r.status === 200 && (await r.json()).accepted === 1, "ingest " + r.status);
  });
}
let bad = 0;
for (const [n, s] of results) { console.log((s === "ok" ? "✔ " : "✘ ") + n + (s === "ok" ? "" : " — " + s)); if (s !== "ok") bad++; }
console.log(bad ? `\n${bad} kontrol başarısız` : "\nTüm kontroller geçti");
process.exit(bad ? 1 : 0);
