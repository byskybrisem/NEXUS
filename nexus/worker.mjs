import { normalize, validProject } from "./core/schema.mjs";
import { NexusHub } from "./core/hub.mjs";
import ASSETS from "./dist/assets.mjs";

export { NexusHub };
const VERSION = "4.5.2";
const enc = new TextEncoder();
const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

function equal(a, b) {
  if (!a || !b) return false;
  const x = enc.encode(a), y = enc.encode(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function hmac(key, text) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(text)));
}
async function sha20(text) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(text))).slice(0, 20);
}
// Çerezde ham anahtar yerine türetilmiş oturum belirteci tutulur.
const sessionToken = (env) => hmac(env.VIEW_KEY, "nexus-session-v4");
async function viewer(req, env) {
  if (!env.VIEW_KEY) return false;
  const cookie = (req.headers.get("Cookie") || "").split(";").map((x) => x.trim()).find((x) => x.startsWith("nexus_view="))?.slice(11);
  return equal(cookie, await sessionToken(env));
}
// Yapılandırılmış ajan anahtarları: ≥32 karakter; INGEST/VIEW ve diğer link anahtarlarından farklı olmalı (aksi halde yok sayılır).
const LINK_KEY_VARS = [["claude", "LINK_KEY_CLAUDE"], ["codex", "LINK_KEY_CODEX"], ["chatgpt", "LINK_KEY_CHATGPT"]];
export function linkKeys(env) {
  const c = LINK_KEY_VARS.map(([a, n]) => [a, env[n]]).filter(([, k]) => typeof k === "string" && k.length >= 32);
  return c.filter(([, k], i) => k !== env.INGEST_KEY && k !== env.VIEW_KEY && !c.some(([, k2], j) => j !== i && k2 === k));
}
const hub = (env) => env.HUB.get(env.HUB.idFromName("private"));
const sendEvents = (env, events) => hub(env).fetch(new Request("https://hub/api/events", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(events) }));
const ingestAuthorized = (req, env) => !!env.INGEST_KEY && equal(req.headers.get("Authorization"), "Bearer " + env.INGEST_KEY);
const CSP = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' wss:; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const asset = (name) => ASSETS[name] && new Response(ASSETS[name].body, { headers: { "Content-Type": ASSETS[name].type, "Cache-Control": name === "/sw.js" ? "no-cache" : "public, max-age=300", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", ...(name === "/" ? { "Content-Security-Policy": CSP, "X-Frame-Options": "DENY", "Cache-Control": "no-store" } : {}) } });

// ---- OTLP (Claude Code OpenTelemetry) — yalnız api_request token sayaçları ----
const attr = (list) => Object.fromEntries((list || []).map((a) => [a.key, a.value?.stringValue ?? a.value?.intValue ?? a.value?.doubleValue]));
const int = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n >= 0 ? n : undefined; };
export async function otlpToEvents(body) {
  const out = [];
  for (const rl of body?.resourceLogs || []) {
    const res = attr(rl.resource?.attributes);
    const project = res["nexus.project"];
    if (!validProject(project)) continue;
    for (const sl of rl.scopeLogs || []) for (const rec of sl.logRecords || []) {
      const a = attr(rec.attributes);
      if (!/(^|\.)api_request$/.test(String(a["event.name"] || ""))) continue;
      const requestId = String(a.request_id || "");
      if (!/^req_[A-Za-z0-9]+$/.test(requestId) || !a["session.id"]) continue;
      const at = a["event.timestamp"] || new Date(Number(BigInt(rec.timeUnixNano || 0n) / 1000000n)).toISOString();
      const e = { kind: "telemetry", event: "usage", src: "claude", project, usage_src: "otel", at,
        id: await sha20("otel:" + requestId), usage_key: await sha20("req:" + requestId), session: await sha20(String(a["session.id"])), model: a.model,
        input: int(a.input_tokens), output: int(a.output_tokens), cached: int(a.cache_read_tokens), cache_write: int(a.cache_creation_tokens) };
      for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
      out.push(e);
    }
  }
  return out;
}

