import test from "node:test";
import assert from "node:assert/strict";
import { FxManager, FX_TIERS } from "../app/src/fx.js";

const nodes = () => new Map([
  ["agent", { key: "agent", kind: "agent", x: 0, y: 0, z: 0 }], ["file/a", { key: "file/a", kind: "file", x: 200, y: 20, z: 0 }], ["file/b", { key: "file/b", kind: "file", x: -150, y: 60, z: 80 }],
  ["model/m", { key: "model/m", kind: "model", x: 0, y: 220, z: 0 }], ["project/P", { key: "project/P", kind: "project", x: 100, y: -200, z: 0 }], ["sub", { key: "sub", kind: "subagent", x: 90, y: 90, z: 40 }],
]);
const run = (fx, N, from, to, dt = 16) => { let t = from; while (t < to) { t += dt; fx.step(t, N); } return t; };
const pulse = (kind, to = "file/a", over = {}) => ({ type: "pulse", from: "agent", to, color: kind === "write" ? "#ff9d4d" : "#4de1f5", kind, ...over });

test("okuma ışını: parçacık + şerit + varışta halka; süre dolunca sahneden kalkar", () => {
  const fx = new FxManager({ tier: "high" }), N = nodes();
  assert.equal(fx.spawn(pulse("read"), 0), "beam");
  fx.step(300, N);
  assert.ok(fx.out.pts.count > 5 && fx.out.rib.segs >= 3, "akış çiziliyor");
  let heat = 0, rings = 0, t = 300; while (t < 900) { t += 16; fx.step(t, N); heat = Math.max(heat, fx.heatOf("file/a", t)); rings = Math.max(rings, fx.stats.rings); }
  assert.ok(rings >= 1, "varışta çarpma halkası");
  assert.ok(heat > 0.5, "hedef ısındı");
  run(fx, N, 900, 3500);
  assert.deepEqual([fx.stats.beams, fx.stats.rings, fx.stats.sparks, fx.out.pts.count, fx.out.rib.segs, fx.out.rings.count], [0, 0, 0, 0, 0, 0], "hiçbir efekt sonsuza kalmaz");
});

test("yazma lazer ışını okumadan belirgin güçlü: daha geniş şerit, çok halka, kıvılcım, titreme", () => {
  const N = nodes();
  const fr = new FxManager({ tier: "high" }), fw = new FxManager({ tier: "high" });
  fr.spawn(pulse("read"), 0); fw.spawn(pulse("write"), 0);
  const peak = (fx) => { let m = { w: 0, parts: 0, rings: 0, sparks: 0, shake: 0 }, t = 0; const off = {}; while (t < 1800) { t += 16; fx.step(t, N); const r = fx.out.rib; for (let i = 0; i < r.segs * 4; i++) m.w = Math.max(m.w, r.w[i]); m.parts = Math.max(m.parts, fx.out.pts.count); m.rings = Math.max(m.rings, fx.stats.rings); m.sparks = Math.max(m.sparks, fx.stats.sparks); if (fx.offsetOf("file/a", t, off)) m.shake = Math.max(m.shake, Math.hypot(off.x, off.y, off.z)); } return m; };
  const r = peak(fr), w = peak(fw);
  assert.ok(w.w > r.w * 1.5, `şerit genişliği ${w.w} > ${r.w}`);
  assert.ok(w.parts > r.parts, "daha çok parçacık");
  assert.ok(w.rings >= 3 && w.rings > r.rings, "çoklu halka + flash");
  assert.ok(w.sparks >= 1 && r.sparks >= 0 && w.shake > 0, "kıvılcım ve hedef titremesi");
});

