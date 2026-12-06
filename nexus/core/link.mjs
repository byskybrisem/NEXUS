// NEXUS LINK: Claude ↔ Codex posta kutusu mantığı (saf, eşzamanlı). `sql` NexusStore ile aynı arayüzdür.
// Protokol fikirleri Oryntai/AgentLink (MIT) projesinden uyarlanmıştır; kod kopyalanmadı.
// Kimlik Worker'da doğrulanır; burada `agent` parametresi güvenilir kabul edilir (yalnız Hub çağırır).
import { LINK_AGENTS } from "./schema.mjs";

export const LINK_THREAD_MAX = 8;       // iş parçacığı başına en çok ileti
export const LINK_BODY_MAX = 6000;      // kısa özetler için gövde sınırı
export const LINK_RATE_MAX = 20;        // gönderen başına 60 sn'de en çok ileti
export const LINK_RATE_WINDOW_MS = 60000;
export const LINK_INBOX_MAX = 50;       // alıcı+proje başına açık (queued+claimed) ileti
export const LINK_RETENTION_MS = 7 * 86400000;      // meta veri: son etkinlikten 7 gün
export const LINK_BODY_HARD_MS = 72 * 3600000;      // gövde: oluşturmadan en geç 72 saat
export const LINK_BODY_TERMINAL_MS = 24 * 3600000;  // gövde: bitiş durumundan 24 saat sonra
export const LINK_TTL_DEFAULT = 86400, LINK_TTL_MIN = 60, LINK_TTL_MAX = 259200;
export const LINK_TYPES = ["ask", "task", "review", "reply", "notify", "cancel", "done"];
const EXPECTS = new Set(["ask", "task", "review"]);
const FETCH_TERMINAL = new Set(["reply", "notify", "done"]); // alıcı alınca 24 saat sayacı başlar
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const COLS = "id,thread,from_a,to_a,type,body,reply_to,project,expects,state,created,updated,deadline";

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export async function sha20(text) {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).slice(0, 20);
}

// Eşzamanlı SHA-256 (yinelenen-id denetimi için içerik özeti; gövde saklanmasa da çalışır).
const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
export function sha256hex(text) {
  const data = new TextEncoder().encode(text);
  const n = data.length, total = ((n + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(total);
  buf.set(data); buf[n] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 8, Math.floor((n * 8) / 4294967296)); dv.setUint32(total - 4, (n * 8) >>> 0);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Array(64);
  const rr = (x, k) => (x >>> k) | (x << (32 - k));
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0; h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
  }
  return h.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}

// ---- Sır süzgeci: kimlik bilgisi benzeri gövde reddedilir (422 secret_detected) ----
const SECRET_RE = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bsk-[A-Za-z0-9_-]{16,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /github_pat_[A-Za-z0-9_]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/, /\bxox[baprs]-[A-Za-z0-9-]{10,}/, /Bearer\s+[A-Za-z0-9._~+/-]{20,}/, /\b[0-9a-f]{48}\b/,
];
export function secretIn(body, exact = []) {
  if (typeof body !== "string") return false;
  return SECRET_RE.some((r) => r.test(body)) || exact.some((v) => typeof v === "string" && v.length >= 8 && body.includes(v));
}

// LINK_PROJECTS: {"claude":["AI-BRAIN"],"codex":"*"}. Yok/geçersiz → null (her geçerli proje serbest).
// Geçerli ama ajan listede yoksa o ajan hiçbir projeye erişemez (kapalı başarısızlık).
export function parseLinkProjects(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const o = JSON.parse(raw);
    if (!o || typeof o !== "object" || Array.isArray(o)) return null;
    const m = new Map();
    for (const [a, v] of Object.entries(o)) {
      const agent = a.toLowerCase();
      if (!LINK_AGENTS.includes(agent)) return null;
      if (v === "*") m.set(agent, "*");
      else if (Array.isArray(v) && v.every((s) => typeof s === "string")) m.set(agent, v);
      else return null;
    }
    return m;
  } catch { return null; }
}