// ---- GitHub webhook: yalnız meta veri ----
export async function githubToEvents(type, p, delivery) {
  const project = p?.repository?.name;
  if (!validProject(project)) return [];
  const base = { kind: "github", project, at: new Date().toISOString() };
  const id = (s) => sha20(`gh:${delivery}:${s}`);
  if (type === "pull_request" && p.pull_request) {
    const pr = p.pull_request;
    const event = p.action === "closed" ? (pr.merged ? "pr_merged" : "pr_closed") : p.action === "opened" || p.action === "reopened" ? "pr_opened" : "pr_updated";
    return [{ ...base, id: await id("pr"), event, number: pr.number, state: pr.merged ? "merged" : pr.state, sha: pr.head?.sha }];
  }
  if (type === "check_run" && p.check_run) {
    const c = p.check_run;
    return [{ ...base, id: await id("check"), event: "check", state: c.status, conclusion: c.conclusion || undefined, sha: c.head_sha, name: c.name }];
  }
  if (type === "workflow_run" && p.workflow_run) {
    const w = p.workflow_run;
    return [{ ...base, id: await id("wf"), event: "workflow", state: w.status, conclusion: w.conclusion || undefined, sha: w.head_sha, name: w.name }];
  }
  if (type === "push") return [{ ...base, id: await id("push"), event: "push", sha: p.after }];
  return [];
}

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    const p = u.pathname;
    if (req.method === "GET" && (ASSETS[p] || p === "/")) return asset(p);
    if (p === "/health" && req.method === "GET") return json({ service: "nexus", version: VERSION });

    if (p === "/api/login" && req.method === "POST") {
      if (req.headers.get("Origin") !== u.origin) return json({ error: "origin" }, 403);
      if (Number(req.headers.get("Content-Length") || 0) > 1024) return json({ error: "too large" }, 413);
      const b = await req.json().catch(() => null);
      if (!env.VIEW_KEY || !equal(b?.key, env.VIEW_KEY)) return json({ error: "unauthorized" }, 401);
      const r = json({ ok: true });
      r.headers.set("Set-Cookie", "nexus_view=" + (await sessionToken(env)) + "; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000");
      return r;
    }
    if (p === "/api/logout" && req.method === "POST") {
      if (req.headers.get("Origin") !== u.origin) return json({ error: "origin" }, 403);
      const r = json({ ok: true });
      r.headers.set("Set-Cookie", "nexus_view=; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
      return r;
    }
    if (p === "/api/session" && req.method === "GET") return (await viewer(req, env)) ? json({ ok: true }) : json({ error: "unauthorized" }, 401);

    if (p === "/api/events" && req.method === "POST") {
      if (!ingestAuthorized(req, env)) return json({ error: "unauthorized" }, 401);
      if (Number(req.headers.get("Content-Length") || 0) > 50000) return json({ error: "too large" }, 413);
      const body = await req.text();
      if (body.length > 50000) return json({ error: "too large" }, 413);
      return hub(env).fetch(new Request(req.url, { method: "POST", headers: { "Content-Type": "application/json" }, body }));
    }
    // NEXUS LINK: INGEST Bearer + ajan başına X-Link-Key. Kimlik anahtardan türetilir ve DO'ya
    // yalnız Worker'ın kurduğu iç başlıkla iletilir; istemci başlıkları asla iletilmez. Gövde ≤ 16 KB.
    if (p.startsWith("/api/link/")) {
      if (!ingestAuthorized(req, env)) return json({ error: "unauthorized" }, 401);
      const keys = linkKeys(env);
      if (!keys.length) return json({ error: "link_not_configured" }, 503);
      const given = req.headers.get("X-Link-Key") || "";
      let agent = null;
      for (const [a, k] of keys) if (equal(given, k)) agent = a; // hepsi denenir; erken çıkış yok
      if (!agent) return json({ error: "unauthorized" }, 401);
      const headers = { "X-Nexus-Link-Agent": agent };
      if (req.method === "POST") {
        if (Number(req.headers.get("Content-Length") || 0) > 16384) return json({ error: "too_large" }, 413);
        const body = await req.text();
        if (body.length > 16384) return json({ error: "too_large" }, 413);
        return hub(env).fetch(new Request(req.url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body }));
      }
      if (req.method === "GET") return hub(env).fetch(new Request(req.url, { method: "GET", headers }));
      return json({ error: "method not allowed" }, 405);
    }
    if (p === "/api/graph" && req.method === "POST") {
      if (!ingestAuthorized(req, env)) return json({ error: "unauthorized" }, 401);
      const body = await req.text();
      if (body.length > 1000000) return json({ error: "too large" }, 413);
      return hub(env).fetch(new Request(req.url, { method: "POST", headers: { "Content-Type": "application/json" }, body }));
    }
    if (p === "/api/graph" && req.method === "GET") {
      const bearer = (req.headers.get("Authorization") || "").startsWith("Bearer ") && env.VIEW_KEY && equal(req.headers.get("Authorization").slice(7), env.VIEW_KEY);
      if (!bearer && !(await viewer(req, env))) return json({ error: "unauthorized" }, 401);
      return hub(env).fetch(req);
    }
    if (p === "/v1/logs" && req.method === "POST") {
      if (!ingestAuthorized(req, env)) return json({ error: "unauthorized" }, 401);
      const text = await req.text();
      if (text.length > 400000) return json({ error: "too large" }, 413);
      let events;
      try { events = (await otlpToEvents(JSON.parse(text))).map(normalize).filter(Boolean).slice(0, 50); } catch { return json({ error: "invalid otlp" }, 400); }
      if (!events.length) return json({ partialSuccess: {} });
      await sendEvents(env, events);
      return json({ partialSuccess: {} });
    }
    if (p === "/api/github" && req.method === "POST") {
      const raw = await req.text();
      if (raw.length > 1000000) return json({ error: "too large" }, 413);
      const sig = req.headers.get("X-Hub-Signature-256") || "";
      if (!env.GITHUB_WEBHOOK_SECRET || !equal(sig, "sha256=" + (await hmac(env.GITHUB_WEBHOOK_SECRET, raw)))) return json({ error: "unauthorized" }, 401);
      let events;
      try { events = (await githubToEvents(req.headers.get("X-GitHub-Event"), JSON.parse(raw), req.headers.get("X-GitHub-Delivery") || crypto.randomUUID())).map(normalize).filter(Boolean); } catch { return json({ error: "invalid" }, 400); }
      if (events.length) await sendEvents(env, events);
      return json({ accepted: events.length });
    }

    if (p === "/native" && req.method === "GET" && req.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const protocols = (req.headers.get("Sec-WebSocket-Protocol") || "").split(",").map((v) => v.trim());
      if (!protocols.includes("nexus-v2") || !env.VIEW_KEY || !equal(protocols.find((v) => v.startsWith("auth."))?.slice(5), env.VIEW_KEY)) return json({ error: "unauthorized" }, 401);
      const h = new Headers(req.headers);
      h.set("Sec-WebSocket-Protocol", "nexus-v2");
      return hub(env).fetch(new Request(req, { headers: h }));
    }
    if ((p === "/api/history" || p === "/ws") && req.method === "GET") {
      if (!(await viewer(req, env))) return json({ error: "unauthorized" }, 401);
      if (p === "/ws" && req.headers.get("Origin") !== u.origin) return json({ error: "origin" }, 403);
      return hub(env).fetch(req);
    }
    return json({ error: "not found" }, 404);
  },
};
