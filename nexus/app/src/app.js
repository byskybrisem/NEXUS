import { createStore, KINDS, SRC_COLOR, PROVIDERS, projectColor, LATE_MS } from "./store.js";
import { NexusScene } from "./scene.js";
import { Connection } from "./connection.js";
import { CSS } from "./styles.js";

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const fmtTok = (v) => (v == null ? "ölçülemiyor" : v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : v >= 1e3 ? (v / 1e3).toFixed(1) + "k" : String(v));
const FEED_COLOR = { read: "#3d8bff", write: "#ffc21a", test: "#5dff9a", error: "#ff4d5e", agent_start: "#f49fce", agent_end: "#f9b8dc", turn_end: "#ffd36b", plan: "#95e3ab", usage: "#ffe08a", model_start: "#b899ff", model_end: "#caa8ff", session_start: "#8fd0ff", session_end: "#c6a2ff" };
const kindColor = (kind, text) => (kind === "test" && /başarısız/.test(text || "") ? "#ff4d5e" : FEED_COLOR[kind] || "#8fa3c7");
const clock24 = (ms) => new Date(ms).toLocaleTimeString("tr-TR");

// Ortak 3D çekirdek: PWA ve Obsidian aynı fonksiyonu kullanır.
// makeConnection(handlers) → Connection; probe/login yalnız PWA'da vardır.
export function mountNexus(root, { makeConnection, login, onDispose, openNote, quality, demo = false } = {}) {
  if (!document.getElementById("nx-style")) { const st = el("style"); st.id = "nx-style"; st.textContent = CSS; document.head.appendChild(st); }
  root.classList.add("nx-root");
  const canvas = el("canvas", "nx-canvas"); canvas.setAttribute("aria-label", "NEXUS 3D operasyon grafiği");
  const labels = el("div", "nx-labels"), vignette = el("div", "nx-vignette");
  const top = el("header", "nx-top"), brand = el("span", "nx-brand", "NEXUS"), pill = el("span", "nx-pill", "bağlanıyor"), metrics = el("span", "nx-metrics");
  const btns = el("div", "nx-btns"), fitBtn = el("button", "nx-btn", "⌖"), feedBtn = el("button", "nx-btn", "≡");
  fitBtn.title = "Sığdır"; feedBtn.title = "Olay akışı"; fitBtn.setAttribute("aria-label", "Sığdır"); feedBtn.setAttribute("aria-label", "Olay akışı");
  btns.append(fitBtn, feedBtn); top.append(brand, pill, metrics, btns);
  if (demo) { brand.textContent = "NEXUS · DEMO"; brand.title = "Synthetic event replay — no real account data"; }
  const roster = el("div", "nx-roster"); roster.setAttribute("aria-live", "polite");
  const empty = el("div", "nx-empty", "Henüz gerçek olay yok. Bir ajan oturumu başladığında ajanlar, dosyalar ve ışık akışları burada belirir.");
  const feed = el("aside", "nx-feed"), drawer = el("aside", "nx-drawer");
  root.append(canvas, labels, vignette, top, roster, empty, feed, drawer);

  const store = createStore();
  let conn = null, connState = { state: "connecting" }, selected = null, latency = null, fxCount = 0;
  const scene = new NexusScene(canvas, labels, store, {
    onSelect: (n) => { selected = n ? n.key : null; renderDrawer(); },
    onQuality: () => renderMetrics(),
    onGlitch: (p) => glitch(p),
    reduceMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
    quality: quality, lockQuality: !!quality,
  });
  if (!scene.active) { root.append(Object.assign(el("div", "nx-webgl"), { textContent: "WebGL kullanılamıyor: 3D görünüm başlatılamadı." })); }

  // ---------------------------------------------------------------- veri
  const handlers = {
    onSnapshot: (msg) => { store.snapshot(msg); store.setMeta(msg); fitOnce(); renderAll(); },
    onGraph: (msg) => { store.setGraph(msg); fitOnce(); renderAll(); },
    onEvents: (msg) => {
      store.setMeta(msg);
      const fresh = (msg.events || []).filter((e) => !store.seen.has(e.id));
      const effects = store.ingest(msg.events || [], true);
      const t = store.now();
      const lag = fresh.length ? t - Date.parse(fresh[fresh.length - 1].at) : null;
      if (lag != null && lag >= 0 && lag < LATE_MS) latency = lag; // gecikmiş (kuyruktan gelen) olay canlı gecikme ölçümünü bozmasın
      for (const f of effects) { if (scene.active) scene.effect(f); fxCount++; }
      renderAll();
    },
    onState: (s) => { connState = s; renderPill(); if (s.state === "unauthorized") showLogin(); },
  };
  // Kamera yalnız kullanıcı dokunmadıysa ve ağ belirgin büyüdüyse sığdırılır (ilk yükleme + graf gelişi).
  let fitTimer = 0, fitCount = 0;
  function fitOnce() {
    const n = store.nodes.size;
    if (n < 2 || (fitCount && n < fitCount + 12) || fitTimer) return;
    fitTimer = setTimeout(() => { fitTimer = 0; fitCount = store.nodes.size; if (scene.active && !scene.userMoved && !scene.selected) scene.fit(); }, 1400);
  }
  let glitchTimer = 0;
  function glitch(p) { canvas.style.setProperty("--g", String(0.4 + 0.6 * p)); canvas.classList.remove("nx-glitch"); void canvas.offsetWidth; canvas.classList.add("nx-glitch"); clearTimeout(glitchTimer); glitchTimer = setTimeout(() => canvas.classList.remove("nx-glitch"), 420); }

  // ---------------------------------------------------------------- HUD
  function ago(ms) { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? s + " sn" : s < 3600 ? Math.round(s / 60) + " dk" : Math.round(s / 3600) + " sa"; }
  function renderPill() {
    const { state, attempt } = connState;
    const last = store.lastEventAt ? ` · ${ago(store.now() - store.lastEventAt)}` : "";
    pill.dataset.s = state;
    pill.textContent = { open: demo ? "SIMULATED" : "CANLI", connecting: "bağlanıyor", retrying: `yeniden bağlanıyor${attempt ? " (" + attempt + ")" : ""}`, unauthorized: "kilitli", closed: "kesildi" }[state] + (state === "open" ? last : "");
    pill.title = demo ? "Synthetic replay only — no live agents, credentials or private data." : state === "open" ? "WebSocket bağlı. Son olay yaşı etkinliğin sürdüğünü kanıtlamaz." : "Bağlantı yok; gösterilen veriler son anlık görüntüdür.";
  }
  function renderMetrics() {
    const c = store.connectionCounts(), tk = store.tokenTotals();
    const tokenTxt = tk.requests ? `girdi ${fmtTok(tk.input)} · çıktı ${fmtTok(tk.output)}` + (tk.cached != null ? ` · önbellek ${fmtTok(tk.cached)}` : "") : "token: ölçülemiyor";
    const g = store.graphStats(), gtxt = g.nodes ? ` · ağ ${g.nodes} dosya/${g.edges} ilişki` : "";
    metrics.textContent = `${c.active} aktif ajan · ${c.subs} alt ajan · ${c.projects} proje${gtxt} · ${tokenTxt}` + (latency != null ? ` · gecikme ${latency} ms` : "") + (scene.quality && scene.quality !== "high" ? ` · kalite ${scene.quality}` : "");
  }
  // Kim çalışıyor? Zoom gerektirmeden okunur: aktif/bekleyen ajanlar renkli rozet, boştakiler tek sönük satır. Yalnız gerçek durumdan.
  function renderRoster() {
    const t = store.now(), rows = [...store.nodes.values()].filter((n) => (n.kind === "agent" || n.kind === "subagent") && store.isVisible(n.key) && store.status(n, t) === "active")
      .map((n) => ({ n, e: store.energy(n, t), id: store.identity(n) })).sort((a, b) => b.e - a.e || (a.n.kind === "agent" ? -1 : 1)).slice(0, 3);
    const sig = rows.map((r) => r.n.key + r.id.name + (r.e >= 0.5 ? 1 : 0) + (r.n.now ? r.n.now.text.slice(0, 22) : "")).join("|") || "idle";
    if (sig === roster._sig) return; roster._sig = sig;
    if (!rows.length) { const d = el("div", "nx-r idle"); d.append(el("span", "d"), document.createTextNode("Tüm merkezler boşta — çalışan ajan yok")); roster.replaceChildren(d); return; }
    roster.replaceChildren(...rows.map(({ n, e, id }) => {
      const d = el("div", "nx-r" + (e < 0.5 ? " wait" : "")); d.style.setProperty("--c", id.color);
      const who = id.verified ? `${id.name} · ${id.role}` : n.kind === "subagent" ? "Alt ajan · model doğrulanmadı" : "Oturum · model bilinmiyor";
      const hot = n.now && t - n.now.at < 6000 ? n.now.text.replace(/ · [^ ·]*\/([^/ ]+)$/, " · $1").slice(0, 30) : e >= 0.5 ? "çalışıyor" : "bekliyor";
      d.append(el("span", "d"), el("b", "", who), el("small", "", `${n.kind === "subagent" ? "alt ajan" : PROVIDERS[n.src] || n.src} · ${n.project} · ${hot}`));
      return d;
    }));
  }
  function renderFeed() {
    const open = feed.classList.contains("open");
    if (open) {
      feed.replaceChildren(...store.feed.slice(-40).reverse().map((f) => { const d = el("div"); d.style.setProperty("--c", kindColor(f.kind, f.text)); d.append(el("span", "d"), el("time", "", clock24(f.at)), document.createTextNode(f.text)); return d; }));
      return;
    }
    // Kapalıyken tek bakışta: en yeni olay altta, parlak ve renkli; öncekiler soluklaşır.
    const items = store.feed.slice(-4);
    feed.replaceChildren(...items.map((f, i) => {
      const d = el("div", i === items.length - 1 ? "cur" : "old" + (items.length - 1 - i)); d.style.setProperty("--c", kindColor(f.kind, f.text));
      if (f.late) d.classList.add("late");
      d.append(el("span", "d"), document.createTextNode(f.text)); d.title = clock24(f.at); return d;
    }));
  }
  function renderDrawer() {
    const n = selected && store.nodes.get(selected);
    drawer.classList.toggle("open", !!n);
    if (scene.active) { const w = canvas.clientWidth, h = canvas.clientHeight; scene.setInset(n && w >= 800 ? 190 : 0, n && w < 800 ? h * 0.2 : 0); }
    if (!n) return;
    const sig = JSON.stringify([n.key, store.detail(n), store.timeline(n, 12), n.plan]);
    if (sig === drawer._sig) return;
    drawer._sig = sig;
    const h = el("h3"), close = el("button", "nx-btn", "✕"); close.setAttribute("aria-label", "Kapat"); close.style.height = "32px"; close.onclick = () => { scene.select(null); };
    h.append(document.createTextNode(n.label), el("small", "", KINDS[n.kind].label), close);
    const rows = store.detail(n), dl = el("dl"), blank = (v) => /ölçülemiyor|bildirilmedi|yok|erişime açmıyor|bilinmiyor|alınmadı/.test(String(v));
    const nowRows = rows.filter(([k]) => k === "Şu an" || k === "Mevcut görev");
    let nowBox = null;
    if (nowRows.length) {
      nowBox = el("div", "nx-now");
      const last = n.recent?.at(-1), dot = el("span", "d"); dot.style.setProperty("--c", kindColor(last?.kind, last?.text));
      nowBox.append(dot);
      for (const [k, v] of nowRows) { const r = el("div"); r.append(el("small", "", k), el("span", blank(v) ? "u" : "", String(v))); nowBox.append(r); }
    }
    for (const [k, v] of rows) { if (nowRows.some(([nk]) => nk === k)) continue; const dt = el("dt", "", k), dd = el("dd", blank(v) ? "u" : "", String(v)); dl.append(dt, dd); }
    const planBox = n.plan?.total ? el("div", "nx-plan") : null;
    if (planBox) {
      planBox.append(el("strong", "", "Görev planı · " + n.plan.done + "/" + n.plan.total));
      const meter = document.createElement("progress"); meter.max = n.plan.total; meter.value = n.plan.done; meter.setAttribute("aria-label", "Plan adımları"); meter.style.width = "100%"; planBox.append(meter);
      for (const step of n.plan.steps || []) {
        const row = el("div", "nx-plan-step", (step.status === "completed" ? "✓ " : step.status === "in_progress" ? "▶ " : "○ ") + step.title);
        row.style.color = step.status === "completed" ? "#5dff9a" : step.status === "in_progress" ? "#ffd36b" : "inherit"; planBox.append(row);
      }
    }
    const tl = store.timeline(n, 12);
    const tlBox = tl.length ? el("ul", "nx-tl") : null;
    if (tlBox) { tlBox.append(el("li", "h", "Son olaylar")); for (const r of tl) { const li = el("li"); li.style.setProperty("--c", kindColor(r.kind, r.text)); li.append(el("span", "d"), el("time", "", clock24(r.at)), document.createTextNode(r.text + (r.late ? " · gecikmiş" : ""))); tlBox.append(li); } }
    const extra = [];
    if (n.kind === "file" && n.persistent) {
      if (openNote && n.sub === "note") { const b = el("button", "nx-btn nx-open", "Notu Obsidian'da aç"); b.onclick = () => openNote(n.path.replace(/^[^/]+\//, "")); extra.push(b); }
      const nb = store.neighbors(n);
      if (nb.top.length) {
        const box = el("div", "nx-chips"); box.append(el("span", "", "İlişkili:"));
        for (const o of nb.top) { const c = el("button", "nx-chip", o.label); c.title = o.path; c.onclick = () => { scene.select(o.key); scene.focus(o.key); }; box.append(c); }
        if (nb.total > nb.top.length) box.append(el("span", "", `+${nb.total - nb.top.length}`));
        extra.push(box);
      }
    }
    const top = drawer.scrollTop; drawer.replaceChildren(h, ...(nowBox ? [nowBox] : []), ...(planBox ? [planBox] : []), dl, ...(tlBox ? [tlBox] : []), ...extra); drawer.scrollTop = top;
  }
  // HUD yüksekliği: roster üst çubuğun hemen altında durur; sahne içeriği bu bandın altına sığdırılır.
  function layoutHud() {
    const tb = top.getBoundingClientRect().bottom;
    roster.style.top = Math.ceil(tb + 2) + "px";
    const rb = tb + 2 + 3 * 33 + 8, feedH = feed.classList.contains("open") ? 0 : 128;
    if (scene.active) scene.setHud(Math.max(rb, tb) + 8, feedH);
  }
  function renderAll() {
    empty.style.display = store.events.length || store.graphs.size ? "none" : "";
    renderPill(); renderMetrics(); renderRoster(); renderFeed(); renderDrawer(); layoutHud();
  }
  fitBtn.onclick = () => scene.active && scene.fit();
  feedBtn.onclick = () => { feed.classList.toggle("open"); renderFeed(); };
  const clock = setInterval(() => { if (!document.hidden) { renderPill(); renderMetrics(); renderRoster(); renderDrawer(); } }, 1000);

  // ---------------------------------------------------------------- giriş (yalnız PWA)
  let loginBox = null;
  function showLogin() {
    if (!login || loginBox) return;
    loginBox = el("div", "nx-login");
    const form = el("form"), title = el("h2", "", "NEXUS"), input = el("input"), btn = el("button", "nx-btn", "Bağlan"), msg = el("p");
    input.type = "password"; input.placeholder = "Görüntüleme anahtarı"; input.autocomplete = "current-password"; input.required = true;
    btn.type = "submit";
    form.append(title, input, btn, msg); loginBox.append(form); root.append(loginBox);
    form.onsubmit = async (e) => {
      e.preventDefault(); msg.textContent = "";
      try { await login(input.value); input.value = ""; loginBox.remove(); loginBox = null; conn.retryAfterLogin(); }
      catch (err) { msg.textContent = err.message || "Bağlantı başarısız."; }
    };
  }

  conn = makeConnection(handlers);
  renderAll();
  window.__nexus = { store, scene, get conn() { return conn; }, get state() { return connState; }, get latency() { return latency; }, get fxCount() { return fxCount; } };

  return {
    store, scene,
    dispose() { clearInterval(clock); conn?.stop(); scene.dispose(); root.replaceChildren(); root.classList.remove("nx-root"); onDispose?.(); },
  };
}
export { SRC_COLOR, PROVIDERS, projectColor };