const fail = (status, error, message) => ({ status, body: { error, message } });
const iso = (ms) => new Date(ms).toISOString();
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

export class LinkBox {
  constructor(sql, validProject, cfg = {}) {
    this.x = (q, ...p) => sql.exec(q, ...p).toArray();
    this.validProject = validProject;
    this.projects = cfg.projects || null;
    this.secrets = cfg.secrets || (() => []);
    this.x("CREATE TABLE IF NOT EXISTS link_msgs (id TEXT PRIMARY KEY,thread TEXT NOT NULL,from_a TEXT NOT NULL,to_a TEXT NOT NULL,type TEXT NOT NULL,body TEXT,reply_to TEXT,project TEXT NOT NULL,expects INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,deadline INTEGER NOT NULL,purge_at INTEGER NOT NULL,sig TEXT NOT NULL)");
    this.x("CREATE INDEX IF NOT EXISTS link_to ON link_msgs(to_a,project,state)");
    this.x("CREATE INDEX IF NOT EXISTS link_thread ON link_msgs(thread)");
    this.x("CREATE INDEX IF NOT EXISTS link_reply ON link_msgs(reply_to)");
  }

  allowed(agent, project) {
    if (!this.projects) return true;
    const l = this.projects.get(agent);
    return l === "*" || (Array.isArray(l) && l.some((p) => same(p, project)));
  }

  // whoami: izinli projeler ("*" = hepsi)
  allowedList(agent) {
    if (!this.projects) return "*";
    const l = this.projects.get(agent);
    return l === "*" ? "*" : Array.isArray(l) ? [...l] : [];
  }

  get(id) { return this.x(`SELECT ${COLS},purge_at,sig FROM link_msgs WHERE id=?`, id)[0]; }

  // Gövde temizliği (body=NULL) ve 7 günü dolan iş parçacıklarının meta verisinin silinmesi.
  purge(now) {
    this.x("UPDATE link_msgs SET body=NULL WHERE body IS NOT NULL AND purge_at<=?", now);
    this.x("DELETE FROM link_msgs WHERE thread IN (SELECT thread FROM link_msgs GROUP BY thread HAVING MAX(updated)<=?)", now - LINK_RETENTION_MS);
  }

  // Bir sonraki temizlik zamanı (ms) ya da null (tabloda iş kalmadıysa).
  nextPurgeAt() {
    const a = this.x("SELECT MIN(purge_at) AS t FROM link_msgs WHERE body IS NOT NULL")[0]?.t;
    const b = this.x("SELECT MIN(m) AS t FROM (SELECT MAX(updated) AS m FROM link_msgs GROUP BY thread)")[0]?.t;
    const c = [a, b == null ? null : b + LINK_RETENTION_MS].filter((v) => v != null);
    return c.length ? Math.min(...c) : null;
  }

  // Süresi dolanları işaretler; her biri için tek seferlik "expire" olayı döndürür (en çok 20).
  sweep(now) {
    const rows = this.x("UPDATE link_msgs SET state='expired' WHERE state IN ('queued','claimed') AND deadline<? RETURNING id,thread,from_a,to_a,project", now);
    return rows.slice(0, 20).map((r) => ({ action: "expire", id: r.id, src: r.from_a, to: r.to_a, thread: r.thread, project: r.project, at: now }));
  }

  begin(now) { this.purge(now); return this.sweep(now); }

  // Alıcı yanıt/bildirim/done gövdesini aldı: 24 saat sonra silinir.
  markFetched(rows, agent, now) {
    for (const r of rows) if (r.to_a === agent && FETCH_TERMINAL.has(r.type)) this.x("UPDATE link_msgs SET purge_at=MIN(purge_at,?) WHERE id=?", now + LINK_BODY_TERMINAL_MS, r.id);
  }

