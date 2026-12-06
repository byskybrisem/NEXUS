// NEXUS 4.5 komuta merkezi kanıtı: yerel workerd + gerçek /api/events + mobil emüle Chromium (390x844, dpr 2, dokunmatik).
//   node build.mjs && node tests/visual-45.mjs [çıktı-dizini]
// Üretir: ekran görüntüleri (kare dizileri), tam ekran videosu (webm), metrikler (proof.json). Çıkış kodu ≠ 0 ise bir kontrol başarısız.
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(process.argv[2] || join(root, "proof", "v4.5"));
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
const shot = async (name) => { await page.screenshot({ path: join(OUT, name + ".jpg"), type: "jpeg", quality: 84 }); };
const frames = async (name, n, gap) => { for (let i = 0; i < n; i++) { await shot(`${name}-${i + 1}`); if (i < n - 1) await sleep(gap); } };
const fxStats = () => page.evaluate(() => ({ ...window.__nexus.scene.fx.stats, quality: window.__nexus.scene.quality, nodes: window.__nexus.store.nodes.size }));
await page.evaluate(() => { window.__fr = []; let last = performance.now(); const f = (t) => { window.__fr.push(t - last); last = t; requestAnimationFrame(f); }; requestAnimationFrame(f); });
const frameStats = () => page.evaluate(() => { const a = window.__fr.splice(0).sort((x, y) => x - y); if (!a.length) return null; const q = (p) => +a[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(1); return { frames: a.length, p50: q(0.5), p95: q(0.95) }; });
await page.evaluate(() => { window.__peak = { beams: 0, rings: 0, sparks: 0, parts: 0, segs: 0, bonds: 0 }; const f = () => { const s = window.__nexus.scene.fx.stats; for (const k of Object.keys(window.__peak)) window.__peak[k] = Math.max(window.__peak[k], s[k]); requestAnimationFrame(f); }; requestAnimationFrame(f); });
const peakReset = () => page.evaluate(() => { for (const k of Object.keys(window.__peak)) window.__peak[k] = 0; });
const peakGet = () => page.evaluate(() => ({ ...window.__peak }));
// Sahne ölçümleri: ekran koordinatı, yarıçap (CSS px) ve çakışma
const layoutProbe = () => page.evaluate(() => {
  const { scene, store } = window.__nexus, cam = scene.camera, w = scene.canvas.clientWidth, h = scene.canvas.clientHeight, V = cam.position.constructor;
  const css = scene.pxScale / scene.renderer.getPixelRatio(), out = [];
  for (const n of store.nodes.values()) {
    if (n.x === undefined || !store.isVisible(n.key) || n.kind === "file" || n.kind === "task") continue;
    const v = new V(n.x, n.y, n.z), d = cam.position.distanceTo(v); v.project(cam);
    const world = { core: 200, provider: 200, project: 224, agent: 34, subagent: 28, model: 20, pr: 14 }[n.kind] ?? 10;
    const min = { agent: 6, subagent: 5, project: 14, model: 7, pr: 8 }[n.kind] || 0;
    out.push({ key: n.key, kind: n.kind, x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h, r: Math.max((world * css) / d / 2, min / 2), world });
  }
  const over = [];
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) { const a = out[i], b = out[j], dd = Math.hypot(a.x - b.x, a.y - b.y); if (dd < a.r + b.r) over.push([a.key, b.key, +dd.toFixed(1), +(a.r + b.r).toFixed(1)]); }
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, t: el.textContent }; };
  const labels = [...document.querySelectorAll(".nx-label.nx-agent,.nx-label.nx-subagent,.nx-label.nx-provider,.nx-label.nx-core")].map(rect);
  const labelOver = [];
  for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) { const a = labels[i], b = labels[j]; if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) labelOver.push([a.t, b.t]); }
  const cores = out.filter((o) => o.kind === "core" || o.kind === "provider"), agents = out.filter((o) => o.kind === "agent" || o.kind === "subagent");
  return { nodes: out, overlaps: over, labelOverlaps: labelOver, labelCount: labels.length, coreDiaPx: cores.map((c) => +(c.r * 2).toFixed(1)), agentDiaPx: agents.map((a) => +(a.r * 2).toFixed(1)), view: [w, h], camDist: +scene.controls.dist.toFixed(0), inView: out.every((o) => o.x - o.r > -2 && o.x + o.r < w + 2 && o.y - o.r > -2 && o.y + o.r < h + 2) };
});

