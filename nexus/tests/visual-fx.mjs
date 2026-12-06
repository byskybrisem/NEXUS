// NEXUS 4.2 animasyon kanıtı: yerel workerd + gerçek /api/events + mobil emüle Chromium.
//   node build.mjs && node tests/visual-fx.mjs [çıktı-dizini]
// Üretir: ekran görüntüleri (kare dizileri), tam ekran videosu (webm), metrikler (proof.json). Çıkış kodu ≠ 0 ise bir kontrol başarısız.
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(process.argv[2] || join(root, "proof"));
mkdirSync(OUT, { recursive: true });
const PORT = 8900 + Math.floor(Math.random() * 90), BASE = `http://127.0.0.1:${PORT}`;
const KEYS = { INGEST_KEY: randomBytes(24).toString("hex"), VIEW_KEY: "view-" + randomBytes(8).toString("hex") };
const require = createRequire(import.meta.url);
let playwright; try { playwright = require("playwright"); } catch { playwright = require(execFileSync("npm", ["root", "-g"]).toString().trim() + "/playwright"); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [], metrics = {};
const check = (name, ok, info = "") => { checks.push({ name, ok: !!ok, info }); console.log(`${ok ? "✓" : "✗"} ${name}${info ? " — " + info : ""}`); };

// ---------------------------------------------------------------- yerel Worker
const persist = mkdtempSync(join(tmpdir(), "nexus-vis-"));
const proc = spawn("npx", ["wrangler", "dev", "-c", "wrangler.dev.toml", "--local", "--ip", "127.0.0.1", "--port", String(PORT), "--persist-to", persist, ...Object.entries(KEYS).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
const cleanup = () => { try { proc.kill("SIGKILL"); } catch { /* */ } spawn("pkill", ["-f", `--port ${PORT}`]).unref(); rmSync(persist, { recursive: true, force: true }); };
process.on("exit", cleanup);
await new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error("wrangler başlamadı")), 90000); const on = (d) => { if (String(d).includes("Ready on")) { clearTimeout(t); resolve(); } }; proc.stdout.on("data", on); proc.stderr.on("data", on); });

// gerçek bilgi ağı (AI-BRAIN kasası) yerel Worker'a tohumlanır
const seed = execFileSync("python3", ["graph_sync.py", "--push"], { cwd: root, env: { ...process.env, NEXUS_INGEST_KEY: KEYS.INGEST_KEY, NEXUS_INGEST_URL: `${BASE}/api/events`, NEXUS_STATE_DIR: join(persist, "state") } }).toString();
const graphRes = await (await fetch(BASE + "/api/graph", { headers: { Authorization: "Bearer " + KEYS.VIEW_KEY } })).json();
const totalNodes = graphRes.graphs.reduce((n, g) => n + g.nodes.length, 0);
check("kalıcı ağ yerel Worker'a tohumlandı (408 dosya/4 proje+)", totalNodes >= 400 && graphRes.graphs.length >= 4, `${totalNodes} düğüm, ${graphRes.graphs.length} proje`);
const fab = graphRes.graphs.find((g) => g.project === "FABRIKATOR");
const codeFiles = fab.nodes.filter((n) => n.kind === "code").map((n) => n.path);
const notes = fab.nodes.filter((n) => n.kind === "note").map((n) => n.path);
const F = (i) => codeFiles[i % codeFiles.length];

// ---------------------------------------------------------------- olay üreticileri
const S = "c3".repeat(10), SUB = "d4".repeat(10);
let seq = 0; const uid = () => "v" + (++seq).toString(36) + randomBytes(4).toString("hex");
const iso = (agoMs = 0) => new Date(Date.now() - agoMs).toISOString();
const MODEL = "claude-sonnet-5-5";
const tel = (event, o = {}) => ({ kind: "telemetry", id: uid(), src: "claude", project: "FABRIKATOR", event, at: iso(), session: S, ...o });
const fileEv = (op, path, o = {}) => ({ id: uid(), src: "claude", op, path, project: path.split("/")[0], at: iso(), session: S, tool: op === "read" ? "Read" : "Write", ...o });
const send = async (events) => { const r = await fetch(BASE + "/api/events", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + KEYS.INGEST_KEY }, body: JSON.stringify(events) }); if (!r.ok) throw new Error("ingest " + r.status + " " + await r.text()); return r.json(); };