test("gecikmiş (late) olay: soluk, kıvılcımsız, titremesiz, camsız; taze olay tam güç", () => {
  const N = nodes(), fresh = new FxManager({ tier: "high" }), late = new FxManager({ tier: "high" });
  let glitches = 0; late.onGlitch = () => glitches++;
  fresh.spawn(pulse("write"), 0); late.spawn(pulse("write", "file/a", { late: true, power: 0.3 }), 0);
  const off = {}; let lateShake = false, freshShake = false, lateSpark = 0, maxA = [0, 0];
  for (let t = 16; t < 1800; t += 16) { fresh.step(t, N); late.step(t, N); lateShake ||= late.offsetOf("file/a", t, off); freshShake ||= fresh.offsetOf("file/a", t, off); lateSpark = Math.max(lateSpark, late.stats.sparks); maxA[0] = Math.max(maxA[0], ...fresh.out.pts.alpha.slice(0, fresh.out.pts.count)); maxA[1] = Math.max(maxA[1], ...late.out.pts.alpha.slice(0, late.out.pts.count)); }
  assert.ok(freshShake && !lateShake && lateSpark === 0 && glitches === 0);
  assert.ok(maxA[1] < maxA[0] * 0.5, `soluk: ${maxA[1]} < ${maxA[0]}`);
});

test("test geçti → yeşil tarama (yazılan dosyalara); kaldı → kırmızı darbe + titreme + cam", () => {
  const N = nodes(); let glitch = 0;
  const ok = new FxManager({ tier: "high", onGlitch: () => glitch++ });
  ok.spawn({ type: "test", from: "agent", to: "project/P", targets: ["file/a", "file/b"], ok: true, passed: 24, failed: 0 }, 0);
  assert.equal(ok.beams.length, 2); assert.ok(ok.beams.every((b) => b.g > b.r && b.style === "scan"));
  assert.equal(glitch, 0);
  const bad = new FxManager({ tier: "high", onGlitch: () => glitch++ });
  bad.spawn({ type: "test", from: "agent", to: "project/P", targets: [], ok: false }, 0);
  assert.equal(bad.beams[0].to, "project/P"); assert.ok(bad.beams[0].r > bad.beams[0].g); assert.equal(glitch, 1);
  let shook = false, t = 0; const off = {};
  while (t < 1500) { t += 16; bad.step(t, N); shook ||= bad.offsetOf("project/P", t, off); }
  assert.ok(shook);
});

test("hata: kırmızı kısa çatlak kolları (≤3), titreme, tek cam; karmaşa yok", () => {
  const N = nodes(); let glitch = 0; const fx = new FxManager({ tier: "high", onGlitch: () => glitch++ });
  fx.spawn({ type: "shock", at: "agent", color: "#ff4d5e" }, 0);
  assert.equal(glitch, 1); assert.ok(fx.beams.length <= 3 && fx.beams.every((b) => b.style === "jag"));
  fx.spawn({ type: "shock", at: "agent", color: "#ff4d5e" }, 100);
  assert.equal(glitch, 1, "cam 700 ms içinde tekrarlanmaz");
  run(fx, N, 100, 2500);
  assert.equal(fx.beams.length + fx.rings.length, 0);
});

test("model: mor pulse + model düğümü parlar; dönüş daha soluk", () => {
  const N = nodes(), fx = new FxManager({ tier: "high" });
  fx.spawn({ type: "pulse", from: "agent", to: "model/m", color: "#b899ff", kind: "model" }, 0);
  run(fx, N, 0, 800);
  assert.ok(fx.heatOf("model/m", 800) > 0.5);
  assert.equal(fx.beams[0].style, "model");
});

test("alt ajan bağı: durumdan doğar, bitince 1.3 sn'de çözülür ve kalkar; limit aşılmaz", () => {
  const N = nodes(), fx = new FxManager({ tier: "low" });
  fx.syncBonds([["agent", "sub"]], 0);
  run(fx, N, 0, 800);
  assert.equal(fx.stats.bonds, 1); assert.ok(fx.out.rib.segs >= 1 && fx.out.pts.count >= 5);
  fx.syncBonds([], 800);
  const t = run(fx, N, 800, 1500); assert.equal(fx.stats.bonds, 1, "çözülme sürüyor");
  run(fx, N, t, 2300); assert.equal(fx.stats.bonds, 0);
  const many = [...Array(30)].map((_, i) => ["agent", "c" + i]); fx.syncBonds(many, 3000);
  assert.ok(fx.bonds.size <= FX_TIERS.low.bonds);
});

