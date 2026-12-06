// NEXUS grafik modeli: yalnızca gelen gerçek olaylardan düğüm/kenar/efekt üretir. DOM ve WebGL bilmez (Node'da test edilir).
export const KINDS = {
  core: { label: "AI-BRAIN", color: "#ffe0a8" },
  provider: { label: "Ajan merkezi", color: "#ffb86b" },
  project: { label: "Proje", color: "#7fb0ff" },
  agent: { label: "Ajan", color: "#ffb86b" },
  subagent: { label: "Alt ajan", color: "#f49fce" },
  model: { label: "Model", color: "#b899ff" },
  task: { label: "Görev", color: "#95e3ab" },
  file: { label: "Dosya", color: "#a9b9d5" },
  pr: { label: "PR", color: "#8bd0ff" },
};
export const PROVIDERS = { codex: "Codex", claude: "Claude Code", "claude-code": "Claude Code", chatgpt: "ChatGPT" };
export const SRC_COLOR = { codex: "#8dff8a", claude: "#ffb86b", "claude-code": "#ffb86b", chatgpt: "#a4d4a2" };
// Eylem renkleri: okuma = mavi saldırı, yazma = altın lazer (turkuaz yalnız Sonnet'e aittir).
export const OP_COLOR = { read: "#3d8bff", write: "#ffc21a" };
// Rol/model kimliği: yalnız DOĞRULANMIŞ model kimliğinden türetilir. Model bilinmiyorsa uydurulmaz ("doğrulanmadı").
export const FAMILY = {
  opus: { name: "Opus", role: "Yönetici", color: "#a566ff" },
  sonnet: { name: "Sonnet", role: "Çalışan", color: "#19e6d2" },
  haiku: { name: "Haiku", role: "Hafif çalışan", color: "#ff8fd0" },
  gpt: { name: "Codex", role: "Çalışan", color: "#8dff8a" },
};
export const UNVERIFIED_COLOR = "#8fa3c7";
export function modelFamily(model) {
  const m = String(model || "").toLowerCase();
  if (m.includes("opus")) return "opus"; if (m.includes("sonnet")) return "sonnet"; if (m.includes("haiku")) return "haiku";
  if (/^(gpt|o[134]|codex)/.test(m)) return "gpt";
  return null;
}
export const ACTIVE_WINDOW_MS = 120000;
const FILE_LIMIT = 160, TASK_KEEP_MS = 45000, EVENT_LIMIT = 800, FEED_LIMIT = 40, RECENT_LIMIT = 30;
// Canlı gelen ama olay zamanı bu kadar eskiyse (yeniden bağlanma/kuyruk sonrası) "gecikmiş" sayılır: soluk, şoksuz animasyon.
export const LATE_MS = 10000;
const USAGE_COUNTS = ["input", "output", "cached", "cache_write", "reasoning"];
const CHILD_MODEL_EVENTS = new Set(["usage", "model_start", "model_end"]);
export const ERRCLASS = { tool_failed: "Araç hatası", test_failed: "Test hatası", nonzero_exit: "Sıfırdan farklı çıkış", interrupted: "Kesildi" };
export const testCounts = (e) => ("passed" in e && "failed" in e ? `${e.passed} geçti / ${e.failed} kaldı` : "passed" in e ? `${e.passed} geçti` : "failed" in e ? `${e.failed} kaldı` : "sayı ölçülemiyor");
const ACTIONS = {
  read: "Dosya okuma", write: "Dosya yazma", session_start: "Oturum başladı", session_end: "Oturum sona erdi",
  turn_start: "Görev başladı", turn_end: "Görev sona erdi", agent_start: "Alt ajan başladı", agent_end: "Alt ajan sona erdi",
  model_start: "Model isteği", model_end: "Model yanıtı", tool_start: "Araç başladı", tool_end: "Araç tamamlandı",
  plan: "Plan güncellendi", usage: "Token ölçümü", test: "Test", error: "Hata",
  pr_opened: "PR açıldı", pr_closed: "PR kapandı", pr_merged: "PR birleşti", pr_updated: "PR güncellendi", check: "CI kontrolü", workflow: "CI iş akışı", push: "Push",
};
// NEXUS LINK: ajanlar arası posta kutusu olayı → etiket ve darbe rengi (gövde hiç gelmez, yalnız meta).
export const LINK_COLOR = { link_ask: "#7cc4ff", link_task: "#ffb86b", link_review: "#c39bff", link_reply: "#8ef0b4", link_notify: "#9aa4b2", link_cancel: "#ff6b6b", link_expire: "#ff6b6b", link_done: "#ffe082", link_claim: "#b8c4d6" };
const LINK_WORD = { link_ask: "soru", link_task: "görev", link_review: "inceleme", link_reply: "yanıt", link_notify: "bilgi", link_cancel: "iptal", link_done: "tamamlandı", link_claim: "alındı", link_expire: "süresi doldu" };
export const linkLabel = (e) => `${PROVIDERS[e.src] || e.src} → ${PROVIDERS[e.to] || e.to} · ${LINK_WORD[e.event] || e.event}`;
export const actionLabel = (e) => ACTIONS[e.op || e.event] || e.event || e.op;

export function projectHue(name) {
  let h = 2166136261;
  for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 360);
}
export const projectColor = (name) => `hsl(${projectHue(name)} 75% 66%)`;