  view(r, withBody = true) {
    const o = { id: r.id, type: r.type, from: r.from_a, to: r.to_a, thread: r.thread, state: r.state, expects_reply: !!r.expects, at: iso(r.created), deadline: iso(r.deadline), authority: "none" };
    if (r.reply_to) o.reply_to = r.reply_to;
    if (r.project) o.project = r.project;
    if (withBody) { o.body = r.body; if (r.body === null) o.purged = true; }
    return o;
  }

  parse(x) {
    if (!x || typeof x !== "object" || Array.isArray(x)) return fail(400, "bad_request", "Geçersiz gövde / invalid body");
    const bad = (m) => fail(400, "bad_request", m);
    if (typeof x.id !== "string" || !ID.test(x.id)) return bad("id: 8-64 harf/rakam/_- / invalid id");
    if (!LINK_AGENTS.includes(x.from) || !LINK_AGENTS.includes(x.to) || x.from === x.to) return bad("from/to: claude|codex|chatgpt, farklı olmalı / must differ");
    if (!LINK_TYPES.includes(x.type)) return bad("type geçersiz / invalid type");
    if (x.body !== undefined && typeof x.body !== "string") return bad("body metin olmalı / body must be string");
    const body = x.body ?? "";
    if (x.type !== "cancel" && (body.length < 1 || body.length > LINK_BODY_MAX)) return bad(`body 1..${LINK_BODY_MAX} karakter / body length`);
    if (x.type === "cancel" && body.length > LINK_BODY_MAX) return bad("body çok uzun / too long");
    if (x.thread !== undefined && (typeof x.thread !== "string" || !ID.test(x.thread))) return bad("thread geçersiz / invalid thread");
    if (x.reply_to !== undefined && (typeof x.reply_to !== "string" || !ID.test(x.reply_to))) return bad("reply_to geçersiz / invalid reply_to");
    if ((x.type === "reply" || x.type === "cancel") !== (x.reply_to !== undefined)) return bad("reply_to yalnız reply/cancel için ve zorunlu / reply_to only for reply|cancel");
    if (x.project !== undefined && !this.validProject(x.project)) return bad("project geçersiz / invalid project");
    if (x.expects_reply !== undefined && typeof x.expects_reply !== "boolean") return bad("expects_reply boolean olmalı");
    if (x.expects_reply === true && ["notify", "done", "cancel"].includes(x.type)) return bad(`${x.type} yanıt beklemez / never expects reply`);
    if (x.ttl_s !== undefined && !Number.isFinite(x.ttl_s)) return bad("ttl_s sayı olmalı");
    const ttl = Math.min(LINK_TTL_MAX, Math.max(LINK_TTL_MIN, Math.floor(x.ttl_s ?? LINK_TTL_DEFAULT)));
    const expects = EXPECTS.has(x.type) || (x.type === "reply" && x.expects_reply === true) ? 1 : 0;
    // İçerik özeti: gövde silinse de aynı id için yineleme/çakışma ayırt edilir.
    const sig = sha256hex(JSON.stringify([x.from, x.to, x.type, body, x.thread ?? null, x.reply_to ?? null, x.project ?? null, x.expects_reply ?? null]));
    return { m: { id: x.id, from: x.from, to: x.to, type: x.type, body, thread: x.thread, reply_to: x.reply_to, project: x.project, expects, ttl, sig } };
  }