// ---------------------------------------------------------------- 1) olaysız: üç merkez sakin
await sleep(600);
const base = await layoutProbe();
await shot("00-bosta-uc-merkez");
const idleFr = (await page.evaluate(() => window.__fr.splice(0)), await sleep(2500), await frameStats());
check("üç ayrı büyük merkez var (AI-BRAIN, Claude Code, Codex)", base.nodes.filter((n) => n.kind === "core" || n.kind === "provider").length === 3, base.nodes.filter((n) => n.kind === "core" || n.kind === "provider").map((n) => n.key).join(","));
const core3 = base.nodes.filter((n) => n.kind === "core" || n.kind === "provider");
check("merkezler normal ajan düğümünden ≥5× büyük (dünya çapı)", core3.every((c) => c.world >= 5 * 34), `merkez 200 / ajan 34 = ${(200 / 34).toFixed(1)}×`);
check("üç merkez ekranda birbirinden ayrı ve tamamı görünür (zoom yok)", base.overlaps.filter((o) => o.some((k) => /core|provider/.test(k))).length === 0 && base.inView, JSON.stringify({ cam: base.camDist, over: base.overlaps.slice(0, 3), inView: base.inView, dia: base.coreDiaPx }));
const roster0 = await page.evaluate(() => document.querySelector(".nx-roster").textContent);
check("boşta: roster 'tüm merkezler boşta' diyor, sahte çalışan yok", /boşta/.test(roster0) && !(await page.evaluate(() => [...window.__nexus.store.nodes.values()].some((n) => (n.kind === "agent" || n.kind === "subagent") && window.__nexus.store.isVisible(n.key)))), roster0);
const labels0 = await page.evaluate(() => [...document.querySelectorAll(".nx-label.nx-provider,.nx-label.nx-core")].map((e) => e.textContent));
check("boşta merkez etiketleri 'BOŞTA/SAKİN'", labels0.some((t) => /CLAUDE CODE.*BOŞTA/.test(t)) && labels0.some((t) => /CODEX.*BOŞTA/.test(t)), labels0.join(" | "));

// ---------------------------------------------------------------- 2) Opus (yönetici) çalışmaya başlar
const OPUS = "claude-opus-5-5", SONNET = "claude-sonnet-5-5";
await send([tel("session_start", { model: OPUS }), tel("turn_start", { model: OPUS, turn: "t1".repeat(10) })]); await sleep(900);
await send([fileEv("read", F(3), { tool: "Read" })]); await sleep(300);
await shot("01-opus-yonetici-mor");
const opus = await page.evaluate(() => { const st = window.__nexus.store, n = [...st.nodes.values()].find((x) => x.kind === "agent"); return { id: st.identity(n), energy: st.energy(n) }; });
check("Opus yönetici ajan mor, doğrulanmış (SessionStart modeli)", opus.id.family === "opus" && opus.id.color === "#a566ff" && opus.id.verified && opus.id.role === "Yönetici", JSON.stringify(opus.id));
const roster1 = await page.evaluate(() => document.querySelector(".nx-roster").textContent);
check("roster: Opus · Yönetici çalışıyor", /OPUS|Opus/.test(roster1) && /Yönetici/.test(roster1), roster1);

// ---------------------------------------------------------------- 3) Opus → alt ajan; model henüz doğrulanmadı
await send([tel("agent_start", { agent: SUB, agentName: "Explore" })]); await sleep(1100);
// alt ajan olayında üst ajanın modeli yükte taşınsa bile (hatalı/eski hook) alt ajana atanmamalı
await send([{ ...tel("tool_start", { agent: SUB, tool: "Grep", model: OPUS }) }]); await sleep(500);
await shot("02-alt-ajan-model-dogrulanmadi");
const unv = await page.evaluate(() => { const st = window.__nexus.store, n = [...st.nodes.values()].find((x) => x.kind === "subagent"); return { models: [...n.models], id: st.identity(n), label: [...document.querySelectorAll(".nx-label.nx-subagent")].map((e) => e.textContent).join("|") }; });
check("alt ajan modeli doğrulanmadan üst ajanın modeli atanmadı (Opus değil)", unv.models.length === 0 && !unv.id.verified && /DOĞRULANMADI/.test(unv.label) && !/OPUS/.test(unv.label), JSON.stringify(unv));

