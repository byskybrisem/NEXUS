// WebSocket bağlantısı: üstel geri çekilme, sessizlik bekçisi, uyku/görünürlük dönüşünde yeniden bağlanma.
export class Connection {
  constructor({ open, probe, onSnapshot, onEvents, onGraph, onState }) {
    Object.assign(this, { openSocket: open, probe, onSnapshot, onEvents, onGraph, onState });
    this.attempt = 0; this.stopped = false; this.state = "connecting"; this.lastMessage = 0; this.ws = null;
    this.vis = () => { if (!document.hidden && this.state !== "open" && this.state !== "unauthorized") this.reconnectNow(); };
    document.addEventListener("visibilitychange", this.vis);
    addEventListener("online", this.vis);
    this.watch = setInterval(() => this.tick(), 5000);
    this.connect();
  }
  set(state, extra = {}) { this.state = state; this.onState?.({ state, attempt: this.attempt, ...extra }); }
  async connect() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.set(this.attempt ? "retrying" : "connecting");
    if (this.probe && !(await this.probe())) { this.set("unauthorized"); return; }
    let ws;
    try { ws = this.openSocket(); } catch { return this.schedule(); }
    this.ws = ws;
    // Kalp atışı soket başınadır: eski soketin geç gelen `close` olayı yeni bağlantının ping'ini silmesin
    // (aksi hâlde yeni bağlantı sessiz kalır, 70 sn bekçisi onu tekrar koparır → sürekli yeniden bağlanma döngüsü).
    ws.onopen = () => { if (this.ws !== ws) { try { ws.close(); } catch { /* */ } return; } this.attempt = 0; this.lastMessage = Date.now(); this.set("open"); ws._ping = setInterval(() => { try { ws.send("ping"); } catch { /* kapanıyor */ } }, 25000); };
    ws.onmessage = (m) => {
      this.lastMessage = Date.now();
      if (m.data === "pong") return;
      try { const d = JSON.parse(m.data); if (d.type === "snapshot") this.onSnapshot(d); else if (d.type === "events") this.onEvents(d); else if (d.type === "graph") this.onGraph?.(d); } catch { /* geçersiz çerçeve yok sayılır */ }
    };
    ws.onclose = () => { clearInterval(ws._ping); if (this.ws === ws) { this.ws = null; this.schedule(); } };
    ws.onerror = () => { try { ws.close(); } catch { /* zaten kapalı */ } };
  }
  schedule() {
    if (this.stopped) return;
    this.attempt++;
    const wait = Math.min(15000, 800 * 2 ** Math.min(this.attempt, 5)) * (0.7 + Math.random() * 0.6);
    this.set("retrying", { retryIn: Math.round(wait) });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), wait);
  }
  reconnectNow() { clearTimeout(this.timer); this.drop(); this.connect(); }
  drop() { const ws = this.ws; this.ws = null; if (ws) { clearInterval(ws._ping); try { ws.close(); } catch { /* */ } } }
  tick() { if (this.state === "open" && Date.now() - this.lastMessage > 70000) { this.set("retrying"); this.reconnectNow(); } }
  retryAfterLogin() { this.attempt = 0; this.connect(); }
  stop() { this.stopped = true; clearInterval(this.watch); clearTimeout(this.timer); document.removeEventListener("visibilitychange", this.vis); removeEventListener("online", this.vis); this.drop(); }
}
