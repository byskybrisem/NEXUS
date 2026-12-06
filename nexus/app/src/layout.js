import { forceSimulation, forceLink, forceManyBody } from "d3-force-3d";
import { projectHue } from "./store.js";

// NEXUS 4.5 komuta merkezi yerleşimi.
// Üç bağımsız büyük merkez (AI-BRAIN, Claude Code, Codex) ve etraflarında ayrı yörüngeler:
//   ajan halkası (R1)  →  alt ajan yörüngesi (R2)  ·  model yayı arka tarafta  ·  proje galaksileri AI-BRAIN çevresinde ayrı halka.
// Konumlar belirlenimcidir (aynı veri → aynı yer) ve yarıçaplar birbirini dışlar: ajanlar/modeller/projeler üst üste binmez.
// Yalnız dosya düğümleri kuvvet simülasyonuyla kendi proje galaksisinin içinde dolaşır (elipsoit sınırı).
export const L = {
  coreR: 100,     // AI-BRAIN / Claude Code / Codex çekirdek yarıçapı (köşegen 190 ≈ normal ajan düğümünün 5+ katı)
  subCoreR: 58,   // ek sağlayıcılar (ör. ChatGPT)
  R1: 195,        // ajan halkası
  R2: 300,        // alt ajan yörüngesi
  modelR: 255,    // model yayı (merkezin arkası)
  projR: 112,     // proje galaksisi yarıçapı (dosya diski)
  projGap: 30,
};

// Proje adından kararlı sıra: yeni proje eklendiğinde mevcutlar yer değiştirmesin diye ada göre sıralanır.
const byLabel = (a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0);
const LINK = { ref: [42, 0.12], link: [58, 0.2], contain: [90, 0.06], uses: [200, 0.0], structure: [105, 0.0] };
const DEG = Math.PI / 180;

export class Layout {
  constructor(store) {
    this.store = store;
    this.portrait = true;
    this.sim = forceSimulation([], 3).alphaDecay(0.014).velocityDecay(0.5).stop();
    this.sim.force("charge", forceManyBody().strength((n) => (n.kind === "file" ? -26 : 0)).distanceMax(150));
    this.sim.force("link", forceLink([]).id((n) => n.key).distance((l) => (LINK[l.kind] || LINK.link)[0]).strength((l) => (LINK[l.kind] || LINK.link)[1]));
    this.sim.force("home", this.homeForce.bind(this));
    this.version = -1; this.warm = 0; this.targets = new Map(); this.nodes = []; this.simNodes = [];
  }
  setPortrait(p) { if (p !== this.portrait) { this.portrait = p; this.version = -1; } }

