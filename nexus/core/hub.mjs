import { NexusStore } from "./store.mjs";
import { normalize, normalizeGraphs, validProject } from "./schema.mjs";
import { LinkBox, linkEvent, parseLinkProjects } from "./link.mjs";
import { LINK_AGENTS } from "./schema.mjs";

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

export class NexusHub {
  constructor(ctx, env = {}) {
    this.ctx = ctx;
    this.now = () => Date.now(); // testlerde değiştirilebilir saat
    this.store = new NexusStore(ctx.storage.sql);
    const secrets = () => [env.INGEST_KEY, env.VIEW_KEY, env.LINK_KEY_CLAUDE, env.LINK_KEY_CODEX, env.LINK_KEY_CHATGPT].filter((v) => typeof v === "string" && v);
    this.link = new LinkBox(ctx.storage.sql, validProject, { projects: parseLinkProjects(env.LINK_PROJECTS), secrets });
    this.waiters = new Map(); // ajan → uzun yoklama bekleyenleri
    // Ping/pong, DO'yu uyandırmadan ve istek saymadan yanıtlanır.
    ctx.setWebSocketAutoResponse?.(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === "/api/events" && req.method === "POST") {
      const data = await req.json().catch(() => null);
      if (!Array.isArray(data) || data.length < 1 || data.length > 50) return json({ error: "invalid batch" }, 400);
      const events = data.map((x) => normalize(x)); // link olayı burada reddedilir (yalnız iç yol üretir)
      const rejected = events.filter((e) => !e).length;
      const valid = events.filter(Boolean);
      if (!valid.length) return json({ error: "invalid event" }, 400);
      const { fresh } = this.publish(valid);
      return json({ accepted: fresh.length, duplicates: valid.length - fresh.length, rejected });
    }
    if (u.pathname.startsWith("/api/link/")) return this.linkFetch(req, u);
    if (u.pathname === "/api/graph" && req.method === "POST") {
      const text = await req.text();
      if (text.length > 1000000) return json({ error: "too large" }, 413);
      let body = null;
      try { body = normalizeGraphs(JSON.parse(text)); } catch { /* geçersiz JSON */ }
      if (!body) return json({ error: "invalid graph" }, 400);
      const { changed, removed } = this.store.setGraphs(body);
      if (changed.length || removed.length) {
        const msgs = [...this.store.graphs(changed.length ? changed : [""]), ...removed.map((project) => ({ type: "graph", project, removed: true }))];
        for (const m of msgs) { const t = JSON.stringify(m); for (const ws of this.ctx.getWebSockets()) { try { ws.send(t); } catch { /* kapanmış istemci */ } } }
      }
      return json({ changed, removed, unchanged: body.graphs.length - changed.length, nodes: body.graphs.reduce((n, g) => n + g.nodes.length, 0), edges: body.graphs.reduce((n, g) => n + g.edges.length, 0) });
    }
    if (u.pathname === "/api/graph" && req.method === "GET") return json({ graphs: this.store.graphs() });
    if (u.pathname === "/api/history" && req.method === "GET") return json(this.store.snapshot());
    if ((u.pathname === "/ws" || u.pathname === "/native") && req.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      for (const g of this.store.graphs()) pair[1].send(JSON.stringify(g)); // kalıcı ağ önce: olaylar mevcut düğümlere bağlanır
      pair[1].send(JSON.stringify(this.store.snapshot()));
      return new Response(null, { status: 101, webSocket: pair[0], headers: u.pathname === "/native" ? { "Sec-WebSocket-Protocol": "nexus-v2" } : {} });
    }
    return json({ error: "not found" }, 404);
  }

  // Olayları kaydeder ve tüm izleyicilere yayınlar.
  publish(valid) {
    const { fresh, usageChanged } = this.store.ingest(valid);
    const sockets = this.ctx.getWebSockets();
    if (fresh.length && sockets.length) {
      const msg = { type: "events", events: fresh };
      if (usageChanged) msg.rollup = this.store.rollup();
      msg.projects = this.store.projects();
      msg.sessions = this.store.sessions();
      const text = JSON.stringify(msg);
      for (const ws of sockets) { try { ws.send(text); } catch { /* kapanmış istemci */ } }
    }
    return { fresh };
  }

  async linkPublish(emits) {
    const events = [];
    for (const e of emits || []) { const n = normalize(await linkEvent(e), true); if (n) events.push(n); }
    if (events.length) this.publish(events);
  }

  wake(agent) {
    const set = this.waiters.get(agent);
    if (set) for (const f of [...set]) f();
  }