export function createStore() {
  const s = {
    nodes: new Map(), edges: new Map(), events: [], feed: [], rollup: { byModel: [], bySession: [], excluded: 0 },
    sessions: [], projects: [], skew: 0, version: 0, lastEventAt: 0, ci: new Map(), seen: new Set(),
    graphs: new Map(), aliases: new Map(), graphEdges: new Set(), hiddenNodes: new Set(),
  };
  const now = () => Date.now() + s.skew;
  s.now = now;

  function node(key, kind, label, extra = {}) {
    let n = s.nodes.get(key);
    if (!n) {
      n = { key, kind, label, born: now(), lastAt: 0, heat: 0, x: undefined, y: undefined, z: undefined, ...extra };
      s.nodes.set(key, n);
      s.version++;
      n.isNew = true;
    }
    return n;
  }
  function edge(a, b, kind = "link") {
    if (!a || !b || a === b) return;
    const key = a < b ? a + "|" + b : b + "|" + a;
    let e = s.edges.get(key);
    if (!e) { e = { key, a, b, kind, heat: 0, color: null }; s.edges.set(key, e); s.version++; }
    return e;
  }
  const heatEdge = (a, b, color) => { const e = edge(a, b); if (e) { e.heat = 1; e.color = color; } };

  const core = node("core", "core", "AI-BRAIN");
  core.persistent = true;

  const providerKey = src => "provider/" + (src === "claude-code" ? "claude" : src);
  function ensureProvider(src) {
    const p = node(providerKey(src), "provider", PROVIDERS[src] || src, {src: src === "claude-code" ? "claude" : src});
    p.persistent = true; // yapısal merkez: anlık görüntüde silinmez; çalışma durumu yalnız olaylardan gelir
    edge("core", p.key, "spine");
    return p;
  }
  ensureProvider("claude"); ensureProvider("codex"); // iki büyük ajan merkezi her zaman vardır (boşta = sönük); aktiflik yalnız gerçek olaylardan türetilir
  function ensureProject(name) {
    const p = node("project/" + name, "project", name, { files: new Set(), activeSessions: 0, pushes: 0 });
    edge("core", p.key, "spine");
    return p;
  }

  function ingestOne(e, live, effects) {
    if (s.seen.has(e.id)) return;
    s.seen.add(e.id);
    e = canon(e);
    if (s.seen.size > 4000) s.seen = new Set([...s.seen].slice(-2000));
    s.events.push(e);
    const t = Date.parse(e.at) || now();
    const late = !!live && now() - t > LATE_MS, power = late ? 0.3 : 1;
    const fx = (o) => effects.push({ ...o, id: e.id, power, late });
    s.lastEventAt = Math.max(s.lastEventAt, t);
    if (e.kind === "link") return link(e, live, fx);
    const project = ensureProject(e.project);
    project.lastAt = Math.max(project.lastAt, t);
    if (live && e.project === "AI-BRAIN") core.heat = 1; // AI-BRAIN belleğine dokunan gerçek olay çekirdeği besler

    if (e.kind === "github") return github(e, project, live, fx);

    const scope = e.session ? [e.project, e.src, e.session].join("/") : null;
    let agent = null;
    if (scope) {
      const provider = ensureProvider(e.src);
      agent = node("agent/" + scope, "agent", PROVIDERS[e.src] || e.src, {
        src: e.src, project: e.project, session: e.session, started: null, ended: null, status: null,
        files: { read: new Map(), write: new Map() }, tools: 0, lastTool: null, plan: null, tests: { runs: 0, failed: 0, passed: null, failedCount: null, lastExit: null }, errors: 0, models: new Set(), turns: 0,
      });
      agent.provider = provider.key;
      edge(provider.key, agent.key, "structure");
      edge(project.key, agent.key, "uses");
      if (e.event === "turn_start" || e.event === "agent_start" || e.event === "tool_start" || e.path) agent.turnOpen = true;
      if (e.event === "turn_end" || e.event === "session_end") agent.turnOpen = false;
      agent.lastAt = Math.max(agent.lastAt, t);
    }
    let actor = agent;
    if (agent && e.agent) {
      actor = node("sub/" + scope + "/" + e.agent, "subagent", e.agentName || "Alt ajan " + e.agent.slice(0, 6), {
        src: e.src, project: e.project, session: e.session, agent: e.agent, started: null, ended: null, parent: agent.key,
        files: { read: new Map(), write: new Map() }, tools: 0, lastTool: null, plan: null, tests: { runs: 0, failed: 0, passed: null, failedCount: null, lastExit: null }, errors: 0, models: new Set(),
      });
      edge(agent.key, actor.key, "structure");
      actor.lastAt = Math.max(actor.lastAt, t);
      if (e.event === "agent_start" || !actor.started) actor.started ??= t;
      // İlk olayı türsüz geldiyse (ör. geri doldurulan usage) sonradan gelen gerçek alt ajan türü etiketi düzeltir.
      if (e.agentName && /^Alt ajan /.test(actor.label)) actor.label = e.agentName;
    }
    // Alt ajanın modeli yalnız kendi ölçümünden/isteğinden gelir (usage, model_start/end). Üst ajanın modeli ya da oturum
    // olayındaki model alt ajana atanmaz; doğrulanmamış alt ajan "model doğrulanmadı" kalır.
    if (actor && e.model && (actor.kind !== "subagent" || CHILD_MODEL_EVENTS.has(e.event))) {
      // Kimlik en son doğrulanan modeldir (Set ekleme sırası: yeniden ekleyerek sona taşı; geç/eski olay ezmez).
      if (t >= (actor.modelAt || 0)) { actor.models.delete(e.model); actor.models.add(e.model); actor.modelAt = t; }
      else if (!actor.models.has(e.model)) actor.models = new Set([e.model, ...actor.models]);
      actor.modelSrc = e.usage_src ? "usage:" + e.usage_src : actor.kind === "subagent" ? e.event : "session";
      const model = node("model/" + e.model, "model", e.model, { src: e.src, requests: 0 });
      edge(actor.key, model.key, "uses");
      model.lastAt = Math.max(model.lastAt, t);
      if (e.event === "model_start" && live) { model.requests++; fx({ type: "pulse", from: actor.key, to: model.key, color: "#b899ff", kind: "model" }); }
      if (e.event === "model_end" && live) fx({ type: "pulse", from: model.key, to: actor.key, color: "#caa8ff", kind: "model-return" });
    }
    // İstenen (meta.json) ve gerçek (kendi transcript'i) model/efor ayrı tutulur; biri diğerini doldurmaz.
    if (actor && actor.kind === "subagent") {
      if (e.requestedModel) actor.reqModel = e.requestedModel;
      if (e.requestedEffort) actor.reqEffort = e.requestedEffort;
    }
    if (actor && e.effort && (actor.kind !== "subagent" || CHILD_MODEL_EVENTS.has(e.event))) actor.effort = e.effort;
    if (actor?.kind === "subagent" && e.event === "usage" && !s.rollup.byAgent) {
      // Aynı istek yinelenirse alan başına en büyük değer korunur (toplanmaz); token toplamı gerçek ölçümden gelir.
      const m = (actor.usageBy ||= new Map()), k = e.usage_key || e.id, cur = m.get(k) || {};
      for (const f of USAGE_COUNTS) if (Number.isSafeInteger(e[f])) cur[f] = Math.max(cur[f] || 0, e[f]);
      m.set(k, cur);
    }
    if (actor && e.tool) { actor.tools++; actor.lastTool = e.tool; }
    if (actor) {
      // Eski/gecikmiş olay, daha yeni "şu an" bilgisini ezmez; zaman çizelgesi zaman sırasında kalır.
      const text = shortText(e), item = { at: t, text, kind: e.op || e.event, late }, rec = (actor.recent ||= []);
      if (!actor.now || t >= actor.now.at) actor.now = item;
      rec.push(item);
      if (rec.length > 1 && rec[rec.length - 2].at > t) rec.sort((a, b) => a.at - b.at);
      if (rec.length > RECENT_LIMIT) rec.shift();
    }

    // dosya
    if (e.path) {
      const file = node("file/" + e.path, "file", e.path.split("/").at(-1), { path: e.path, project: e.project, readers: 0, writers: 0, lastOp: null, agents: new Set() });
      file.lastAt = Math.max(file.lastAt, t);
      file.lastOp = e.op;
      e.op === "read" ? file.readers++ : file.writers++;
      project.files.add(file.key);
      if (!file.persistent) edge(project.key, file.key, "contain");
      if (actor) {
        file.agents.add(actor.key);
        const hub = agent && s.nodes.get(agent.provider); if (hub) hub.heat = 1;
        actor.heat = 1;
        actor.files[e.op].set(e.path, t);
        if (actor.files[e.op].size > 60) actor.files[e.op].delete(actor.files[e.op].keys().next().value);
        heatEdge(actor.key, file.key, OP_COLOR[e.op]);
        const task = agent && s.nodes.get(agent.currentTask);
        if (task && !task.ended && !task.explicitTitle && !task.planTitle) task.label = `${e.op === "write" ? "Dosya düzenleme" : "Dosya okuma"} · ${e.path.split("/").at(-1)}`;
        if (live) fx({ type: "pulse", from: actor.key, to: file.key, color: OP_COLOR[e.op], kind: e.op });
      }
      file.heat = 1;
      pruneFiles();
    }
    if (!actor) return;

    switch (e.event) {
      case "session_start":
        if (agent) { agent.started = t; agent.ended = null; agent.status = null; }
        if (live && agent) fx({ type: "pulse", from: project.key, to: agent.key, color: SRC_COLOR[e.src] || "#fff", kind: "lifecycle" });
        break;
      case "session_end":
        if (agent) { agent.ended = t; agent.status = e.status || "completed"; }
        if (live && agent) fx({ type: "pulse", from: agent.key, to: project.key, color: "#c6a2ff", kind: "lifecycle" });
        break;
      case "turn_start":
        if (agent) {
          agent.turns++;
          const task = node("task/" + scope + "/" + (e.turn || t), "task", e.title || "Görev", { explicitTitle: !!e.title, session: e.session, project: e.project, started: t, ended: null, parent: agent.key, turn: e.turn });
          edge(agent.key, task.key, "structure");
          agent.currentTask = task.key;
          agent.lastTask = null;
          agent.plan = null;
          if (live) fx({ type: "pulse", from: agent.key, to: task.key, color: "#95e3ab", kind: "task" });
        }
        break;
      case "turn_end": {
        const task = agent && s.nodes.get(agent.currentTask);
        if (task) { task.ended = t; task.status = e.status || "completed"; task.doneAt = now(); agent.lastTask = { label: task.label, started: task.started, ended: t, status: task.status }; }
        if (live) { fx({ type: "pulse", from: task?.key || actor.key, to: actor.key, color: "#ffd36b", kind: "complete" }); fx({ type: "ring", at: actor.key, color: "#ffd36b", big: true }); }
        break;
      }
      case "agent_start":
        if (actor.kind === "subagent") { actor.started = t; actor.ended = null; if (live) { fx({ type: "spawn", at: actor.key }); fx({ type: "pulse", from: agent.key, to: actor.key, color: "#f49fce", kind: "handoff" }); } }
        break;
      case "agent_end":
        if (actor.kind === "subagent") { actor.ended = t; actor.status = e.status || "completed"; if (live) fx({ type: "pulse", from: actor.key, to: agent.key, color: "#f9b8dc", kind: "handoff-return" }); }
        break;
      case "plan":
        actor.plan = { done: e.done, total: e.total, at: t, steps: e.steps || [] };
        if (actor === agent) {
          const task = s.nodes.get(agent.currentTask), active = actor.plan.steps.find((step) => step.status === "in_progress");
          if (task && !task.ended && !task.explicitTitle && active) { task.label = active.title; task.planTitle = true; }
        }
        if (live) fx({ type: "ring", at: actor.key, color: "#95e3ab" });
        break;
      case "test": {
        const ts = actor.tests;
        ts.runs++; ts.lastExit = e.exit; ts.lastAt = t;
        if (e.exit !== 0) ts.failed++;
        if ("passed" in e) ts.passed = e.passed;
        if ("failed" in e) ts.failedCount = e.failed;
        ts.runner = e.runner;
        if (live) {
          const targets = [...actor.files.write.keys()].slice(-5).map((p) => "file/" + p).filter((k) => s.nodes.has(k)); // yalnız ajanın gerçekten yazdığı dosyalar
          fx({ type: "test", from: actor.key, to: project.key, targets, ok: e.exit === 0, passed: e.passed, failed: e.failed });
        }
        break;
      }
      case "error":
        actor.errors++;
        actor.lastError = { at: t, errclass: e.errclass };
        if (live) fx({ type: "shock", at: actor.key, color: "#ff4d5e" });
        break;
      case "usage":
        if (live) fx({ type: "spark", at: e.model ? "model/" + e.model : actor.key, color: "#ffe08a" });
        break;
    }
  }

  // Gönderen ve alıcı ajan merkezleri arasında devir darbesi; yanıt/alındı geri döner.
  function link(e, live, fx) {
    const from = ensureProvider(e.src), to = ensureProvider(e.to);
    const t = Date.parse(e.at) || now();
    from.lastAt = Math.max(from.lastAt, t); to.lastAt = Math.max(to.lastAt, t);
    if (!live) return;
    from.heat = 1; to.heat = 1;
    fx({ type: "pulse", from: from.key, to: to.key, color: LINK_COLOR[e.event] || "#9aa4b2", kind: e.event === "link_reply" || e.event === "link_claim" ? "handoff-return" : "handoff" });
  }

  function github(e, project, live, fx) {
    const t = Date.parse(e.at) || now();
    if (e.event === "push") {
      project.pushes++;
      project.lastPush = { sha: e.sha, at: t };
      if (live) fx({ type: "pulse", from: project.key, to: "core", color: "#ffd36b", kind: "push" });
      return;
    }
    if (e.event.startsWith("pr_")) {
      const pr = node(`pr/${e.project}/${e.number}`, "pr", "PR #" + e.number, { project: e.project, number: e.number, state: null, sha: null });
      edge(project.key, pr.key, "structure");
      pr.state = e.state || pr.state; pr.sha = e.sha || pr.sha; pr.lastAt = t;
      if (live) fx({ type: "pulse", from: project.key, to: pr.key, color: e.event === "pr_merged" ? "#c6a2ff" : "#8bd0ff", kind: "pr" });
      return;
    }
    if (e.sha) {
      s.ci.set(e.project + "/" + e.sha.slice(0, 12), { state: e.state, conclusion: e.conclusion, name: e.name, at: t });
      const pr = [...s.nodes.values()].find((n) => n.kind === "pr" && n.project === e.project && n.sha && n.sha.startsWith(e.sha.slice(0, 12)));
      if (pr && live) fx({ type: "ring", at: pr.key, color: e.conclusion === "success" ? "#5dff9a" : e.conclusion ? "#ff4d5e" : "#ffd36b" });
    }
  }

  function pruneFiles() {
    const files = [...s.nodes.values()].filter((n) => n.kind === "file" && !n.persistent);
    if (files.length <= FILE_LIMIT) return;
    files.sort((a, b) => a.lastAt - b.lastAt);
    for (const f of files.slice(0, files.length - FILE_LIMIT)) remove(f.key);
  }
  function remove(key) {
    s.nodes.delete(key);
    for (const [k, e] of s.edges) if (e.a === key || e.b === key) s.edges.delete(k);
    s.version++;
  }

  // ---- kalıcı bilgi ağı (Worker'dan `graph` mesajı): olaysız da görünür, olaylar aynı düğümlere bağlanır ----
  function canon(e) {
    const name = s.aliases.get(String(e.project).toLowerCase());
    if (!name || name === e.project) return e;
    const o = { ...e, project: name };
    if (typeof e.path === "string" && e.path.toLowerCase().startsWith(e.project.toLowerCase() + "/")) o.path = name + e.path.slice(e.project.length);
    return o;
  }
  function graphNode(path, galaxy, sub, label, seenOnly) {
    const key = "file/" + path;
    let n = s.nodes.get(key);
    if (!n) n = node(key, "file", label, { path, project: galaxy, readers: 0, writers: 0, lastOp: null, agents: new Set() });
    Object.assign(n, { project: galaxy, sub, label, persistent: true, graphNode: true, seenOnly });
    return n;
  }
  function applyGraphs() {
    for (const k of s.graphEdges) s.edges.delete(k);
    s.graphEdges.clear();
    s.aliases = new Map();
    for (const g of s.graphs.values()) { s.aliases.set(g.project.toLowerCase(), g.project); for (const a of g.aliases || []) s.aliases.set(a.toLowerCase(), g.project); }
    const live = new Set();
    const link = (a, b, kind, conf = 0) => { const e = edge(a, b, kind); if (e) { e.conf = conf; s.graphEdges.add(e.key); } };
    const built = [];
    for (const g of s.graphs.values()) { // 1. geçiş: tüm düğümler (çapraz ilişkiler için diğer ağın düğümleri de hazır olsun)
      const pr = ensureProject(g.project);
      pr.persistent = true; pr.graph = { nodes: g.nodes.length, edges: g.edges.length + (g.x || []).length, truncated: !!g.truncated, updated: g.updated };
      const keys = g.nodes.map((n) => { const f = graphNode(n.path, g.project, n.kind, n.label, false); live.add(f.key); return f.key; });
      const seenKeys = (g.seen || []).map((path) => { const f = graphNode(path, g.project, "code", path.split("/").at(-1), true); live.add(f.key); return f.key; });
      built.push({ g, pr, keys, seenKeys });
    }
    for (const { g, pr, keys, seenKeys } of built) { // 2. geçiş: kenarlar
      const parent = keys.map((_, i) => i), find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
      const deg = new Array(keys.length).fill(0);
      for (const [i, j, f] of g.edges) { link(keys[i], keys[j], "ref", f); deg[i]++; deg[j]++; parent[find(i)] = find(j); }
      for (const [i, path, f] of g.x || []) { const other = "file/" + path; if (s.nodes.has(other)) { link(keys[i], other, "ref", f); deg[i]++; } }
      // Her bağlı bileşenin en çok bağlantılı düğümü projeye bağlanır (tüm dosyalara ışın çizmeden galaksiyi toplar).
      const hubs = new Map();
      keys.forEach((_, i) => { const r = find(i), h = hubs.get(r); if (h === undefined || deg[i] > deg[h]) hubs.set(r, i); });
      for (const i of hubs.values()) link(pr.key, keys[i], "contain");
      for (const key of seenKeys) link(pr.key, key, "contain");
    }
    for (const n of [...s.nodes.values()]) if (n.graphNode && !live.has(n.key)) { n.persistent = false; n.graphNode = false; }
    for (const n of [...s.nodes.values()]) if (n.kind === "project" && n.persistent && !s.graphs.has(n.label)) n.persistent = false;
    s.version++;
  }
  s.setGraph = (g) => {
    if (!g || !g.project) return;
    if (g.removed) s.graphs.delete(g.project); else s.graphs.set(g.project, g);
    applyGraphs();
  };
  s.graphStats = () => { let nodes = 0, edges = 0; for (const g of s.graphs.values()) { nodes += g.nodes.length; edges += g.edges.length + (g.x || []).length; } return { projects: s.graphs.size, nodes, edges }; };
  s.timeline = (n, limit = 12) => (n.recent || []).slice(-limit).reverse();
  s.neighbors = (n, limit = 8) => {
    const out = [];
    for (const e of s.edges.values()) {
      if (e.kind !== "ref" || (e.a !== n.key && e.b !== n.key)) continue;
      const o = s.nodes.get(e.a === n.key ? e.b : e.a);
      if (o) out.push(o);
    }
    return { total: out.length, top: out.sort((a, b) => a.label.localeCompare(b.label)).slice(0, limit) };
  };

  function addFeed(e) {
    const late = e.live_late === true;
    s.feed.push({ id: e.id, at: Date.parse(e.at), text: feedText(e) + (late ? " · gecikmiş" : ""), kind: e.op || e.event, project: e.project, src: e.src, late });
    if (s.feed.length > FEED_LIMIT) s.feed.shift();
  }
  // Kısa, sağlayıcısız açıklama: şerit, zaman çizelgesi ve etiketler kullanır. Veri yoksa uydurma yok.
  function shortText(e) {
    if (e.path) return `${actionLabel(e)} · ${e.path}`;
    switch (e.event) {
      case "test": return `Test · ${testCounts(e)}` + (e.exit !== 0 ? " · başarısız" : "");
      case "plan": return `Plan adımı ${e.done}/${e.total}`;
      case "usage": return "Token ölçümü" + (e.model ? ` · ${e.model}` : "");
      case "error": return `Hata · ${ERRCLASS[e.errclass] || e.errclass}`;
      case "agent_start": return "Alt ajan başlattı" + (e.agentName ? ` · ${e.agentName}` : "");
      case "agent_end": return "Alt ajan bitti" + (e.agentName ? ` · ${e.agentName}` : "");
      case "model_start": return "Model isteği" + (e.model ? ` · ${e.model}` : "");
      case "model_end": return "Model yanıtı" + (e.model ? ` · ${e.model}` : "");
      default: return actionLabel(e) + (e.tool ? ` · ${e.tool}` : "");
    }
  }
  function feedText(e) {
    if (e.kind === "link") return linkLabel(e);
    const who = e.kind === "github" ? "GitHub" : PROVIDERS[e.src] || e.src;
    if (e.kind === "github") return `GitHub · ${actionLabel(e)} · ${e.project}` + (e.number ? " #" + e.number : "") + (e.conclusion ? " · " + e.conclusion : "");
    return `${who} · ${shortText(e)}`;
  }

  // Anlık görüntü (backlog): animasyon üretmez. Canlı: animasyon üretir.
  s.ingest = (events, live) => {
    const effects = [];
    const sorted = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (const e of sorted) {
      if (e.project === "nexus-selfcheck") continue; // connection diagnostics are not real projects
      const known = s.seen.has(e.id); ingestOne(e, live, effects);
      if (!known) addFeed(live && now() - (Date.parse(e.at) || now()) > LATE_MS ? { ...e, live_late: true } : e);
    }
    if (s.events.length > EVENT_LIMIT) s.events.splice(0, s.events.length - EVENT_LIMIT);
    s.refreshVisibility();
    return effects;
  };
  s.snapshot = (msg) => {
    if (msg.server_time) s.skew = Date.parse(msg.server_time) - Date.now();
    // Kalıcı ağ düğümleri (konumlarıyla) korunur; yalnız olay kaynaklı durum sıfırlanır.
    s.nodes.forEach((n, k) => {
      if (k === "core") return;
      if (!n.persistent) { s.nodes.delete(k); return; }
      n.heat = 0; n.lastAt = 0;
      if (n.kind === "file") Object.assign(n, { readers: 0, writers: 0, lastOp: null, agents: new Set() });
      if (n.kind === "project") Object.assign(n, { files: new Set(), activeSessions: 0, pushes: 0, lastPush: null });
    });
    for (const [k, e] of s.edges) if (!s.graphEdges.has(k) && !(e.kind === "spine" && s.nodes.has(e.b) && s.nodes.has(e.a))) s.edges.delete(k);
    s.events = []; s.feed = []; s.seen = new Set(); s.ci.clear(); s.version++;
    s.setMeta(msg);
    s.ingest(msg.events || [], false);
  };
  s.setMeta = (msg) => {
    if (msg.rollup) s.rollup = msg.rollup;
    if (msg.sessions) s.sessions = msg.sessions;
    if (msg.projects) s.projects = msg.projects;
  };

  // Durum ve zaman temelli geçişler (ör. aktif → boşta, tamamlanan görev düğümünün kalkması).
  s.status = (n, t = now()) => {
    if (n.kind === "agent" || n.kind === "subagent") {
      if (n.ended) return n.status === "failed" ? "failed" : "ended";
      if (!n.started && !n.lastAt) return "unknown";
      if (n.kind === "agent" && n.turnOpen === false && ![...s.nodes.values()].some(a => a.kind === "subagent" && a.parent === n.key && !a.ended && t-a.lastAt < ACTIVE_WINDOW_MS)) return "idle";
      if (t - n.lastAt >= ACTIVE_WINDOW_MS) return "stale";
      return "active";
    }
    if (n.kind === "task") return n.ended ? "ended" : t - (n.started || 0) < ACTIVE_WINDOW_MS * 5 ? "active" : "stale";
    return null;
  };
  // Doğrulanmış model kimliği → rol/renk. Model olayla doğrulanmadıysa kimlik uydurulmaz.
  s.identity = (n) => {
    const model = [...(n.models || [])].at(-1) || null, fam = modelFamily(model), f = fam && FAMILY[fam];
    return { verified: !!model, model, family: fam, name: f ? f.name : model, role: f ? f.role : null, color: f ? f.color : UNVERIFIED_COLOR, via: n.modelSrc || null };
  };
  // İstenen ↔ gerçek model/efor ve token toplamı (yalnız ajanın kendi ölçümü). Üst ajanın modeli çocuğa atanmaz.
  s.modelInfo = (n, includeUsage = true) => {
    const id = s.identity(n);
    const reqFam = n.reqModel && n.reqModel !== "inherit" ? modelFamily(n.reqModel) || (["sonnet", "opus", "haiku", "fable"].includes(n.reqModel) ? n.reqModel : null) : null;
    const mismatch = !!(id.verified && reqFam && id.family && reqFam !== id.family);
    let rollup;
    const tokens = {};
    if (includeUsage && s.rollup.byAgent) {
      rollup = s.rollup.byAgent.find((r) => r.session === n.session && r.agent === n.agent && r.src === n.src);
      for (const field of USAGE_COUNTS) tokens[field] = rollup?.[field] ?? null;
    } else if (includeUsage && n.usageBy) {
      for (const usage of n.usageBy.values()) {
        for (const field of USAGE_COUNTS) if (usage[field] != null) tokens[field] = (tokens[field] ?? 0) + usage[field];
      }
    }
    return {
      requested: n.reqModel || n.reqEffort ? `${n.reqModel || "?"} · ${n.reqEffort || "?"}` : null,
      actual: id.verified ? `${id.model} · ${n.effort || "?"}` : null,
      verified: id.verified, mismatch, tokens, requests: includeUsage ? (s.rollup.byAgent ? rollup?.requests ?? 0 : n.usageBy?.size ?? 0) : 0,
    };
  };
  // Gerçek olay tazeliğinden türeyen enerji (0..1). Sahte ilerleme yok: olay gelmezse enerji düşer, boştaki ajan sönük kalır.
  s.energy = (n, t = now()) => {
    if (n.kind === "agent" || n.kind === "subagent") {
      const st = s.status(n, t);
      if (st !== "active") return st === "idle" ? 0.14 : 0.07;
      const age = t - Math.max(n.lastAt || 0, n.now?.at || 0);
      return age < 7000 ? 1 : age < 30000 ? 0.55 : 0.28;
    }
    if (n.kind === "provider") {
      let e = 0;
      for (const a of s.nodes.values()) if ((a.kind === "agent" || a.kind === "subagent") && a.src && providerKey(a.src) === n.key && s.isVisible(a.key)) e = Math.max(e, s.energy(a, t));
      return 0.12 + 0.88 * Math.max(e, Math.min(1, n.heat || 0) * 0.7);
    }
    if (n.kind === "core") {
      let e = 0;
      for (const a of s.nodes.values()) if (a.kind === "provider") e = Math.max(e, s.energy(a, t));
      return 0.16 + 0.26 * (e > 0.5 ? 1 : 0) + 0.58 * Math.min(1, n.heat || 0);
    }
    return 0;
  };
  // Keep session history and token attribution intact; only change graph visibility.
  s.isVisible = (key) => !s.hiddenNodes.has(key);
  s.providerActive = (key, t = now()) => [...s.nodes.values()].filter(n => n.kind === "agent" && n.provider === key && s.isVisible(n.key) && s.status(n,t) === "active").length;
  // Each animated bond is supported by a real active session or observed subagent.
  s.activeBonds = (t = now()) => {
    const list = [];
    for (const n of s.nodes.values()) {
      if (!s.isVisible(n.key) || s.status(n,t) !== "active") continue;
      if (n.kind === "agent" && n.provider) list.push([n.provider, n.key, "provider", SRC_COLOR[n.src] || "#ffbf76", s.identity(n).color, s.energy(n, t)]);
      if (n.kind === "subagent" && n.parent && s.isVisible(n.parent)) { const p = s.nodes.get(n.parent); list.push([n.parent, n.key, "handoff", p ? s.identity(p).color : "#b990ff", s.identity(n).color, s.energy(n, t)]); }
    }
    return list;
  };
  s.refreshVisibility = (t = now()) => {
    const groups = new Map(), hide = new Set();
    for (const n of s.nodes.values()) if (n.kind === "agent") {
      const k = n.project + "/" + (PROVIDERS[n.src] || n.src);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(n);
    }
    const workingParents = new Set([...s.nodes.values()].filter(n => n.kind === "subagent" && s.status(n,t) === "active").map(n => n.parent));
    // Keep real concurrent work and the last observed actor for each known model.
    // Older duplicate sessions remain archived; a quiet/finished actor is visible but never animated as active.
    const modelOf = n => [...n.models].at(-1) || "";
    const meaningful = n => !!(n.turnOpen || n.turns || n.tools || n.files.read.size || n.files.write.size || n.models.size);
    const retain = (group, working, eligible) => {
      const keep = new Set(), represented = new Set();
      for (const n of group) if (working(n)) { keep.add(n.key); represented.add(modelOf(n)); }
      const ordered = [...group].filter(eligible).sort((a,b) => b.lastAt-a.lastAt || a.key.localeCompare(b.key));
      for (const n of ordered) {
        const model = modelOf(n);
        if (!model || represented.has(model)) continue;
        keep.add(n.key); represented.add(model);
      }
      if (!keep.size && ordered.length) keep.add(ordered[0].key);
      for (const n of group) if (!keep.has(n.key)) hide.add(n.key);
    };
    for (const group of groups.values()) {
      const observed = group.some(meaningful);
      retain(group, n => workingParents.has(n.key) || (s.status(n,t) === "active" && meaningful(n)), n => !observed || meaningful(n));
    }
    const children = new Map();
    for (const n of s.nodes.values()) if (n.kind === "subagent") {
      if (hide.has(n.parent)) { hide.add(n.key); continue; }
      if (!children.has(n.parent)) children.set(n.parent, []);
      children.get(n.parent).push(n);
    }
    for (const group of children.values()) retain(group, n => s.status(n,t) === "active", () => true);
    for (const n of s.nodes.values()) {
      if (n.kind === "task" && (hide.has(n.parent) || (n.ended ? t - n.ended > 4000 : s.status(n,t) !== "active"))) hide.add(n.key);
    }
    for (const n of s.nodes.values()) if (n.kind === "model") {
      const visibleActor = [...s.nodes.values()].some(a => (a.kind === "agent" || a.kind === "subagent") && !hide.has(a.key) && a.models.has(n.label));
      if (!visibleActor) hide.add(n.key);
    }
    if (hide.size !== s.hiddenNodes.size || [...hide].some(k => !s.hiddenNodes.has(k))) {
      s.hiddenNodes = hide;
      s.version++;
    }
  };
  s.tick = () => {
    s.refreshVisibility();
    const t = now();
    for (const n of [...s.nodes.values()]) {
      if (n.kind === "task" && n.doneAt && t - n.doneAt > TASK_KEEP_MS) remove(n.key);
    }
    for (const n of s.nodes.values()) {
      n.heat = Math.max(0, n.heat - 0.02);
      if (n.kind === "project") n.activeSessions = [...s.nodes.values()].filter((a) => a.kind === "agent" && a.project === n.label && s.status(a, t) === "active" && s.isVisible(a.key)).length;
    }
    for (const e of s.edges.values()) e.heat = Math.max(0, e.heat - 0.012);
  };

  s.connectionCounts = () => {
    let active = 0, subs = 0;
    const t = now();
    for (const n of s.nodes.values()) { if (n.kind === "agent" && s.status(n, t) === "active" && s.isVisible(n.key)) active++; if (n.kind === "subagent" && s.status(n, t) === "active" && s.isVisible(n.key)) subs++; }
    return { active, subs, projects: [...s.nodes.values()].filter((n) => n.kind === "project").length };
  };

  // Token toplamları: yalnızca Worker'ın tekilleştirilmiş rollup'ı. Eksik alan null → arayüzde "ölçülemiyor".
  s.tokenTotals = () => {
    const sum = { input: null, output: null, cached: null, reasoning: null, cache_write: null, requests: 0 };
    for (const r of s.rollup.byModel) { for (const k of ["input", "output", "cached", "reasoning", "cache_write"]) if (r[k] != null) sum[k] = (sum[k] || 0) + r[k]; sum.requests += r.requests || 0; }
    return sum;
  };
  s.sessionTokens = (n) => {
    const rows = s.rollup.bySession.filter((r) => r.session === n.session);
    if (!rows.length) return null;
    const out = { input: null, output: null, cached: null, reasoning: null, cache_write: null, requests: 0 };
    for (const r of rows) { for (const k of ["input", "output", "cached", "reasoning", "cache_write"]) if (r[k] != null) out[k] = (out[k] || 0) + r[k]; out.requests += r.requests || 0; }
    return out;
  };
  s.modelTokens = (n) => s.rollup.byModel.find((r) => r.model === n.label && (!n.src || r.src === n.src)) || null;

  // Plan adımı ilerlemesi ≠ proje ilerlemesi; proje yüzdesi ölçülemez.
  s.detail = (n, t = now()) => {
    const fmt = (v) => (v == null ? "ölçülemiyor" : Number(v).toLocaleString("tr-TR"));
    const dur = (a, b) => (a ? Math.max(0, Math.floor(((b || t) - a) / 1000)) + " sn" : "ölçülemiyor");
    const ago = (x) => (x ? Math.max(0, Math.floor((t - x) / 1000)) + " sn önce" : "—");
    const rows = [];
    const add = (k, v) => rows.push([k, v ?? "ölçülemiyor"]);
    if (n.kind === "provider") {
      const sessions = [...s.nodes.values()].filter(a => a.kind === "agent" && a.provider === n.key).sort((a,b) => b.lastAt-a.lastAt);
      const active = sessions.filter(a => s.status(a,t) === "active" && s.isVisible(a.key));
      add("Ajan merkezi", n.label); add("Aktif oturum", String(active.length)); add("Oturumlar", String(sessions.length));
      const recent = active[0] || sessions[0];
      if (recent) { add("Son proje", recent.project); for (const [k,v] of s.detail(recent,t)) if (!["Ad","Sağlayıcı","Proje"].includes(k)) add(k,v); }
    } else if (n.kind === "agent" || n.kind === "subagent") {
      const st = s.status(n, t);
      add("Ad", n.label);
      add("Sağlayıcı", PROVIDERS[n.src] || n.src);
      add("Model", n.models.size ? [...n.models].join(", ") : "ölçülemiyor");
      { const id = s.identity(n); add("Rol", id.verified && id.role ? `${id.name} · ${id.role}` : "model doğrulanmadı — rol/model uydurulmaz"); if (id.verified) add("Model kaynağı", (n.kind === "subagent" ? "alt ajanın kendi ölçümü/isteği" : "ajanın kendi olayı/transcript'i") + " (" + (id.via || "?") + ")"); }
      if (n.kind === "subagent") {
        const mi = s.modelInfo(n);
        add("İstenen", mi.requested || "bilinmiyor (meta yok)");
        add("Gerçek", mi.actual || "MODEL DOĞRULANMADI");
        if (mi.mismatch) add("Uyarı", "MODEL FARKLI — istenen ile gerçek model ailesi uyuşmuyor");
        if (mi.requests) {
          add("Token · girdi", fmt(mi.tokens.input)); add("Token · çıktı", fmt(mi.tokens.output));
          add("Token · önbellek okuma", fmt(mi.tokens.cached)); add("Token · önbellek yazma", fmt(mi.tokens.cache_write));
          add("Token · akıl yürütme", fmt(mi.tokens.reasoning)); add("Ölçülen istek", fmt(mi.requests));
        } else add("Token", "alt ajan için ölçüm yok");
      }
      add("Proje", n.project);
      add("Durum", { active: "Aktif (son etkinlik " + ago(n.lastAt) + ")", idle: "Görev tamamlandı · boşta", stale: "Etkinlik yok · " + ago(n.lastAt) + " (çalıştığı doğrulanamaz)", ended: "Sona erdi", failed: "Başarısız", unknown: "Bilinmiyor" }[st]);
      add("Oturum süresi", n.started ? dur(n.started, n.ended) : "ölçülemiyor");
      // Yalnız oturumdan gelen gerçek veri: görev metni/ilerleme tahmin edilmez.
      const nowAge = n.now ? Math.floor((t - n.now.at) / 1000) : null;
      add("Şu an", n.ended ? "oturum bitti" : n.now && nowAge < 20 ? `${n.now.text}${n.now.late ? " (gecikmiş)" : ""}` : n.now ? `bilinmiyor · son olay ${nowAge} sn önce: ${n.now.text}` : "bilinmiyor · olay alınmadı");
      const task = (n.kind === "agent" ? s.nodes.get(n.currentTask) : null) || null;
      const knownTask = task || n.lastTask;
      add("Mevcut görev", n.kind === "subagent" ? (n.ended ? "alt ajan bitti" : "alt ajan çalışıyor") : knownTask ? `${knownTask.label} · ${knownTask.ended ? "son görev tamamlandı" : "görev sürüyor"} · ${dur(knownTask.started, knownTask.ended)}` : n.turns ? "görev tamamlandı" : "görev bilgisi alınmadı");
      add("Son araç", n.lastTool || "—");
      add("Plan adımı", n.plan ? `${n.plan.done}/${n.plan.total} (%${Math.round((n.plan.done / n.plan.total) * 100)}) — proje ilerlemesi değil` : "plan bildirilmedi");
      const ts = n.tests;
      add("Testler", ts.runs ? `${ts.runs} çalıştırma · ${ts.failed} başarısız` : "test çalıştırılmadı");
      if (ts.runs) add("Son test", `${ts.passed != null || ts.failedCount != null ? testCounts({ ...(ts.passed != null && { passed: ts.passed }), ...(ts.failedCount != null && { failed: ts.failedCount }) }) : "sayı ölçülemiyor"} · çıkış ${ts.lastExit}${ts.runner ? " · " + ts.runner : ""}`);
      add("Hatalar", n.errors ? `${n.errors}` + (n.lastError?.errclass ? ` · son: ${ERRCLASS[n.lastError.errclass] || n.lastError.errclass}` : " · sınıf bilinmiyor") : "0");
      add("Okunan dosyalar", [...n.files.read.keys()].slice(-8).reverse().join("\n") || "—");
      add("Yazılan dosyalar", [...n.files.write.keys()].slice(-8).reverse().join("\n") || "—");
      if (n.kind === "agent") {
        const tk = s.sessionTokens(n);
        add("Token · girdi", fmt(tk?.input)); add("Token · çıktı", fmt(tk?.output)); add("Token · önbellek", fmt(tk?.cached)); add("Token · akıl yürütme", fmt(tk?.reasoning));
      }
    } else if (n.kind === "model") {
      const m = s.modelTokens(n);
      add("Model", n.label); add("Sağlayıcı", PROVIDERS[n.src] || n.src); add("İstek (pencere)", String(n.requests));
      add("Token · girdi", fmt(m?.input)); add("Token · çıktı", fmt(m?.output)); add("Token · önbellek", fmt(m?.cached)); add("Token · akıl yürütme", fmt(m?.reasoning));
      add("Ölçülen istek", fmt(m?.requests));
    } else if (n.kind === "file") {
      const nb = s.neighbors(n);
      add("Dosya", n.path);
      if (n.persistent) add("Tür", n.sub === "note" ? "Kasa notu (içerik NEXUS'a taşınmaz)" : "Kaynak dosya (CODE-GRAPH/AST)");
      add("Galaksi", n.project);
      if (n.persistent) add("Bilgi ağı bağlantısı", String(nb.total));
      add("Son işlem", n.lastOp ? (n.lastOp === "write" ? "yazma" : "okuma") : "ajan temasında bulunmadı");
      add("Okuma / yazma", `${n.readers} / ${n.writers}`); add("Son etkinlik", n.lastAt ? ago(n.lastAt) : "—");
    } else if (n.kind === "project") {
      add("Proje", n.label); add("Aktif ajan", String(n.activeSessions)); add("Dosya (pencere)", String(n.files.size)); add("Son etkinlik", n.lastAt ? ago(n.lastAt) : "—");
      if (n.graph) add("Bilgi ağı", `${n.graph.nodes} düğüm · ${n.graph.edges} ilişki` + (n.graph.truncated ? " (kırpıldı)" : ""));
      add("Son push", n.lastPush ? `${n.lastPush.sha?.slice(0, 7) || "?"} · ${ago(n.lastPush.at)}` : "GitHub webhook olayı yok");
      add("Proje ilerlemesi", "ölçülemiyor (yalnız plan adımı ölçülür)");
    } else if (n.kind === "task") {
      add("Görev", n.label); add("Durum", n.ended ? "tamamlandı" : "sürüyor"); add("Süre", dur(n.started, n.ended));
    } else if (n.kind === "pr") {
      const ci = n.sha && s.ci.get(n.project + "/" + n.sha.slice(0, 12));
      add("PR", "#" + n.number); add("Durum", n.state); add("CI", ci ? `${ci.name || ""} ${ci.conclusion || ci.state}` : "CI olayı alınmadı");
    } else if (n.kind === "core") {
      const tt = s.tokenTotals();
      add("Toplam token · girdi", fmt(tt.input)); add("Toplam token · çıktı", fmt(tt.output)); add("Önbellek", fmt(tt.cached)); add("Akıl yürütme", fmt(tt.reasoning));
      add("Kalan sağlayıcı limiti", "sağlayıcı erişime açmıyor");
      if (s.rollup.excluded) add("Çift sayım önlendi", s.rollup.excluded + " ölçüm");
    }
    return rows;
  };
  return s;
}