  // ------------------------------------------------------------ hedef konumlar
  providerPos(src, n, idx, count) {
    const { portrait } = this, ring = this.ringR, dist = ring + L.projR + L.projGap + L.R2 + 40;
    if (src === "claude") return portrait ? [0, dist, -40] : [-dist * 0.98, 30, -40];
    if (src === "codex") return portrait ? [0, -dist, -40] : [dist * 0.98, 30, -40];
    // ek sağlayıcılar (ChatGPT vb.): üçüncü eksen
    const k = idx + 1;
    return portrait ? [0, -dist - 520 * k, 0] : [0, -(ring + L.projR + 520) * k, 60];
  }
  computeTargets() {
    const s = this.store, T = new Map(), vis = (n) => s.isVisible(n.key);
    const all = [...s.nodes.values()].filter(vis);
    const projects = all.filter((n) => n.kind === "project").sort(byLabel);
    const np = Math.max(1, projects.length);
    this.ringR = Math.max(L.coreR + L.projR + 70, (L.projR * 2 + L.projGap) / (2 * Math.sin(Math.PI / Math.max(3, np))));
    T.set("core", [0, 0, 0]);
    projects.forEach((p, i) => {
      const a = (-90 + (360 / np) * i + (np === 1 ? 90 : 0)) * DEG + Math.PI / np; // yarım adım kaydırma: eksenler (etiket/merkez) boş kalır
      T.set(p.key, [Math.cos(a) * this.ringR, Math.sin(a) * this.ringR, Math.sin(i * 2.4) * 55]);
    });
    const providers = all.filter((n) => n.kind === "provider").sort(byLabel);
    let extra = 0;
    for (const p of providers) T.set(p.key, this.providerPos(p.src, p, p.src === "claude" || p.src === "codex" ? 0 : extra++, providers.length));
    const prov = (key) => T.get(key) || [0, 0, 0];
    // ajanlar: merkez → AI-BRAIN yönüne bakan yayda; sıra kararlı (başlangıç zamanı, sonra anahtar)
    const agents = all.filter((n) => n.kind === "agent");
    const group = new Map();
    for (const a of agents) { if (!group.has(a.provider)) group.set(a.provider, []); group.get(a.provider).push(a); }
    for (const [pkey, list] of group) {
      list.sort((a, b) => (a.started || a.born) - (b.started || b.born) || (a.key < b.key ? -1 : 1));
      const [px, py, pz] = prov(pkey), base = Math.atan2(-py, -px), step = Math.min(50, 300 / Math.max(1, list.length)) * DEG;
      list.forEach((a, i) => {
        const th = base + (i - (list.length - 1) / 2) * step;
        a.ang = th; a.fan = step;
        T.set(a.key, [px + Math.cos(th) * L.R1, py + Math.sin(th) * L.R1, pz + (i % 2 ? 36 : -20)]);
      });
    }
    // alt ajanlar: ebeveynin açısında, dış yörüngede; satır başına sığan kadar, taşan ikinci satıra
    const kids = new Map(); let kidsIdx = 0;
    for (const c of all.filter((n) => n.kind === "subagent")) { if (!kids.has(c.parent)) kids.set(c.parent, []); kids.get(c.parent).push(c); }
    for (const [parent, list] of kids) {
      const pa = s.nodes.get(parent); if (!pa || !T.has(parent)) continue;
      list.sort((a, b) => (a.started || a.born) - (b.started || b.born) || (a.key < b.key ? -1 : 1));
      const [px, py, pz] = prov(pa.provider);
      // çocuklar ebeveynin iki yanına dağılır (etiketler çakışmasın): j çift → bir yan, tek → öbür yan; taşan ikinci sıraya
      const side = (kidsIdx++ % 2) ? -1 : 1;
      list.forEach((c, j) => {
        const row = Math.floor(j / 2), sgn = (j % 2 ? -1 : 1) * side, th = (pa.ang ?? 0) + sgn * 38 * DEG, r = L.R2 + row * 96;
        T.set(c.key, [px + Math.cos(th) * r, py + Math.sin(th) * r, pz + 10 + (j % 2 ? 24 : 0)]);
      });
    }
    // görevler: ebeveyn ajanın yanında (teğet yönde)
    for (const t of all.filter((n) => n.kind === "task")) {
      const pa = s.nodes.get(t.parent); if (!pa || !T.has(pa.key)) continue;
      const [x, y, z] = T.get(pa.key), [px, py] = prov(pa.provider), th = Math.atan2(y - py, x - px);
      T.set(t.key, [x + Math.cos(th + Math.PI / 2) * 96 + Math.cos(th) * 16, y + Math.sin(th + Math.PI / 2) * 96 + Math.sin(th) * 16, z]);
    }
    // modeller: merkezin arka yayında, aynı sağlayıcıya ait
    const models = new Map();
    for (const m of all.filter((n) => n.kind === "model")) { const k = "provider/" + (m.src === "claude-code" ? "claude" : m.src); if (!models.has(k)) models.set(k, []); models.get(k).push(m); }
    for (const [pkey, list] of models) {
      list.sort(byLabel);
      const [px, py, pz] = prov(pkey), outward = px === 0 && py === 0 ? Math.PI / 2 : Math.atan2(py, px);
      list.forEach((m, i) => { // portre: çekirdeğin iki yanı (üst/alt etiket ve ajan yayı boş kalır); yatay: dış taraf
        const row = Math.floor(i / 2), sgn = i % 2 ? -1 : 1;
        if (this.portrait) T.set(m.key, [px + sgn * L.modelR, py + row * 48 * (py < 0 ? -1 : 1), pz - 30]);
        else { const th = outward + sgn * (28 + row * 26) * DEG; T.set(m.key, [px + Math.cos(th) * L.modelR, py + Math.sin(th) * L.modelR, pz - 30]); }
      });
    }
    // PR'lar: proje galaksisinin dışına doğru
    const prs = new Map();
    for (const pr of all.filter((n) => n.kind === "pr")) { if (!prs.has(pr.project)) prs.set(pr.project, []); prs.get(pr.project).push(pr); }
    for (const [name, list] of prs) {
      const p = s.nodes.get("project/" + name), pt = p && T.get(p.key); if (!pt) continue;
      const out = Math.atan2(pt[1], pt[0]);
      list.sort((a, b) => a.number - b.number).forEach((pr, i) => { const th = out + (i - (list.length - 1) / 2) * 0.5; T.set(pr.key, [pt[0] + Math.cos(th) * (L.projR + 38), pt[1] + Math.sin(th) * (L.projR + 38), pt[2]]); });
    }
    return T;
  }