test("olay patlaması: kuyruk tavanı, birleştirme, düşük öncelik degrade; sonra her şey söner", () => {
  const N = nodes(), fx = new FxManager({ tier: "medium" });
  const res = { beam: 0, merged: 0, ring: 0, heat: 0, dropped: 0 };
  for (let i = 0; i < 400; i++) { const k = i % 7 === 0 ? "write" : i % 3 === 0 ? "model" : "read"; const r = fx.spawn(pulse(k, i % 2 ? "file/a" : "file/b"), i * 2); res[r]++; if (i % 20 === 0) fx.step(i * 2, N); }
  assert.equal(fx.stats.mode, "burst");
  assert.ok(fx.beams.length <= FX_TIERS.medium.beams, "ışın tavanı");
  assert.ok(res.merged > 0 && res.heat + res.ring > 0, JSON.stringify(res));
  let maxParts = 0, t = 800; while (t < 800 + 4500) { t += 16; fx.step(t, N); maxParts = Math.max(maxParts, fx.out.pts.count); }
  assert.ok(maxParts <= FX_TIERS.medium.parts);
  assert.deepEqual([fx.stats.beams, fx.stats.rings, fx.stats.sparks], [0, 0, 0], "burst sonrası kalıntı yok");
  assert.equal(fx.stats.mode, "normal");
});

test("burst'te yüksek öncelik (yazma/test/hata) düşük öncelikli ışını (okuma) kovar", () => {
  const fx = new FxManager({ tier: "low" });
  for (let i = 0; i < FX_TIERS.low.beams; i++) fx.spawn({ ...pulse("read", i % 2 ? "file/a" : "file/b"), from: "agent" + i }, i);
  assert.equal(fx.beams.length, FX_TIERS.low.beams);
  assert.equal(fx.spawn(pulse("write"), 20), "beam"); assert.equal(fx.stats.evicted, 1);
  assert.ok(fx.beams.some((b) => b.style === "write"));
});

test("düşük kalite: titreme/cam kapalı, küçük tavan; reduce-motion de titremeyi kapatır", () => {
  let glitch = 0; const lo = new FxManager({ tier: "low", onGlitch: () => glitch++ }), N = nodes();
  lo.spawn({ type: "shock", at: "agent", color: "#ff4d5e" }, 0); run(lo, N, 0, 800);
  assert.equal(glitch, 0); assert.equal(lo.offsetOf("agent", 100, {}), false);
  const rm = new FxManager({ tier: "high", reduce: true }); rm.spawn(pulse("write"), 0); run(rm, N, 0, 600);
  assert.equal(rm.offsetOf("file/a", 500, {}), false);
});

test("düğüm kaybolursa ışın sessizce düşer; hata fırlatmaz", () => {
  const N = nodes(), fx = new FxManager({ tier: "high" });
  fx.spawn(pulse("write"), 0); fx.step(100, N); N.delete("agent");
  assert.doesNotThrow(() => fx.step(200, N)); assert.equal(fx.stats.beams, 0);
});

test("arka plandan dönüş: büyük zaman sıçramasında bayat efekt çarpma üretmez", () => {
  const N = nodes(), fx = new FxManager({ tier: "high" });
  fx.spawn(pulse("write"), 0); fx.step(60000, N);
  assert.deepEqual([fx.stats.beams, fx.stats.rings, fx.stats.sparks, fx.out.pts.count], [0, 0, 0, 0]);
});


test("mobilde saldırı ışını bir saniyeden sonra da kaynak ile hedef arasında görünür", () => {
  const fx = new FxManager({ tier: "low" }), N = nodes();
  fx.spawn(pulse("read"), 0);
  fx.step(1500, N);
  assert.ok(fx.out.rib.segs >= 3);
  assert.ok(Math.max(...fx.out.rib.w.slice(0, fx.out.rib.segs * 4)) >= 7);
  assert.ok(fx.out.pts.count >= 10);
  const pos = fx.out.rib.pos.slice(0, fx.out.rib.segs * 12);
  assert.ok(Math.min(...pos.filter((_, i) => i % 3 === 0)) < 5);
  assert.ok(Math.max(...pos.filter((_, i) => i % 3 === 0)) > 195);
  run(fx, N, 1500, 5000);
  assert.equal(fx.stats.beams, 0);
});