  // `agent` doğrulanmış gönderen. Dönüş: {status, body, emits, wake?}
  send(input, agent, now = Date.now()) {
    const emits = this.begin(now);
    const out = (r) => ({ ...r, emits: [...emits, ...(r.emits || [])] });
    if (!input || typeof input !== "object" || Array.isArray(input)) return out(this.parse(input));
    if (input.from !== undefined && input.from !== agent) return out(fail(403, "identity_mismatch", "from doğrulanmış kimlikle uyuşmuyor / from differs from authenticated agent"));
    const p = this.parse({ ...input, from: agent });
    if (!p.m) return out(p);
    const m = p.m;
    if (secretIn(m.body, this.secrets())) return out(fail(422, "secret_detected", "Gövde sır/anahtar benzeri içerik taşıyor / credential-like content rejected"));
    const dup = this.get(m.id);
    if (dup) {
      if (dup.from_a !== agent || dup.sig !== m.sig) return out(fail(409, "id_conflict", "Aynı id farklı içerik / same id, different content"));
      return out({ status: 200, body: { ok: true, duplicate: true, id: dup.id, thread: dup.thread, state: dup.state } });
    }
    if (this.x("SELECT COUNT(*) AS n FROM link_msgs WHERE from_a=? AND created>?", m.from, now - LINK_RATE_WINDOW_MS)[0].n >= LINK_RATE_MAX) {
      return out(fail(429, "rate_limited", "Hız sınırı: 20 ileti/60 sn / rate limit"));
    }
    let target = null, thread = m.thread;
    if (m.reply_to) {
      target = this.get(m.reply_to);
      if (!target || (target.from_a !== agent && target.to_a !== agent)) return out(fail(404, "unknown_reply_to", "reply_to bulunamadı / not found"));
      if (m.type === "reply") {
        if (target.to_a !== m.from || target.from_a !== m.to) return out(fail(409, "not_addressee", "İleti size yönelik değil / not addressed to sender"));
        if (!target.expects) return out(fail(409, "no_reply_expected", "Yanıt beklenmiyor / no reply expected"));
        if (target.state === "answered") return out(fail(409, "already_answered", "Zaten yanıtlandı / already answered"));
        if (target.state === "cancelled" || target.state === "expired") return out(fail(409, target.state, `İleti ${target.state} / message ${target.state}`));
      } else if (target.from_a !== m.from || target.to_a !== m.to) {
        return out(fail(409, "not_sender", "Yalnız gönderen iptal eder / only sender may cancel"));
      }
      if (thread && thread !== target.thread) return out(fail(400, "thread_mismatch", "thread reply_to ile uyuşmuyor"));
      thread = target.thread;
    }
    thread ||= m.id;
    // Proje bağı ve katılımcı denetimi: iş parçacığı ilk iletinin projesine bağlıdır.
    const tr = this.x("SELECT project,from_a,to_a FROM link_msgs WHERE thread=? ORDER BY created,rowid", thread);
    let project;
    if (tr.length) {
      if (!tr.some((r) => r.from_a === agent || r.to_a === agent)) return out(fail(404, "not_found", "İş parçacığı yok / not found"));
      project = tr[0].project;
      if (m.project !== undefined && !same(m.project, project)) return out(fail(409, "project_mismatch", "İş parçacığı başka projeye bağlı / thread bound to another project"));
    } else {
      if (m.type === "done") return out(fail(404, "not_found", "İş parçacığı yok / not found"));
      if (m.project === undefined) return out(fail(400, "bad_request", "project zorunlu (yeni iş parçacığı) / project required"));
      project = m.project;
    }
    if (!this.allowed(agent, project) || !this.allowed(m.to, project)) return out(fail(403, "project_forbidden", "Proje bu ajanlar için izinli değil / project not allowed"));
    if (this.x("SELECT 1 FROM link_msgs WHERE thread=? AND type='done' LIMIT 1", thread).length) return out(fail(409, "thread_closed", "İş parçacığı kapalı / thread closed"));
    if (m.type === "cancel") {
      if (target.state !== "queued") {
        return out({ status: 409, body: { error: target.state === "cancelled" ? "already_cancelled" : "not_queued", message: "İptal edilemez: ileti " + target.state + " / cannot cancel", state: target.state } });
      }
    } else if (m.type !== "done") {
      const count = this.x("SELECT COUNT(*) AS n FROM link_msgs WHERE thread=? AND type<>'cancel'", thread)[0].n;
      // Yanıt bekleyen ileti için yanıta da yer kalmalı (iki slot).
      if (count >= LINK_THREAD_MAX || (m.expects && count + 2 > LINK_THREAD_MAX)) return out(fail(429, "thread_budget", `İş parçacığı bütçesi (${LINK_THREAD_MAX}) doldu; yalnız done/cancel / thread budget exhausted`));
      if (this.x("SELECT COUNT(*) AS n FROM link_msgs WHERE to_a=? AND project=? COLLATE NOCASE AND state IN ('queued','claimed')", m.to, project)[0].n >= LINK_INBOX_MAX) return out(fail(429, "inbox_full", "Alıcı kutusu (proje) dolu / inbox full"));
    }
    const state = m.type === "cancel" ? "closed" : "queued";
    const deadline = now + m.ttl * 1000;
    const purgeAt = m.type === "cancel" ? now : Math.min(now + LINK_BODY_HARD_MS, deadline + LINK_BODY_TERMINAL_MS);
    this.x("INSERT INTO link_msgs(id,thread,from_a,to_a,type,body,reply_to,project,expects,state,created,updated,deadline,purge_at,sig) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      m.id, thread, m.from, m.to, m.type, m.body, m.reply_to ?? null, project, m.expects, state, now, now, deadline, purgeAt, m.sig);
    const em = { action: m.type, id: m.id, src: m.from, to: m.to, thread, project, at: now };
    const term = now + LINK_BODY_TERMINAL_MS;
    if (m.type === "reply") this.x("UPDATE link_msgs SET state='answered',updated=?,purge_at=MIN(purge_at,?) WHERE id=?", now, term, m.reply_to);
    if (m.type === "cancel") this.x("UPDATE link_msgs SET state='cancelled',updated=?,purge_at=MIN(purge_at,?) WHERE id=?", now, term, m.reply_to);
    if (m.type === "done") this.x("UPDATE link_msgs SET purge_at=MIN(purge_at,?),updated=? WHERE thread=?", term, now, thread);
    const body = { ok: true, duplicate: false, id: m.id, thread, project, state, deadline: iso(deadline) };
    if (m.type === "cancel") { body.cancelled = m.reply_to; body.target_state = "cancelled"; em.id = m.reply_to; }
    return out({ status: 200, body, emits: [em], wake: m.type === "cancel" ? undefined : m.to });
  }

  // Tam gövde için project zorunlu; peek + projesiz yalnız proje başına sayım.
  inbox(agent, { project, peek = false } = {}, now = Date.now()) {
    const emits = this.begin(now);
    if (project !== undefined && project !== null && project !== "" && !this.validProject(project)) return { ...fail(400, "bad_request", "project geçersiz"), emits };
    if (!project && !peek) return { ...fail(400, "project_required", "project zorunlu / project required"), emits };
    if (project && !this.allowed(agent, project)) return { ...fail(403, "project_forbidden", "Proje izinli değil / project not allowed"), emits };
    const base = "FROM link_msgs WHERE to_a=? AND state='queued' AND deadline>=?";
    if (!project) {
      const counts = {};
      let count = 0;
      for (const r of this.x(`SELECT project,COUNT(*) AS n ${base} GROUP BY project COLLATE NOCASE`, agent, now)) {
        if (!this.allowed(agent, r.project)) continue;
        counts[r.project] = r.n; count += r.n;
      }
      return { status: 200, body: { count, counts }, emits };
    }
    const rows = this.x(`SELECT ${COLS} ${base} AND project=? COLLATE NOCASE ORDER BY created,rowid LIMIT 20`, agent, now, project);
    if (peek) return { status: 200, body: { count: rows.length, items: rows.map((r) => ({ id: r.id, type: r.type, from: r.from_a, thread: r.thread, project: r.project, at: iso(r.created), authority: "none" })) }, emits };
    this.markFetched(rows, agent, now);
    return { status: 200, body: { count: rows.length, items: rows.map((r) => this.view(r)) }, emits };
  }

  claim({ id } = {}, agent, now = Date.now()) {
    const emits = this.begin(now);
    if (typeof id !== "string" || !ID.test(id)) return { ...fail(400, "bad_request", "id geçersiz"), emits };
    const r = this.get(id);
    if (!r || (r.from_a !== agent && r.to_a !== agent)) return { ...fail(404, "not_found", "İleti yok / not found"), emits };
    if (r.to_a !== agent) return { ...fail(409, "not_addressee", "Yalnız alıcı alabilir / only addressee"), emits };
    if (r.state !== "queued") return { status: 409, body: { error: "not_queued", message: "İleti kuyrukta değil / not queued", state: r.state }, emits };
    this.x("UPDATE link_msgs SET state='claimed',updated=? WHERE id=?", now, id);
    return { status: 200, body: { ok: true, id, state: "claimed", thread: r.thread }, emits: [...emits, { action: "claim", id, src: agent, to: r.from_a, thread: r.thread, project: r.project, at: now }] };
  }

  status(id, agent, now = Date.now()) {
    const emits = this.begin(now);
    if (typeof id !== "string" || !ID.test(id)) return { ...fail(400, "bad_request", "id geçersiz"), emits };
    const r = this.get(id);
    if (!r || (r.from_a !== agent && r.to_a !== agent)) return { ...fail(404, "not_found", "İleti yok / not found"), emits };
    const rows = this.x(`SELECT ${COLS} FROM link_msgs WHERE reply_to=? AND type='reply' AND (from_a=? OR to_a=?) ORDER BY created,rowid`, id, agent, agent);
    this.markFetched(rows, agent, now);
    return { status: 200, body: { ...this.view(r, false), replies: rows.map((q) => this.view(q)) }, emits };
  }

  thread(id, agent, now = Date.now()) {
    const emits = this.begin(now);
    if (typeof id !== "string" || !ID.test(id)) return { ...fail(400, "bad_request", "thread geçersiz"), emits };
    const rows = this.x(`SELECT ${COLS} FROM link_msgs WHERE thread=? AND (from_a=? OR to_a=?) ORDER BY created,rowid LIMIT 50`, id, agent, agent);
    if (!rows.length) return { ...fail(404, "not_found", "İş parçacığı yok / not found"), emits };
    this.markFetched(rows, agent, now);
    const closed = this.x("SELECT 1 FROM link_msgs WHERE thread=? AND type='done' LIMIT 1", id).length > 0;
    return { status: 200, body: { thread: id, closed, items: rows.map((r) => this.view(r)) }, emits };
  }

  // Katılımcı iş parçacığının tüm gövdelerini hemen siler (meta veri kalır).
  purgeThread({ thread } = {}, agent, now = Date.now()) {
    const emits = this.begin(now);
    if (typeof thread !== "string" || !ID.test(thread)) return { ...fail(400, "bad_request", "thread geçersiz"), emits };
    const rows = this.x("SELECT from_a,to_a,project FROM link_msgs WHERE thread=? AND (from_a=? OR to_a=?) ORDER BY created,rowid", thread, agent, agent);
    if (!rows.length) return { ...fail(404, "not_found", "İş parçacığı yok / not found"), emits };
    const n = this.x("UPDATE link_msgs SET body=NULL WHERE thread=? AND body IS NOT NULL RETURNING id", thread).length;
    const r = rows[0];
    return { status: 200, body: { ok: true, thread, purged: n }, emits: [...emits, { action: "purge", id: thread + ":" + now, src: agent, to: r.from_a === agent ? r.to_a : r.from_a, thread, project: r.project, at: now }] };
  }
}

// Animasyon olayı: yalnız meta veri, asla gövde.
export async function linkEvent(e) {
  const ev = { kind: "link", id: await sha20(`link:${e.id}:${e.action}`), src: e.src, to: e.to, event: "link_" + e.action, thread: await sha20(e.thread), at: iso(e.at) };
  if (e.project) ev.project = e.project;
  return ev;
}
