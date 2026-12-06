// NEXUS efekt yöneticisi: olay → saldırı/enerji akışı animasyonları. DOM ve WebGL bilmez (Node'da test edilir).
// Sahne yalnız `out` tamponlarını GPU'ya yükler. Tüm efektler sabit boyutlu havuzlardan gelir; her efektin süresi vardır,
// hiçbiri sahnede sonsuza kalmaz. Yoğun olay akışında öncelik + birleştirme + degrade uygulanır.

export const FX_TIERS = {
  high: { beams: 40, parts: 1500, rings: 80, sparks: 14, bonds: 14, seg: 9, shake: true, glitch: true },
  medium: { beams: 26, parts: 900, rings: 56, sparks: 9, bonds: 10, seg: 7, shake: true, glitch: true },
  low: { beams: 14, parts: 380, rings: 28, sparks: 5, bonds: 6, seg: 4, shake: false, glitch: false },
};
const CAP = { parts: 1500, segs: 760, rings: 80 };
// Halka tabanı için dünya çapı (büyük merkezlerde 100 ile sınırlı: dalga çekirdeğin dışına taşar ama ekranı kaplamaz).
const SIZE = { core: 100, provider: 100, project: 30, agent: 34, subagent: 28, model: 20, task: 10, file: 6, pr: 14 };
const BURST_RATE = 40, BUSY_RATE = 12, MAX_AGE = 6000;