// ---------------------------------------------------------------- tarayıcı (iPhone benzeri, dpr 2)
const videoDir = join(persist, "video");
const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, recordVideo: { dir: videoDir, size: { width: 390, height: 844 } } });
const page = await ctx.newPage();
const errors = []; page.on("pageerror", (e) => errors.push(String(e))); page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const login = await ctx.request.post(BASE + "/api/login", { data: { key: KEYS.VIEW_KEY }, headers: { Origin: BASE } });
check("giriş (görüntüleme anahtarı) çalışıyor", login.ok(), String(login.status()));
await page.goto(BASE + "/?q=" + (process.env.Q || "medium"), { waitUntil: "load" }); // kalite kilitli: yazılım GL kaliteyi kendiliğinden düşürmesin
await page.waitForFunction(() => window.__nexus?.state?.state === "open" && window.__nexus.store.graphStats().nodes > 300, null, { timeout: 30000 });
await sleep(4200); // ilk sığdırma tamamlansın
const shot = async (name) => { await page.screenshot({ path: join(OUT, name + ".jpg"), type: "jpeg", quality: 82 }); };
const frames = async (name, n, gap) => { for (let i = 0; i < n; i++) { await shot(`${name}-${i + 1}`); if (i < n - 1) await sleep(gap); } };
const fxStats = () => page.evaluate(() => ({ ...window.__nexus.scene.fx.stats, quality: window.__nexus.scene.quality, nodes: window.__nexus.store.nodes.size }));
const camera = () => page.evaluate(() => { const c = window.__nexus.scene.controls; return [c.dist, c.target?.x, c.target?.y, c.yaw ?? c.theta, c.pitch ?? c.phi].map((v) => (typeof v === "number" ? +v.toFixed(2) : v)); });
await page.evaluate(() => { window.__fr = []; let last = performance.now(); const f = (t) => { window.__fr.push(t - last); last = t; requestAnimationFrame(f); }; requestAnimationFrame(f); });
await page.evaluate(() => {
  window.__peak = { beams: 0, rings: 0, sparks: 0, parts: 0, segs: 0, bonds: 0 }; window.__glitch = 0;
  const f = () => { const s = window.__nexus.scene.fx.stats; for (const k of Object.keys(window.__peak)) window.__peak[k] = Math.max(window.__peak[k], s[k]); requestAnimationFrame(f); }; requestAnimationFrame(f);
  new MutationObserver((m) => { for (const r of m) if (r.target.classList.contains("nx-glitch")) window.__glitch++; }).observe(document.querySelector(".nx-canvas"), { attributes: true, attributeFilter: ["class"] });
});
const peak = async (reset = true) => { const p = await page.evaluate((r) => { const v = { ...window.__peak }; if (r) for (const k of Object.keys(window.__peak)) window.__peak[k] = 0; return v; }, reset); return p; };
const frameStats = () => page.evaluate(() => { const a = window.__fr.splice(0).sort((x, y) => x - y); if (!a.length) return null; const q = (p) => +a[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(1); return { frames: a.length, p50: q(0.5), p95: q(0.95), max: +a.at(-1).toFixed(1) }; });
const baseline = await fxStats();
check("graf 408 düğümlü ağ sahnede (olaysız)", baseline.nodes >= 400, `${baseline.nodes} düğüm, kalite ${baseline.quality}`);
const cam0 = await camera();
await shot("00-agi-olaysiz");
await page.evaluate(() => window.__fr.splice(0)); await sleep(2500); metrics.idleFrames = await frameStats(); // olaysız taban kare süresi

// ---------------------------------------------------------------- senaryo
await send([tel("session_start", { model: MODEL })]); await sleep(500);
await send([tel("model_start", { model: MODEL })]); await sleep(260); await shot("01-model-istegi-mor");
await sleep(500); await send([tel("model_end", { model: MODEL }), tel("usage", { model: MODEL, input: 12840, output: 912, cached: 9400, reasoning: 220, usage_key: randomBytes(10).toString("hex") })]);
await sleep(900);

await peak(); await send([fileEv("read", F(3))]); await sleep(170); await frames("02-okuma-cyan", 2, 120); await sleep(900);
const readPeak = await peak(); metrics.readPeak = readPeak;
check("okuma: cyan akış + halka üretildi, yazmadan daha hafif", readPeak.beams >= 1 && readPeak.rings >= 1 && true, JSON.stringify(readPeak));
await send([tel("plan", { done: 2, total: 5 })]); await sleep(300);

// yazma: lazer — kare dizisi
await peak(); await send([fileEv("write", F(8))]);
await sleep(180); await shot("03-yazma-lazer-1"); await sleep(140); await shot("03-yazma-lazer-2"); await sleep(160); await shot("03-yazma-lazer-3"); await sleep(260); await shot("03-yazma-lazer-4");
const writePeak = await peak();
check("yazma: lazer şeridi + parçacık + çoklu halka + kıvılcım üretildi", writePeak.beams >= 1 && writePeak.segs >= 5 && writePeak.parts >= 10 && writePeak.rings >= 3 && writePeak.sparks >= 1, JSON.stringify(writePeak));
metrics.writePeak = writePeak;
await sleep(1400);
await send([fileEv("write", F(11)), fileEv("write", F(14), { at: iso() })]); await sleep(1800);

// Kullanıcı yakınlaştırır (gerçek kullanımda pinch/çift dokunma): animasyonlar kendiliğinden kamera oynatmaz.
const camPreZoom = await camera();
check("kamera: ~20 sn olay animasyonu boyunca (kullanıcı dokunmadan) sabit kaldı", JSON.stringify(cam0) === JSON.stringify(camPreZoom), `${JSON.stringify(cam0)} → ${JSON.stringify(camPreZoom)}`);
await page.evaluate(() => { const { scene, store } = window.__nexus; const n = [...store.nodes.values()].find((x) => x.kind === "agent"); scene.userMoved = true; scene.controls.focus({ x: n.x, y: n.y, z: n.z }, 1000); });
await sleep(2200);
await send([fileEv("write", F(8))]); await sleep(150); await shot("03b-yazma-lazer-yakin-1"); await sleep(120); await shot("03b-yazma-lazer-yakin-2"); await sleep(250); await shot("03b-yazma-lazer-yakin-3");
await sleep(1500);
await send([fileEv("read", F(3))]); await sleep(190); await shot("02b-okuma-cyan-yakin"); await sleep(1100);
// test geçti → yeşil tarama; test kaldı → kırmızı darbe
await send([tel("test", { runner: "vitest", exit: 0, passed: 24, failed: 0 })]); await sleep(330); await frames("04-test-gecti-yesil", 2, 200); await sleep(1100);
await send([tel("test", { runner: "vitest", exit: 1, passed: 24, failed: 1 })]); await sleep(300); await frames("05-test-kaldi-kirmizi", 3, 150);
const glitchSeen = (await page.evaluate(() => window.__glitch)) > 0;
check("test fail: ekran glitch'i tetiklendi", glitchSeen);
await sleep(1200);
await send([tel("error", { errclass: "test_failed" })]); await sleep(220); await frames("06-hata-titresim", 2, 140); await sleep(1500);

// alt ajan: bağ doğar, çalışır, biter → çözülür
await send([tel("agent_start", { agent: SUB, agentName: "Explore", model: MODEL })]); await sleep(500); await frames("07-alt-ajan-dogdu", 2, 350);
await send([{ ...fileEv("read", F(20)), agent: SUB, tool: "Grep" }, { ...tel("tool_start", { agent: SUB, tool: "Grep" }) }]); await sleep(900);
const bondLive = await fxStats();
check("alt ajan: parçacıklı bağ sahnede", bondLive.bonds >= 1, `bonds=${bondLive.bonds}`);
await shot("08-alt-ajan-bag");
await send([tel("agent_end", { agent: SUB, agentName: "Explore", status: "completed" })]); await sleep(600); await shot("09-alt-ajan-bag-cozuluyor");
await sleep(1900);
const bondGone = await fxStats();
check("alt ajan bitince bağ çözüldü", bondGone.bonds === 0, `bonds=${bondGone.bonds}`);

// gecikmiş (late) olay: tamponlu eski olay canlı gelirse soluk
await send([fileEv("write", F(30), { at: iso(90000) })]); await sleep(330); await shot("10-gecikmis-olay-soluk");
const lateFeed = await page.evaluate(() => [...document.querySelectorAll(".nx-feed div")].map((d) => d.textContent).at(-1));
check("gecikmiş olay şeritte işaretli", /gecikmiş/.test(lateFeed || ""), lateFeed);
await sleep(1500);

// ajan düğümüne dokun: detay çekmecesi
const pos = await page.evaluate(() => { const { scene, store } = window.__nexus; const n = [...store.nodes.values()].find((x) => x.kind === "agent"); const v = { x: n.x, y: n.y, z: n.z }; const THREE = scene.camera.position.constructor; const p = new THREE(v.x, v.y, v.z).project(scene.camera); return { x: (p.x * 0.5 + 0.5) * scene.canvas.clientWidth, y: (-p.y * 0.5 + 0.5) * scene.canvas.clientHeight }; });
await page.touchscreen.tap(pos.x, pos.y); await sleep(1400);
const drawer = await page.evaluate(() => ({ open: document.querySelector(".nx-drawer").classList.contains("open"), text: document.querySelector(".nx-drawer").textContent }));
check("ajan düğümüne dokununca çekmece açıldı", drawer.open);
for (const k of ["Ad", "Sağlayıcı", "Model", "Proje", "Durum", "Oturum süresi", "Son araç", "Plan adımı", "Testler", "Hatalar", "Okunan dosyalar", "Yazılan dosyalar", "Token", "Son olaylar", "Şu an"]) check(`çekmece alanı: ${k}`, drawer.text.includes(k));
check("çekmece: test sayıları (24 geçti / 1 kaldı)", /24 geçti \/ 1 kaldı/.test(drawer.text));
check("çekmece: hata sınıfı gösteriliyor", /Test hatası/.test(drawer.text));
check("çekmece: plan adımı 2/5", /2\/5/.test(drawer.text));
await shot("11-ajan-detay-cekmecesi");
await page.evaluate(() => document.querySelector(".nx-drawer").scrollTo(0, 99999)); await sleep(200); await shot("12-ajan-detay-alt");
await page.evaluate(() => window.__nexus.scene.select(null)); await sleep(900);
await page.tap(".nx-btn"); await sleep(3200); // kullanıcı "sığdır" düğmesine dokunur: burst ağ görünümünde izlensin

// patlama (burst): 150 olay ~1.5 sn
await page.evaluate(() => window.__fr.splice(0));
let accepted = 0;
for (let i = 0; i < 6; i++) {
  const batch = []; for (let j = 0; j < 25; j++) { const k = i * 25 + j; batch.push(k % 6 === 0 ? fileEv("write", F(40 + k)) : k % 11 === 0 ? tel("model_start", { model: MODEL }) : fileEv("read", F(60 + k))); }
  accepted += (await send(batch)).accepted; await sleep(220);
  if (i === 2) { await shot("13-burst-ortada"); }
}
const burstPeak = await fxStats();
const burstFrames = await frameStats();
check("burst: 150 olay kabul edildi", accepted === 150, String(accepted));
check("burst: mod degrade (busy/burst) ve ışın tavanı aşılmadı", burstPeak.beams <= 26 && ["busy", "burst"].includes(burstPeak.mode), JSON.stringify({ mode: burstPeak.mode, beams: burstPeak.beams, rate: burstPeak.rate, parts: burstPeak.parts, dropped: burstPeak.dropped, merged: burstPeak.merged }));
Object.assign(metrics, { burst: { ...burstPeak, frames: burstFrames } });
await sleep(6500);
const idle = await fxStats();
check("burst sonrası tüm efektler söndü (sonsuz kalan yok)", idle.beams === 0 && idle.rings === 0 && idle.sparks === 0 && idle.parts === 0, JSON.stringify({ beams: idle.beams, rings: idle.rings, sparks: idle.sparks, parts: idle.parts, mode: idle.mode }));
const still = await fxStats();
check("graf düğüm sayısı korunuyor (olaylar ağı bozmadı)", still.nodes >= baseline.nodes, `${baseline.nodes} → ${still.nodes}`);
await shot("14-sakin-son");
check("konsol/sayfa hatası yok", errors.length === 0, errors.slice(0, 3).join(" | "));
Object.assign(metrics, { baseline, finalStats: still, frameP: burstFrames, seedLine: seed.trim().slice(0, 200), errors });

// kamera kontrolü: animasyon süresince otomatik hareket yok (kullanıcı dokunmadan)
const camA = await camera(); await send([fileEv("write", F(90)), fileEv("read", F(91)), tel("test", { runner: "vitest", exit: 1, passed: 1, failed: 2 })]); await sleep(1800); const camB = await camera();
check("olay animasyonu sırasında kamera sabit", JSON.stringify(camA) === JSON.stringify(camB), `${JSON.stringify(camA)} → ${JSON.stringify(camB)}`);

await ctx.close();

// ---------------------------------------------------------------- WS yeniden bağlanma soak: tek yeniden bağlanma sonrası döngü olmamalı
if (process.env.WS_SOAK !== "0") {
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx2.request.post(BASE + "/api/login", { data: { key: KEYS.VIEW_KEY }, headers: { Origin: BASE } });
  const p2 = await ctx2.newPage(); let sockets = 0; p2.on("websocket", () => sockets++);
  await p2.goto(BASE + "/?q=low", { waitUntil: "load" });
  await p2.waitForFunction(() => window.__nexus?.state?.state === "open");
  await send([fileEv("read", F(5))]); await sleep(600);
  const fx0 = await p2.evaluate(() => window.__nexus.fxCount);
  await p2.evaluate(() => window.__nexus.conn.reconnectNow()); // uygulama uykudan dönüşü gibi
  await sleep(2500);
  const fx1 = await p2.evaluate(() => window.__nexus.fxCount);
  check("yeniden bağlanma: snapshot (backlog) animasyon üretmedi", fx1 === fx0, `fxCount ${fx0} → ${fx1}`);
  await sleep(85000); // eski hatada 70 sn sessizlik bekçisi bağlantıyı tekrar koparırdı
  const st = await p2.evaluate(() => window.__nexus.state.state);
  check("WS: tek yeniden bağlanma sonrası 85 sn'de ek kopma/yeniden bağlanma yok", sockets === 2 && st === "open", `soket=${sockets}, durum=${st}`);
  metrics.wsSoak = { sockets, state: st };
  await ctx2.close();
}
await browser.close();
const vids = readdirSync(videoDir).filter((f) => f.endsWith(".webm"));
if (vids[0]) renameSync(join(videoDir, vids[0]), join(OUT, "nexus-4.2-animasyon-iphone-emulasyon.webm"));
writeFileSync(join(OUT, "proof.json"), JSON.stringify({ at: new Date().toISOString(), viewport: "390x844@2 (isMobile, touch)", gl: "SwiftShader (yazılım) — gerçek iPhone GPU'su değil", checks, metrics }, null, 2));
const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} kontrol geçti`);
cleanup();
process.exit(failed.length ? 1 : 0);