  sleepUntilWake(agent, seconds) {
    return new Promise((resolve) => {
      const set = this.waiters.get(agent) || new Set();
      this.waiters.set(agent, set);
      const done = () => { clearTimeout(t); set.delete(done); resolve(); };
      const t = setTimeout(done, seconds * 1000);
      set.add(done);
    });
  }

  // DO alarmı: yalnız LINK temizliği; başka tabloya dokunmaz. Geriye iş kaldıysa yeniden kurar.
  async alarm() {
    this.link.purge(this.now());
    await this.scheduleLinkAlarm();
  }

  async scheduleLinkAlarm() {
    const t = this.link.nextPurgeAt();
    if (t == null || !this.ctx.storage.setAlarm) return;
    const cur = await this.ctx.storage.getAlarm();
    const at = Math.max(t, this.now() + 1000);
    if (cur == null || at < cur) await this.ctx.storage.setAlarm(at);
  }

  // Kimlik yalnız Worker'ın koyduğu iç başlıktan gelir (Worker istemci başlıklarını iletmez).
  async linkFetch(req, u) {
    const agent = req.headers.get("X-Nexus-Link-Agent");
    if (!LINK_AGENTS.includes(agent)) return json({ error: "unauthorized" }, 401);
    const r = await this.linkRoute(req, u, agent);
    await this.linkPublish(r.emits);
    if (r.wake) this.wake(r.wake);
    await this.scheduleLinkAlarm();
    return json(r.body, r.status);
  }

  async linkRoute(req, u, agent) {
    const path = u.pathname.slice("/api/link/".length);
    const q = u.searchParams;
    const wait = Math.min(25, Math.max(0, Math.floor(Number(q.get("wait")) || 0)));
    const mismatch = { status: 403, body: { error: "identity_mismatch", message: "Kimlik uyuşmuyor / identity mismatch" } };
    if (req.method === "GET" && path === "whoami") return { status: 200, body: { agent, projects: this.link.allowedList(agent) } };
    if (req.method === "POST" && (path === "send" || path === "claim" || path === "purge")) {
      const text = await req.text();
      if (text.length > 16384) return { status: 413, body: { error: "too_large", message: "Gövde 16 KB üstü / body over 16 KB" } };
      let body = null;
      try { body = JSON.parse(text); } catch { /* geçersiz JSON */ }
      if (path === "send") return this.link.send(body, agent, this.now());
      const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
      if (path === "claim") return b.by !== undefined && b.by !== agent ? mismatch : this.link.claim(b, agent, this.now());
      return this.link.purgeThread(b, agent, this.now());
    }
    if (req.method === "GET" && path === "inbox") {
      if (q.get("for") && q.get("for") !== agent) return mismatch;
      const opts = { project: q.get("project") || undefined, peek: q.get("peek") === "1" };
      let r = this.link.inbox(agent, opts, this.now());
      const end = this.now() + wait * 1000;
      const emits = [...(r.emits || [])];
      while (wait > 0 && r.status === 200 && !r.body.count && this.now() < end) {
        await this.linkPublish(emits.splice(0));
        await this.sleepUntilWake(agent, Math.max(0.05, (end - this.now()) / 1000));
        r = this.link.inbox(agent, opts, this.now());
        emits.push(...(r.emits || []));
      }
      return { ...r, emits };
    }
    if (req.method === "GET" && (path === "status" || path === "thread")) {
      let r = this.link[path](q.get("id"), agent, this.now());
      // /status?wait=N: yanıt gelene (gönderenin kutusuna düşene) kadar uzun yoklama
      const end = this.now() + wait * 1000;
      const emits = [...(r.emits || [])];
      while (path === "status" && wait > 0 && r.status === 200 && !r.body.replies.length && ["queued", "claimed"].includes(r.body.state) && this.now() < end) {
        await this.linkPublish(emits.splice(0));
        await this.sleepUntilWake(agent, Math.max(0.05, (end - this.now()) / 1000));
        r = this.link.status(q.get("id"), agent, this.now());
        emits.push(...(r.emits || []));
      }
      return { ...r, emits };
    }
    return { status: 404, body: { error: "not found" } };
  }

  webSocketMessage(ws, msg) { if (msg === "ping") ws.send("pong"); }
  // 1005/1006 gibi ayrılmış kodlar close() ile gönderilemez; el sıkışmayı 1000 ile tamamla.
  webSocketClose(ws, code) { try { ws.close(code >= 1000 && code <= 4999 && ![1005, 1006, 1015].includes(code) ? code : 1000, "closed"); } catch { /* zaten kapalı */ } }
}