  // ------------------------------------------------------------ dosya galaksileri
  homeForce(alpha) {
    for (const n of this.simNodes) {
      if (n.kind !== "file") continue;
      const p = this.store.nodes.get("project/" + n.project); if (!p || p.x === undefined) continue;
      const k = 0.06 * alpha;
      n.vx += (p.x - n.x) * k; n.vy += (p.y - n.y) * k; n.vz += (p.z - n.z) * k * 1.8;
    }
  }
  clampFiles() {
    for (const n of this.simNodes) {
      if (n.kind !== "file") continue;
      const p = this.store.nodes.get("project/" + n.project); if (!p || p.x === undefined) continue;
      const dx = n.x - p.x, dy = n.y - p.y, dz = (n.z - p.z) * 2.2, d = Math.hypot(dx, dy, dz), lim = L.projR - 6;
      if (d > lim) { const f = lim / d; n.x = p.x + dx * f; n.y = p.y + dy * f; n.z = p.z + (dz * f) / 2.2; n.vx *= 0.5; n.vy *= 0.5; n.vz *= 0.5; }
    }
  }
  sync() {
    const s = this.store;
    this.nodes = [...s.nodes.values()].filter((n) => s.isVisible(n.key));
    this.targets = this.computeTargets();
    let added = 0;
    for (const n of this.nodes) {
      if (n.x !== undefined) continue;
      added++;
      const t = this.targets.get(n.key);
      if (n.kind === "core" || n.kind === "provider" || n.kind === "project") { if (t) [n.x, n.y, n.z] = t; else { n.x = n.y = n.z = 0; } }
      else if (n.kind === "file") { // yeni dosya: galaksisinin içinde doğar
        const p = s.nodes.get("project/" + n.project), b = p && p.x !== undefined ? p : { x: 0, y: 0, z: 0 };
        n.x = b.x + (Math.random() - 0.5) * 60; n.y = b.y + (Math.random() - 0.5) * 60; n.z = b.z + (Math.random() - 0.5) * 20;
      } else { // ajan/alt ajan/görev/model: ebeveyninden doğar ve yörüngesine açılır
        const parent = n.parent ? s.nodes.get(n.parent) : n.provider ? s.nodes.get(n.provider) : null;
        const b = parent && parent.x !== undefined ? parent : t ? { x: t[0], y: t[1], z: t[2] } : { x: 0, y: 0, z: 0 };
        n.x = b.x + (Math.random() - 0.5) * 6; n.y = b.y + (Math.random() - 0.5) * 6; n.z = b.z;
      }
      n.vx = n.vy = n.vz = 0;
    }
    this.simNodes = this.nodes.filter((n) => n.kind === "file" || n.kind === "project");
    this.sim.force("link").links([]);
    this.sim.nodes(this.simNodes);
    const inSim = new Set(this.simNodes.map((n) => n.key));
    this.sim.force("link").links([...s.edges.values()].filter((e) => inSim.has(e.a) && inSim.has(e.b) && (e.kind === "ref" || e.kind === "contain" || e.kind === "link")).map((e) => ({ source: e.a, target: e.b, kind: e.kind })));
    this.sim.alpha(Math.max(this.sim.alpha(), added > 40 ? 1 : 0.45));
    if (added > 40) this.warm = 160;
    this.version = s.version;
  }
  // Çerçeve başına çağrılır: sabit düğümler hedefe yumuşakça kayar, dosyalar simüle edilir.
  step() {
    if (this.version !== this.store.version) this.sync();
    const k = 0.1;
    for (const n of this.nodes) {
      if (n.kind === "file") continue;
      const t = this.targets.get(n.key); if (!t) continue;
      if (n.kind === "core" || n.kind === "provider" || n.kind === "project") { // büyük yapılar: daha ağır, sakin kayma
        n.x += (t[0] - n.x) * 0.06; n.y += (t[1] - n.y) * 0.06; n.z += (t[2] - n.z) * 0.06;
      } else { n.x += (t[0] - n.x) * k; n.y += (t[1] - n.y) * k; n.z += (t[2] - n.z) * k; }
      if (n.kind === "project") { n.fx = n.x; n.fy = n.y; n.fz = n.z; }
    }
    if (this.warm > 0) { const c = Math.min(40, this.warm); for (let i = 0; i < c; i++) { this.sim.tick(); this.clampFiles(); } this.warm -= c; return; }
    if (this.sim.alpha() > 0.02) { this.sim.tick(); this.sim.tick(); this.clampFiles(); }
  }
}
export { projectHue };