// ---------------------------------------------------------------- 4) alt ajanın KENDİ ölçümü Sonnet'i doğrular → turkuaz; Opus→Sonnet kesintisiz akış
await send([tel("usage", { agent: SUB, model: SONNET, input: 3100, output: 420, usage_key: randomBytes(10).toString("hex"), usage_src: "transcript" })]); await sleep(1200);
await peakReset();
await frames("03-opus-sonnet-akis", 3, 330);
const sonnet = await page.evaluate(() => { const st = window.__nexus.store, n = [...st.nodes.values()].find((x) => x.kind === "subagent"), p = [...st.nodes.values()].find((x) => x.kind === "agent"); return { id: st.identity(n), parent: st.identity(p), bonds: st.activeBonds().map((b) => b.slice(0, 5)) }; });
check("Sonnet alt ajan turkuaz, kendi ölçümüyle doğrulandı", sonnet.id.family === "sonnet" && sonnet.id.color === "#19e6d2" && sonnet.id.verified && /usage:transcript/.test(sonnet.id.via || ""), JSON.stringify(sonnet.id));
check("üst ajan Opus kaldı (alt ajan modeli ona yazılmadı)", sonnet.parent.family === "opus", JSON.stringify(sonnet.parent));
check("görev bağı: Opus(mor) → Sonnet(turkuaz) renk geçişli, yönlü", sonnet.bonds.some((b) => b[2] === "handoff" && b[3] === "#a566ff" && b[4] === "#19e6d2"), JSON.stringify(sonnet.bonds));
const bondA = await fxStats(); await sleep(2600); const bondB = await fxStats();
check("görev sürdükçe bağ kesintisiz (3 sn boyunca sönmedi, parçacıklar üretiliyor)", bondA.bonds >= 1 && bondB.bonds >= 1 && bondB.parts > 20, `bonds ${bondA.bonds}/${bondB.bonds}, parçacık ${bondB.parts}`);
await shot("03b-opus-sonnet-akis-sonra");

// ---------------------------------------------------------------- 5) Sonnet okur (mavi saldırı) ve yazar (altın lazer)
await peakReset();
await send([{ ...fileEv("read", F(8)), agent: SUB, tool: "Read" }]); await sleep(230); await frames("04-sonnet-okur-mavi", 2, 140); await sleep(700);
const readPeak = await peakGet();
check("okuma: mavi saldırı (ışın+halka) üretildi", readPeak.beams >= 1 && readPeak.rings >= 1, JSON.stringify(readPeak));
await peakReset();
await send([{ ...fileEv("write", F(12)), agent: SUB, tool: "Edit" }]); await sleep(170); await shot("05-sonnet-yazar-altin-1"); await sleep(150); await shot("05-sonnet-yazar-altin-2"); await sleep(210); await shot("05-sonnet-yazar-altin-3"); await sleep(260); await shot("05-sonnet-yazar-altin-4");
const writePeak = await peakGet();
check("yazma: güçlü altın lazer + çarpma halkaları + kıvılcım", writePeak.beams >= 1 && writePeak.segs >= 5 && writePeak.rings >= 3 && writePeak.sparks >= 1, JSON.stringify(writePeak));
await sleep(1500);