// kind → görsel stil. dur ms; travel: ışının hedefe varış oranı; len: kuyruk uzunluğu (≥1: lazer, kaynağa bağlı kalır).
const STYLES = {
  read: { dur: 2500, travel: 0.30, len: 1, parts: 22, bead: 19, head: 58, wob: 3.2, w0: 6.5, w1: 10.5, prio: 1, impact: "tap" },
  write: { dur: 3600, travel: 0.20, len: 1, parts: 34, bead: 22, head: 76, wob: 1.2, w0: 12, w1: 17, prio: 3, impact: "slam", laser: true },
  model: { dur: 2300, travel: 0.30, len: 0.8, parts: 16, bead: 17, head: 44, wob: 4.4, w0: 4, w1: 7, prio: 2, impact: "glow" },
  "model-return": { dur: 900, travel: 0.6, len: 0.4, parts: 6, bead: 12, head: 22, wob: 2, w0: 0.5, w1: 2.2, prio: 1, impact: "glow-soft" },
  scan: { dur: 950, travel: 0.55, len: 0.5, parts: 8, bead: 13, head: 26, wob: 2.4, w0: 0.6, w1: 3.4, prio: 2, impact: "sweep" },
  "scan-fail": { dur: 800, travel: 0.32, len: 0.85, parts: 10, bead: 15, head: 40, wob: 3.5, w0: 1.6, w1: 5.2, prio: 3, impact: "hit" },
  handoff: { dur: 1100, travel: 0.6, len: 0.5, parts: 10, bead: 14, head: 30, wob: 2.6, w0: 0.8, w1: 3.4, prio: 2, impact: "soft" },
  jag: { dur: 400, travel: 0.4, len: 0.9, parts: 0, bead: 0, head: 12, wob: 10, w0: 1.2, w1: 2.6, prio: 3, impact: null },
  soft: { dur: 1000, travel: 0.6, len: 0.45, parts: 6, bead: 12, head: 22, wob: 1.5, w0: 0.5, w1: 2.4, prio: 0, impact: "soft" },
};
const KIND_STYLE = { read: "read", write: "write", model: "model", "model-return": "model-return", handoff: "handoff", "handoff-return": "handoff" };

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOut = (u) => 1 - (1 - u) * (1 - u) * (1 - u);
const easeIO = (u) => u * u * (3 - 2 * u);
const hash = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const COLORS = new Map();
function rgb(hex) {
  let c = COLORS.get(hex);
  if (c) return c;
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  const v = m ? parseInt(m[1], 16) : 0xffffff;
  c = [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
  COLORS.set(hex, c);
  return c;
}

export class FxManager {
  constructor({ tier = "high", onGlitch, reduce = false } = {}) {
    this.onGlitch = onGlitch; this.reduce = reduce;
    this.setTier(tier);
    this.beams = []; this.free = []; this.rings = []; this.sparks = []; this.bonds = new Map(); this.nodeFx = new Map(); this.hits = [];
    this.A = { x: 0, y: 0, z: 0 }; this.B = { x: 0, y: 0, z: 0 };
    this.stats = { mode: "normal", rate: 0, beams: 0, parts: 0, segs: 0, rings: 0, sparks: 0, bonds: 0, spawned: 0, merged: 0, dropped: 0, evicted: 0, late: 0 };
    const F = (n) => new Float32Array(n);
    const segs = CAP.segs;
    const index = new Uint16Array(segs * 6);
    for (let s = 0; s < segs; s++) { const v = s * 4; index.set([v, v + 1, v + 2, v + 1, v + 3, v + 2], s * 6); }
    this.out = {
      pts: { pos: F(CAP.parts * 3), col: F(CAP.parts * 3), size: F(CAP.parts), alpha: F(CAP.parts), fill: F(CAP.parts), min: F(CAP.parts), count: 0 },
      rings: { pos: F(CAP.rings * 3), col: F(CAP.rings * 3), size: F(CAP.rings), alpha: F(CAP.rings), fill: F(CAP.rings), min: F(CAP.rings), count: 0 },
      rib: { pos: F(segs * 12), other: F(segs * 12), side: F(segs * 4), end: F(segs * 4), w: F(segs * 4), col: F(segs * 12), index, segs: 0 },
    };
    this.pc = 0; this.sc = 0; this.rc = 0;
  }
  setTier(name) { this.tierName = FX_TIERS[name] ? name : "medium"; this.tier = FX_TIERS[this.tierName]; }

  // ------------------------------------------------------------ giriş
  prio(f) {
    if (f.late) return 0;
    if (f.type === "shock") return 3;
    if (f.type === "test") return f.ok ? 2 : 3;
    if (f.type === "spawn") return 2;
    if (f.type === "pulse") return (STYLES[KIND_STYLE[f.kind]] || STYLES.soft).prio + (f.kind === "complete" ? 2 : 0);
    return f.big ? 2 : 1;
  }
  _rate(t) {
    const h = this.hits; while (h.length && t - h[0] > 1000) h.shift();
    this.stats.rate = h.length;
    this.stats.mode = h.length > BURST_RATE ? "burst" : h.length > BUSY_RATE ? "busy" : "normal";
    return this.stats.mode;
  }
  // Döndürür: "beam" | "merged" | "ring" | "heat" | "dropped" | "impact" — testler ve istatistikler için.
  spawn(f, t) {
    this.hits.push(t); const mode = this._rate(t);
    this.stats.spawned++; if (f.late) this.stats.late++;
    const power = f.power ?? (f.late ? 0.3 : 1), prio = this.prio(f);
    const target = f.to || f.at;
    if (f.type === "ring" || f.type === "spark" || f.type === "spawn" || f.type === "shock") return this._impact(f, t, power, prio, mode);
    if (f.type === "test") return this._test(f, t, power, prio, mode);
    if (f.type !== "pulse" || !f.from || !f.to) return "dropped";
    // yoğunlukta degrade: düşük öncelik → halka/ısı → hiç
    if (mode === "burst" && prio < 2) { if (prio >= 1) { this._ring(target, f.color, t, { dur: 600, grow: 1.6, fill: 0.1, a: power * 0.7 }); return "ring"; } this.heat(target, 0.6 * power, 400, t); return "heat"; }
    if (mode === "busy" && prio < 1) { this._ring(target, f.color, t, { dur: 600, grow: 1.6, fill: 0.1, a: power * 0.7 }); return "ring"; }
    const style = KIND_STYLE[f.kind] || "soft";
    return this._beam(style, f.from, f.to, f.color, t, power, f.late, prio, mode, 0);
  }
  _beam(style, from, to, color, t, power, late, prio, mode, delay, end) {
    const key = style + "|" + from + "|" + (to || "");
    const win = mode === "normal" ? 120 : 420;
    for (const b of this.beams) if (b.key === key && t - b.t0 < win && !b.late === !late) { b.power = Math.min(1.6, b.power + 0.18); this.stats.merged++; return "merged"; }
    if (this.beams.length >= this.tier.beams) {
      let vi = -1;
      for (let i = 0; i < this.beams.length; i++) { const b = this.beams[i]; if (b.prio <= prio && (vi < 0 || b.prio < this.beams[vi].prio || (b.prio === this.beams[vi].prio && b.t0 < this.beams[vi].t0))) vi = i; }
      if (vi < 0) { this.stats.dropped++; return "dropped"; }
      this._release(vi); this.stats.evicted++;
    }
    const st = STYLES[style], b = this.free.pop() || {};
    const c = rgb(color);
    Object.assign(b, { key, style, st, from, to: to || null, r: c[0], g: c[1], b: c[2], power, late: !!late, prio, t0: t, start: t + delay, landed: false, seed: Math.random() * 100, busy: mode !== "normal", ex: end ? end.x : 0, ey: end ? end.y : 0, ez: end ? end.z : 0 });
    this.beams.push(b);
    if (st.laser && !late) this._ring(from, color, t, { dur: 300, grow: 0.9, fill: 1.2, a: Math.min(1, power), sz: 1.5 }); // lazer şarjı kaynakta
    if (st.laser && !late) b.start = t + 110;
    return "beam";
  }
  _release(i) { const b = this.beams[i]; this.beams[i] = this.beams[this.beams.length - 1]; this.beams.pop(); this.free.push(b); }
  _test(f, t, power, prio, mode) {
    const targets = (f.targets && f.targets.length ? f.targets : [f.to]).slice(0, mode === "normal" ? 5 : 2);
    const color = f.ok ? "#5dff9a" : "#ff4d5e";
    this._ring(f.from, color, t, { dur: 950, grow: 3.4, fill: 0.15, a: power, sz: 1.3 });
    if (!f.ok && !f.late) this._glitch(power, t);
    let out = "dropped";
    targets.forEach((to, i) => { const r = this._beam(f.ok ? "scan" : "scan-fail", f.from, to, color, t, power, f.late, prio, mode, i * 90); if (r === "beam" || out === "dropped") out = r; });
    return out;
  }
  _impact(f, t, power, prio, mode) {
    const at = f.at || f.to, c = f.color || "#f49fce";
    if (f.type === "shock") {
      this._ring(at, "#ff4d5e", t, { dur: 1200, grow: 3.4, fill: 0.3, a: power }); this._ring(at, "#ff7d8a", t, { dur: 900, grow: 2.2, fill: 0.2, a: power, delay: 140 });
      this.heat(at, 1.4 * power, 700, t);
      if (!f.late) {
        this.shake(at, 3.6, 560, t); this._glitch(power, t);
        if (mode !== "burst") for (let i = 0; i < 3; i++) { // kısa kırmızı çatlak/şimşek: karmaşa yok, ≤3 kısa kol
          const a = hash(t * 0.01 + i * 7) * 6.283, e = hash(t * 0.02 + i * 3) - 0.5, L = 46 + hash(i + t) * 26;
          this._beam("jag", at, null, "#ff5468", t, power, false, 3, mode, i * 40, { x: Math.cos(a) * L, y: e * L, z: Math.sin(a) * L });
        }
      }
      return "impact";
    }
    if (f.type === "spawn") {
      this._ring(at, c, t, { dur: 2200, grow: 3.8, fill: 0.6, a: power, sz: 1.4 }); this._ring(at, "#ffffff", t, { dur: 320, grow: 1.1, fill: 1.2, a: power * 0.8 });
      if (!f.late && mode !== "burst") this._sparks(at, c, t, 12 + this.tier.sparks, 70, 1100, power);
      this.heat(at, 1.2 * power, 800, t);
      return "impact";
    }
    if (mode === "burst" && prio < 2) { this.heat(at, 0.5, 300, t); return "heat"; }
    const big = !!f.big;
    this._ring(at, c, t, { dur: big ? 2200 : 1300, grow: big ? 3.8 : 2.4, fill: f.type === "spark" ? 1 : 0.25, a: power });
    this.heat(at, 0.9 * power, 500, t);
    return "ring";
  }

  // ------------------------------------------------------------ düğüm etkileri
  shake(key, amp, dur, t) { if (!this.tier.shake || this.reduce) return; const e = this._nf(key); if (amp >= e.amp * Math.max(0, 1 - (t - e.s) / (e.d || 1))) { e.amp = amp; e.s = t; e.d = dur; } }
  heat(key, v, dur, t) { const e = this._nf(key); if (v >= e.heat * Math.max(0, 1 - (t - e.hs) / (e.hd || 1))) { e.heat = v; e.hs = t; e.hd = dur; } }
  _nf(key) { let e = this.nodeFx.get(key); if (!e) { e = { amp: 0, s: 0, d: 1, heat: 0, hs: 0, hd: 1, h: hash(key.length * 13 + key.charCodeAt(key.length - 1)) * 6.28 }; this.nodeFx.set(key, e); } return e; }
  heatOf(key, t) { const e = this.nodeFx.get(key); if (!e || !e.heat) return 0; const u = (t - e.hs) / e.hd; return u >= 1 ? 0 : e.heat * (1 - u) * (1 - u); }
  offsetOf(key, t, out) {
    const e = this.nodeFx.get(key); if (!e || !e.amp) return false;
    const u = (t - e.s) / e.d; if (u >= 1 || u < 0) return false;
    const a = e.amp * (1 - u) * (1 - u), w = (t - e.s) * 0.11;
    out.x = a * Math.sin(w * 1.7 + e.h); out.y = a * Math.sin(w * 2.3 + e.h * 1.3) * 0.7; out.z = a * Math.sin(w * 1.1 + e.h * 0.7);
    return true;
  }
  _glitch(power, t) { if (this.tier.glitch && !this.reduce && (this.lastGlitch === undefined || t - this.lastGlitch > 700)) { this.lastGlitch = t; this.onGlitch?.(Math.min(1, power)); } }
  _ring(at, color, t, o) {
    if (this.rings.length >= this.tier.rings) this.rings.shift();
    const c = rgb(color);
    this.rings.push({ at, r: c[0], g: c[1], b: c[2], start: t + (o.delay || 0), dur: o.dur, grow: o.grow, fill: o.fill, a: o.a ?? 1, sz: o.sz || 1 });
  }
  _sparks(at, color, t, n, speed, dur, power, pos) {
    if (this.sparks.length > 24) this.sparks.shift();
    const c = rgb(color);
    this.sparks.push({ at, x: pos?.x, y: pos?.y, z: pos?.z, n, speed, dur, start: t, r: c[0], g: c[1], b: c[2], a: power, seed: Math.random() * 6.28 });
  }

  // ------------------------------------------------------------ alt ajan bağları (durumdan türetilir; yeniden bağlanınca da doğru)
  // list: [ebeveyn, çocuk, tür, ebeveyn rengi, çocuk rengi, enerji 0..1]. Renkler doğrulanmış modelden gelir (Opus mor → Sonnet turkuaz).
  syncBonds(list, t) {
    const want = new Set();
    for (const [p, c, kind = "handoff", ca, cb, e = 1] of list) {
      const k = p + ">" + c; want.add(k);
      let b = this.bonds.get(k);
      if (!b) { if (this.bonds.size >= this.tier.bonds) continue; b = { from: p, to: c, kind, born: t, off: 0, seed: Math.random() * 10 }; this.bonds.set(k, b); }
      b.off = 0; b.ca = ca; b.cb = cb; b.e = e;
    }
    for (const [k, b] of this.bonds) if (!want.has(k) && !b.off) b.off = t;
  }

  // ------------------------------------------------------------ çerçeve
  _pos(nodes, key, o) { const n = nodes.get(key); if (!n || n.x === undefined) return false; o.x = n.x; o.y = n.y; o.z = n.z; return true; }
  // min: ekranda en az bu kadar aygıt pikseli (uzak yakınlaştırmada da okunur olsun)
  _pt(x, y, z, c, size, alpha, min = 0) {
    if (this.pc >= this.tier.parts) return;
    const o = this.out.pts, i = this.pc++;
    o.pos[i * 3] = x; o.pos[i * 3 + 1] = y; o.pos[i * 3 + 2] = z; o.col[i * 3] = c[0]; o.col[i * 3 + 1] = c[1]; o.col[i * 3 + 2] = c[2]; o.size[i] = size; o.alpha[i] = alpha; o.min[i] = min;
  }
  _seg(ax, ay, az, bx, by, bz, wa, wb, ca, cb) {
    if (this.sc >= CAP.segs) return;
    const o = this.out.rib, s = this.sc++, v = s * 4;
    const put = (i, px, py, pz, qx, qy, qz, side, end, w, c) => {
      const j = v + i; o.pos[j * 3] = px; o.pos[j * 3 + 1] = py; o.pos[j * 3 + 2] = pz; o.other[j * 3] = qx; o.other[j * 3 + 1] = qy; o.other[j * 3 + 2] = qz;
      o.side[j] = side; o.end[j] = end; o.w[j] = w; o.col[j * 3] = c[0]; o.col[j * 3 + 1] = c[1]; o.col[j * 3 + 2] = c[2];
    };
    put(0, ax, ay, az, bx, by, bz, -1, 0, wa, ca); put(1, ax, ay, az, bx, by, bz, 1, 0, wa, ca);
    put(2, bx, by, bz, ax, ay, az, -1, 1, wb, cb); put(3, bx, by, bz, ax, ay, az, 1, 1, wb, cb);
  }
  _ringOut(x, y, z, r, g, b, size, alpha, fill, min = 0) {
    if (this.rc >= this.tier.rings) return;
    const o = this.out.rings, i = this.rc++;
    o.pos[i * 3] = x; o.pos[i * 3 + 1] = y; o.pos[i * 3 + 2] = z; o.col[i * 3] = r; o.col[i * 3 + 1] = g; o.col[i * 3 + 2] = b; o.size[i] = size; o.alpha[i] = alpha; o.fill[i] = fill; o.min[i] = min;
  }

  step(t, nodes) {
    this._rate(t);
    this.pc = 0; this.sc = 0; this.rc = 0;
    const A = this.A, B = this.B, tier = this.tier;
    // ---- ışınlar
    for (let bi = 0; bi < this.beams.length; bi++) {
      const b = this.beams[bi], st = b.st;
      const age = t - b.start, alive = age < st.dur && t - b.t0 < MAX_AGE;
      let ok = alive && this._pos(nodes, b.from, A) && (b.to ? this._pos(nodes, b.to, B) : true);
      if (!ok) { this._release(bi); bi--; continue; }
      if (!b.to) { B.x = A.x + b.ex; B.y = A.y + b.ey; B.z = A.z + b.ez; }
      if (age < 0) continue;
      const u = age / st.dur;
      const head = u < st.travel ? easeOut(u / st.travel) : 1;
      let tail, env;
      if (st.len >= 1) { tail = 0; env = u < 0.7 ? 1 : (1 - u) / 0.3; }
      else { tail = u < st.travel ? Math.max(0, head - st.len) : 1 - st.len + st.len * easeIO(clamp01((u - st.travel) / (1 - st.travel))); env = u < 0.88 ? 1 : (1 - u) / 0.12; }
      if (u >= st.travel && !b.landed) { b.landed = true; this._land(b, B, t); }
      const P = b.power, flick = st.laser ? 0.9 + 0.1 * Math.sin(t * 0.06 + b.seed) : 1;
      const dx = B.x - A.x, dy = B.y - A.y, dz = B.z - A.z;
      // yanal eksenler (dalgalanma)
      let px = -dz, py = 0, pz = dx, pl = Math.hypot(px, pz); if (pl < 1e-3) { px = 1; pz = 0; pl = 1; } px /= pl; pz /= pl;
      const qx = dy * pz - dz * py, qy = dz * px - dx * pz, qz = dx * py - dy * px, ql = Math.hypot(qx, qy, qz) || 1;
      const K = Math.max(2, Math.min(tier.seg, CAP.segs - this.sc));
      const lat = (k, s) => { const e = Math.sin((k / K) * Math.PI); const w = st.wob * e * (b.style === "jag" ? (hash(k * 3.1 + b.seed) - 0.5) * 2 : Math.sin(t * 0.012 + k * 1.9 + b.seed)); return w; };
      let prev = null;
      for (let k = 0; k <= K; k++) {
        const s = tail + (head - tail) * (k / K), w = lat(k), phi = k * 1.7 + b.seed;
        const x = A.x + dx * s + (px * Math.cos(phi) + (qx / ql) * Math.sin(phi)) * w, y = A.y + dy * s + ((qy / ql) * Math.sin(phi)) * w, z = A.z + dz * s + (pz * Math.cos(phi) + (qz / ql) * Math.sin(phi)) * w;
        const f = k / K, inten = env * P * flick * (st.laser ? 0.95 : 0.2 + 0.8 * Math.pow(f, 1.4)) * (b.late ? 0.8 : 1.15);
        const wd = (st.w0 + (st.w1 - st.w0) * f) * (0.6 + 0.4 * Math.min(1, P)) * (st.laser ? 1 + 0.12 * Math.sin(t * 0.05) : 1) * (b.busy ? 0.8 : 1);
        const col = [b.r * inten, b.g * inten, b.b * inten];
        if (prev) this._seg(prev.x, prev.y, prev.z, x, y, z, prev.w, wd, prev.c, col);
        prev = { x, y, z, w: wd, c: col };
      }
      // parçacık akışı
      const n = Math.round(st.parts * (b.busy ? 0.5 : 1) * (0.55 + 0.45 * Math.min(1, P)));
      const c = [b.r, b.g, b.b];
      for (let i = 0; i < n; i++) {
        const fr = (i + hash(i + b.seed) * 0.7) / Math.max(1, n);
        const s = st.laser || b.style === "read" ? head * (((fr + age / (st.dur * 0.35)) % 1)) : head - Math.pow(fr, 1.35) * (head - tail);
        if (s < 0) continue;
        const j = Math.sin(i * 2.1 + t * 0.02 + b.seed) * (st.laser ? 2.2 : 4), j2 = Math.cos(i * 1.3 + t * 0.017) * (st.laser ? 2.2 : 4);
        const al = env * P * (st.laser ? 0.85 : 0.9 - 0.6 * fr);
        this._pt(A.x + dx * s + px * j, A.y + dy * s + j2, A.z + dz * s + pz * j, c, st.bead * (0.75 + 0.5 * hash(i * 5 + b.seed)) * (0.6 + 0.4 * Math.min(1, P)), Math.max(0, al), 6 + (st.laser ? 3 : 0));
      }
      if (st.head && u < 0.92) this._pt(A.x + dx * head, A.y + dy * head, A.z + dz * head, [Math.min(1, b.r + 0.45), Math.min(1, b.g + 0.45), Math.min(1, b.b + 0.45)], st.head * (0.7 + 0.3 * Math.min(1, P)), env * Math.min(1, P), st.laser ? 26 : 17);
      if (st.laser && u < 0.7) this._pt(A.x, A.y, A.z, [Math.min(1, b.r + 0.3), Math.min(1, b.g + 0.3), Math.min(1, b.b + 0.3)], 54 * Math.min(1, P), 0.5 * env * Math.min(1, P), 34); // kaynak parıltısı
    }
    // ---- halkalar
    for (let i = 0; i < this.rings.length; i++) {
      const g = this.rings[i];
      if (t - g.start >= g.dur) { this.rings[i] = this.rings[this.rings.length - 1]; this.rings.pop(); i--; continue; }
      if (t < g.start) continue;
      let x, y, z, base = 12;
      if (g.at && typeof g.at === "object") { x = g.at.x; y = g.at.y; z = g.at.z; } else { const n = nodes.get(g.at); if (!n || n.x === undefined) { this.rings[i] = this.rings[this.rings.length - 1]; this.rings.pop(); i--; continue; } x = n.x; y = n.y; z = n.z; base = SIZE[n.kind] || 12; }
      const u = (t - g.start) / g.dur;
      this._ringOut(x, y, z, g.r, g.g, g.b, base * g.sz * (1.2 + u * g.grow * 1.6), Math.pow(1 - u, 1.6) * g.a, g.fill * (1 - u), (22 + 14 * g.grow * u) * Math.min(1.7, g.sz));
    }
    // ---- kıvılcımlar
    for (let i = 0; i < this.sparks.length; i++) {
      const s = this.sparks[i], u = (t - s.start) / s.dur;
      if (u >= 1) { this.sparks[i] = this.sparks[this.sparks.length - 1]; this.sparks.pop(); i--; continue; }
      let ox = s.x, oy = s.y, oz = s.z;
      if (ox === undefined) { const n = nodes.get(s.at); if (!n || n.x === undefined) { s.start = -1e9; continue; } ox = n.x; oy = n.y; oz = n.z; }
      const d = s.speed * easeOut(u), al = Math.pow(1 - u, 1.4) * s.a, c = [s.r, s.g, s.b], n = s.n;
      for (let k = 0; k < n; k++) {
        const y = 1 - (2 * (k + 0.5)) / n, r = Math.sqrt(Math.max(0, 1 - y * y)), phi = k * 2.39996 + s.seed, dd = d * (0.55 + 0.45 * hash(k + s.seed));
        this._pt(ox + Math.cos(phi) * r * dd, oy + y * dd, oz + Math.sin(phi) * r * dd, c, 9 * (1 - u * 0.5), al, 5);
      }
    }
    // ---- bağlar: görev sürdükçe kesintisiz, yönlü (ebeveyn → çocuk) enerji akışı; renk ebeveynden çocuğa geçer
    for (const [k, b] of this.bonds) {
      const dis = b.off ? clamp01((t - b.off) / 1300) : 0;
      if (dis >= 1 || !this._pos(nodes, b.from, A) || !this._pos(nodes, b.to, B)) { this.bonds.delete(k); continue; }
      const hand = b.kind !== "provider", e = Math.max(0.25, b.e ?? 1), reveal = easeOut(clamp01((t - b.born) / 700)) * (1 - dis);
      const ca = rgb(b.ca || (hand ? "#b990ff" : "#ffbf76")), cb = rgb(b.cb || (hand ? "#19e6d2" : "#ffbf76")), fade = 1 - dis;
      const dx = B.x - A.x, dy = B.y - A.y, dz = B.z - A.z, len = Math.hypot(dx, dy, dz) || 1;
      const mix = (u, k2 = 1) => [(ca[0] + (cb[0] - ca[0]) * u) * k2, (ca[1] + (cb[1] - ca[1]) * u) * k2, (ca[2] + (cb[2] - ca[2]) * u) * k2];
      // yan eksenler (sarmal şeritler için)
      let px = -dz, pz = dx, pl = Math.hypot(px, pz); if (pl < 1e-3) { px = 1; pz = 0; pl = 1; } px /= pl; pz /= pl;
      const qx = dy * pz, qy = dz * px - dx * pz, qz = -dy * px, ql = Math.hypot(qx, qy, qz) || 1;
      const wA = (hand ? 8.5 : 2.6) * (0.55 + 0.45 * e) * (1 + 0.1 * Math.sin(t * 0.006 + b.seed)), inten = (hand ? 0.78 : 0.4) * (0.5 + 0.5 * e) * fade;
      const KS = Math.min(tier.seg + 3, 12);
      // çekirdek hat (gradient)
      this._seg(A.x, A.y, A.z, A.x + dx * reveal, A.y + dy * reveal, A.z + dz * reveal, wA, wA, mix(0, inten), mix(reveal, inten));
      if (hand) for (let strand = 0; strand < 2; strand++) { // iki sarmal şerit: akışı canlı gösterir
        let prev = null;
        for (let q = 0; q <= KS; q++) {
          const u = (q / KS) * reveal, ph = u * len * 0.045 - t * 0.0042 * (strand ? -1 : 1) + b.seed + strand * 3.1416, amp = 11 * Math.sin((q / KS) * Math.PI) * (0.5 + 0.5 * e);
          const x = A.x + dx * u + (px * Math.cos(ph)) * amp, y = A.y + dy * u + (qy / ql) * Math.sin(ph) * amp, z = A.z + dz * u + (pz * Math.cos(ph) + (qz / ql) * Math.sin(ph)) * amp;
          const col = mix(q / KS, 0.7 * inten);
          if (prev) this._seg(prev.x, prev.y, prev.z, x, y, z, 2.4, 2.4, prev.c, col);
          prev = { x, y, z, c: col };
        }
      }
      // akan parçacıklar: ebeveyn → çocuk, hız enerjiyle artar
      const n = Math.round((tier.parts > 600 ? (hand ? 22 : 10) : hand ? 13 : 7) * (1 - dis * 0.5)), speed = (hand ? 0.0011 : 0.0006) * (0.6 + 0.8 * e);
      for (let i = 0; i < n; i++) {
        const u = (((i / n) + t * speed + b.seed) % 1) * reveal, c = mix(u), jw = (hand ? 4 : 3) * (hash(i + b.seed) - 0.5), w = t * 0.004 + i * 2.4;
        this._pt(A.x + dx * u + px * jw + Math.cos(w) * 2.5, A.y + dy * u + Math.sin(w) * 2.5, A.z + dz * u + pz * jw, c, (hand ? 22 : 15) + (i % 3) * 4, Math.max(0, (0.9 * fade) * (0.55 + 0.45 * Math.sin(w + t * 0.002)) * (0.5 + 0.5 * e)), hand ? 11 : 8);
      }
      if (hand) { // görev paketleri: akış yönünü gösteren büyük parlak yükler
        for (let i = 0; i < 3; i++) {
          const u = (((i / 3) + t * 0.00042 * (0.6 + 0.8 * e) + b.seed * 0.37) % 1) * reveal, c = mix(u, 1);
          this._pt(A.x + dx * u, A.y + dy * u, A.z + dz * u, [Math.min(1, c[0] + 0.4), Math.min(1, c[1] + 0.4), Math.min(1, c[2] + 0.4)], 52, 0.9 * fade, 22);
        }
        this._pt(A.x, A.y, A.z, ca, 76, 0.4 * fade * e, 30); this._pt(B.x, B.y, B.z, cb, 84, (0.25 + 0.4 * (0.5 + 0.5 * Math.sin(t * 0.008 + b.seed))) * fade * e, 32); // iki uçta çekirdek parıltısı
      }
    }
    // ---- düğüm etkilerinin temizliği
    for (const [k, e] of this.nodeFx) if (t - e.s > e.d && t - e.hs > e.hd) this.nodeFx.delete(k);
    this.out.pts.count = this.pc; this.out.rib.segs = this.sc; this.out.rings.count = this.rc;
    const S = this.stats; S.beams = this.beams.length; S.parts = this.pc; S.segs = this.sc; S.rings = this.rings.length; S.sparks = this.sparks.length; S.bonds = this.bonds.size;
  }

  // ışın hedefe vardığında çarpma
  _land(b, B, t) {
    const st = b.st, P = b.power, c = "#" + [b.r, b.g, b.b].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join(""), to = b.to, S = this.tier.sparks, late = b.late;
    if (!to || !st.impact) return;
    const pos = { x: B.x, y: B.y, z: B.z };
    switch (st.impact) {
      case "tap": // mavi saldırı çarpması: parlak flaş + genişleyen şok dalgası
        this._ring(to, "#ffffff", t, { dur: 380, grow: 1.4, fill: 1.1, a: Math.min(1, P), sz: 1.3 });
        if (!b.busy) { this._ring(to, c, t, { dur: 1500, grow: 4.4, fill: 0.2, a: P, sz: 1.2 }); this._ring(to, c, t, { dur: 1000, grow: 2.6, fill: 0.35, a: P, delay: 120 }); }
        if (!late && !b.busy) this._sparks(to, c, t, 14, 60, 800, P, pos); this.heat(to, 1.4 * P, 1000, t); break;
      case "slam":
        this._ring(to, c, t, { dur: 2000, grow: 6.4, fill: 0.25, a: P, sz: 1.8 }); this._ring(to, c, t, { dur: 1400, grow: 4, fill: 0.15, a: P, delay: 140, sz: 1.5 }); this._ring(to, "#ffe9a0", t, { dur: 900, grow: 2.2, fill: 0.4, a: P, delay: 260, sz: 1.3 });
        this._ring(to, "#fff7d6", t, { dur: 360, grow: 1.2, fill: 1.6, a: Math.min(1, P), sz: 2.1 });
        if (!late) { this._sparks(to, c, t, S + (b.busy ? 2 : 12), 125, 900, P, pos); this.shake(to, 4.2, 520, t); }
        this.heat(to, 1.6 * P, 950, t); break;
      case "glow": this._ring(to, c, t, { dur: 1300, grow: 3, fill: 0.4, a: P }); this.heat(to, 1.5 * P, 1000, t); break;
      case "glow-soft": this._ring(to, c, t, { dur: 800, grow: 1.8, fill: 0.2, a: P }); this.heat(to, 0.9 * P, 600, t); break;
      case "sweep": this._ring(to, c, t, { dur: 950, grow: 2.4, fill: 0.25, a: P }); this.heat(to, 1 * P, 600, t); break;
      case "hit":
        this._ring(to, c, t, { dur: 1300, grow: 3.8, fill: 0.35, a: P, sz: 1.4 }); this._ring(to, "#ff9aa6", t, { dur: 320, grow: 1.1, fill: 1.3, a: Math.min(1, P) });
        if (!late) { this._sparks(to, c, t, S + (b.busy ? 3 : 10), 115, 900, P, pos); this.shake(to, 4.2, 540, t); }
        this.heat(to, 1.6 * P, 900, t); break;
      default: this._ring(to, c, t, { dur: 900, grow: 1.9, fill: 0.2, a: P }); this.heat(to, 0.7 * P, 400, t);
    }
  }
  dispose() { this.beams.length = this.rings.length = this.sparks.length = 0; this.bonds.clear(); this.nodeFx.clear(); }
}