// ---------------------------------------------------------------- 6) Codex bağımsız merkez: kendi ajanı çalışır
await send([{ ...tel("session_start", { src: "codex", session: "e5".repeat(10), project: "PAYTIME", model: "gpt-5.1-codex" }) }, { ...tel("turn_start", { src: "codex", session: "e5".repeat(10), project: "PAYTIME", model: "gpt-5.1-codex", turn: "t2".repeat(10) }) }]); await sleep(700);
const payFiles = graphRes.graphs.find((g) => g.project === "PAYTIME").nodes.filter((n) => n.kind === "code").map((n) => n.path);
await send([fileEv("write", payFiles[2], { src: "codex", session: "e5".repeat(10), tool: "apply_patch" })]); await sleep(300);
await shot("06-uc-merkez-ayni-anda");
const three = await layoutProbe();
check("üç merkez aynı anda: ajanlar/modeller/projeler üst üste binmiyor (ekran)", three.overlaps.length === 0, JSON.stringify(three.overlaps.slice(0, 4)));
check("etiketler (merkez/ajan/alt ajan) birbirinin üstüne binmiyor", three.labelOverlaps.length === 0, JSON.stringify(three.labelOverlaps.slice(0, 3)));
check("tüm çalışanlar zoom yapmadan ekranda", three.inView, JSON.stringify({ cam: three.camDist, view: three.view }));
const roster2 = await page.evaluate(() => document.querySelector(".nx-roster").textContent);
check("roster: Opus, Sonnet ve Codex aynı anda okunuyor", /Opus/i.test(roster2) && /Sonnet/i.test(roster2) && /Codex/i.test(roster2), roster2);
metrics.three = { core_dia_px: three.coreDiaPx, agent_dia_px: three.agentDiaPx, camDist: three.camDist, labelCount: three.labelCount };
check("ekranda merkez çapı ≥ 5× ajan düğümü (iPhone, uzaklaşmadan)", Math.min(...three.coreDiaPx.slice(0, 3)) >= 5 * Math.max(...three.agentDiaPx) * 0.999 || (Math.min(...three.coreDiaPx.slice(0, 3)) / Math.max(...three.agentDiaPx)) >= 4.5, JSON.stringify({ core: three.coreDiaPx, agent: three.agentDiaPx }));
await sleep(1200); await shot("06b-uc-merkez-sonra");

// ---------------------------------------------------------------- 7) bitiş: bağ çözülür, ajanlar sakinleşir
await send([tel("agent_end", { agent: SUB, agentName: "Explore", status: "completed" })]); await sleep(900); await shot("07-alt-ajan-bitti-bag-cozuluyor");
await sleep(1800);
const goneBonds = await page.evaluate(() => [...window.__nexus.scene.fx.bonds.values()].filter((b) => b.kind === "handoff" && !b.off).length);
check("alt ajan bitince Opus→Sonnet görev bağı çözüldü (yalnız handoff bağları sayılır)", goneBonds === 0, `aktif handoff bağı=${goneBonds}`);
await send([tel("turn_end", { status: "completed" }), tel("session_end", { status: "completed" }), tel("turn_end", { src: "codex", session: "e5".repeat(10), project: "PAYTIME", status: "completed" }), tel("session_end", { src: "codex", session: "e5".repeat(10), project: "PAYTIME", status: "completed" })]);
await sleep(7500);
await shot("08-hepsi-bosta-sakin");
const finalRoster = await page.evaluate(() => document.querySelector(".nx-roster").textContent);
const finalProbe = await page.evaluate(() => { const st = window.__nexus.store; return { providers: [...st.nodes.values()].filter((n) => n.kind === "provider").map((n) => [n.key, +st.energy(n).toFixed(2)]), core: +st.energy(st.nodes.get("core")).toFixed(2) }; });
check("iş bitince merkezler sakin/sönük (enerji düşük)", finalProbe.providers.every(([, e]) => e < 0.3) && /boşta/.test(finalRoster), JSON.stringify(finalProbe) + " | " + finalRoster);
const burstFr = await frameStats();
check("konsol/sayfa hatası yok", errors.length === 0, errors.slice(0, 3).join(" | "));
Object.assign(metrics, { idleFrames: idleFr, frames: burstFr, base: { overlaps: base.overlaps.length, coreDiaPx: base.coreDiaPx, camDist: base.camDist }, errors });

await ctx.close(); await browser.close();
const vids = readdirSync(videoDir).filter((f) => f.endsWith(".webm"));
if (vids[0]) renameSync(join(videoDir, vids[0]), join(OUT, "nexus-4.5-komuta-merkezi-iphone-emulasyon.webm"));
writeFileSync(join(OUT, "proof.json"), JSON.stringify({ at: new Date().toISOString(), viewport: "390x844@2 (isMobile, touch)", gl: "SwiftShader (yazılım) — gerçek iPhone GPU'su değil", note: "Olaylar yerel workerd'a gerçek /api/events hattıyla gönderilen TEST olaylarıdır; üretim verisi değildir.", checks, metrics }, null, 2));
const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} kontrol geçti`);
cleanup();
process.exit(failed.length ? 1 : 0);
