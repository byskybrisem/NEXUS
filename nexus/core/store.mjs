// NEXUS depolama mantığı. `sql` yalnızca exec(query, ...params).toArray() sağlayan bir nesnedir
// (Durable Object SQLite veya testlerde node:sqlite adaptörü).
const USAGE_FIELDS = ["input", "output", "cached", "cache_write", "reasoning"];
export const EVENT_WINDOW = 800;
const USAGE_RETENTION = 50000;
const SESSION_RETENTION = 300;

const maxOrKeep = (f) => `${f}=CASE WHEN excluded.${f} IS NULL THEN ${f} WHEN ${f} IS NULL THEN excluded.${f} ELSE MAX(${f},excluded.${f}) END`;

export class NexusStore {
  constructor(sql) {
    this.sql = sql;
    const x = (q, ...p) => sql.exec(q, ...p).toArray();
    this.x = x;
    x("CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,body TEXT NOT NULL)");
    x("CREATE TABLE IF NOT EXISTS usage (key TEXT PRIMARY KEY,project TEXT,src TEXT,session TEXT,model TEXT,source TEXT,input INTEGER,output INTEGER,cached INTEGER,cache_write INTEGER,reasoning INTEGER,at TEXT)");
    // Eski şemalı veritabanları için korumalı sütun ekleme (efor ve istenen model/efor).
    for (const c of ["agent", "agent_name", "effort", "requested_model", "requested_effort"]) {
      try { x(`ALTER TABLE usage ADD COLUMN ${c} TEXT`); } catch (err) { if (!/duplicate column/i.test(String(err?.message || err))) throw err; }
    }
    x("CREATE TABLE IF NOT EXISTS usage_source (session TEXT PRIMARY KEY,source TEXT)");
    x("CREATE TABLE IF NOT EXISTS sessions (session TEXT PRIMARY KEY,project TEXT,src TEXT,model TEXT,started TEXT,ended TEXT,last_seen TEXT,reads INTEGER DEFAULT 0,writes INTEGER DEFAULT 0,tests INTEGER DEFAULT 0,test_failures INTEGER DEFAULT 0,errors INTEGER DEFAULT 0,status TEXT)");
    x("CREATE TABLE IF NOT EXISTS projects (name TEXT PRIMARY KEY,first_seen TEXT,last_seen TEXT,events INTEGER DEFAULT 0)");
    x("CREATE TABLE IF NOT EXISTS kg (project TEXT PRIMARY KEY,hash TEXT,aliases TEXT,updated TEXT,body TEXT)");
    x("CREATE TABLE IF NOT EXISTS kg_seen (path TEXT PRIMARY KEY,project TEXT,kind TEXT,first_seen TEXT)");
    // Indexed oldest-first pruning; persisted counts avoid scanning whole tables on each hook.
    for (const [table, col, key] of [["usage","at","key"],["sessions","last_seen","session"],["kg_seen","first_seen","path"]]) {
      x(`CREATE INDEX IF NOT EXISTS nexus_${table}_retention ON ${table}(${col},${key})`);
    }
    x("CREATE INDEX IF NOT EXISTS nexus_seen_project ON kg_seen(project,first_seen DESC,path)");
    x("CREATE INDEX IF NOT EXISTS nexus_project_recent ON projects(last_seen DESC)");
    x("CREATE TABLE IF NOT EXISTS nexus_counts (name TEXT PRIMARY KEY,n INTEGER NOT NULL)");
    for (const table of ["usage","sessions","kg_seen"]) {
      // Count once when upgrading an existing database, not on every activation.
      if (!x("SELECT n FROM nexus_counts WHERE name=?", table).length) {
        x(`INSERT INTO nexus_counts(name,n) SELECT ?,COUNT(*) FROM ${table}`, table);
      }
      x(`CREATE TRIGGER IF NOT EXISTS nexus_${table}_insert AFTER INSERT ON ${table} BEGIN UPDATE nexus_counts SET n=n+1 WHERE name='${table}'; END`);
      x(`CREATE TRIGGER IF NOT EXISTS nexus_${table}_delete AFTER DELETE ON ${table} BEGIN UPDATE nexus_counts SET n=n-1 WHERE name='${table}'; END`);
    }
    this.cache = null;
    this.rollupCache = null;
  }

  prune(table, col, key, limit) {
    const n = this.x("SELECT n FROM nexus_counts WHERE name=?", table)[0].n;
    if (n > limit) {
      this.x(`DELETE FROM ${table} WHERE ${key} IN (SELECT ${key} FROM ${table} ORDER BY ${col},${key} LIMIT ?)`, n-limit);
      return true;
    }
    return false;
  }

  // ---- kalıcı bilgi ağı ----
  index() {
    if (this.cache) return this.cache;
    const aliases = new Map(), paths = new Set();
    for (const r of this.x("SELECT project,aliases,body FROM kg")) {
      aliases.set(r.project.toLowerCase(), r.project);
      for (const a of JSON.parse(r.aliases || "[]")) aliases.set(a.toLowerCase(), r.project);
      for (const n of JSON.parse(r.body).nodes) paths.add(n.path);
    }
    return (this.cache = { aliases, paths });
  }

  // Proje adı ve yol ön ekini bilinen projenin kanonik yazımına çevirir (fabrikator → FABRIKATOR).
  canon(event) {
    if (!event.project) return event; // link olaylarında proje isteğe bağlı
    const { aliases } = this.index();
    const name = aliases.get(event.project.toLowerCase());
    if (!name || name === event.project) return event;
    const out = { ...event, project: name };
    if (typeof event.path === "string" && event.path.toLowerCase().startsWith(event.project.toLowerCase() + "/")) out.path = name + event.path.slice(event.project.length);
    return out;
  }

  setGraphs({ graphs, complete }) {
    const changed = [], removed = [];
    const known = new Map(this.x("SELECT project,hash FROM kg").map((r) => [r.project, r.hash]));
    for (const g of graphs) {
      if (known.get(g.project) === g.hash) continue;
      const body = JSON.stringify({ nodes: g.nodes, edges: g.edges, x: g.x, truncated: g.truncated });
      this.x("INSERT INTO kg(project,hash,aliases,updated,body) VALUES (?,?,?,?,?) ON CONFLICT(project) DO UPDATE SET hash=excluded.hash,aliases=excluded.aliases,updated=excluded.updated,body=excluded.body",
        g.project, g.hash, JSON.stringify(g.aliases), new Date().toISOString(), body);
      changed.push(g.project);
    }
    if (complete) {
      const keep = new Set(graphs.map((g) => g.project));
      for (const p of known.keys()) if (!keep.has(p)) { this.x("DELETE FROM kg WHERE project=?", p); removed.push(p); }
    }
    if (changed.length || removed.length) {
      this.cache = null;
      const { paths } = this.index();
      for (const r of this.x("SELECT path FROM kg_seen")) if (paths.has(r.path)) this.x("DELETE FROM kg_seen WHERE path=?", r.path);
    }
    return { changed, removed };
  }

  graphs(only) {
    const rows = this.x("SELECT project,hash,aliases,updated,body FROM kg" + (only ? " WHERE project IN (" + only.map(() => "?").join(",") + ")" : ""), ...(only || []));
    const out = rows.map((r) => ({ type: "graph", project: r.project, hash: r.hash, aliases: JSON.parse(r.aliases || "[]"), updated: r.updated, ...JSON.parse(r.body), seen: this.seen(r.project) }));
    if (!only) {
      const have = new Set(rows.map((r) => r.project));
      for (const r of this.x("SELECT DISTINCT project FROM kg_seen")) if (!have.has(r.project)) out.push({ type: "graph", project: r.project, hash: null, aliases: [], updated: null, nodes: [], edges: [], x: [], truncated: 0, seen: this.seen(r.project) });
    }
    return out;
  }

  seen(project) {
    return this.x("SELECT path FROM kg_seen WHERE project=? ORDER BY first_seen DESC LIMIT 1000", project).map((r) => r.path);
  }

  // Grafikte olmayan ama ajanın dokunduğu dosyalar kalıcı kalır (indeks yetişince düşer).
  noteSeen(e) {
    if (!e.path || (e.op !== "read" && e.op !== "write") || this.index().paths.has(e.path)) return;
    const added = this.x("INSERT OR IGNORE INTO kg_seen(path,project,kind,first_seen) VALUES (?,?,?,?) RETURNING path", e.path, e.project, "code", e.at);
    if (added.length) this.prune("kg_seen","first_seen","path",3000);
  }

  history() {
    return this.x("SELECT body FROM events ORDER BY seq DESC LIMIT ?", EVENT_WINDOW).reverse().map((r) => JSON.parse(r.body));
  }

  // Yeni olayları kaydeder; yalnızca ilk kez görülenleri döndürür.
  ingest(events, received = new Date().toISOString()) {
    const fresh = [];
    let usageChanged = false, sessionsChanged = false;
    for (const raw of events) {
      const e = this.canon(raw);
      const event = { ...e, received };
      const row = this.x("INSERT OR IGNORE INTO events(id,body) VALUES (?,?) RETURNING id", e.id, JSON.stringify(event));
      if (!row.length) continue;
      fresh.push(event);
      this.noteSeen(event);
      if (event.kind !== "link") this.touchProject(event); // link olayı proje etkinliği sayılmaz
      if (event.session) { this.touchSession(event); sessionsChanged = true; }
      if (event.event === "usage") usageChanged = this.recordUsage(event) || usageChanged;
    }
    if (fresh.length) {
      this.x("DELETE FROM events WHERE seq <= (SELECT COALESCE(MAX(seq),0)-? FROM events)", EVENT_WINDOW);
      if (usageChanged) {
        this.prune("usage","at","key",USAGE_RETENTION);
        this.rollupCache = null;
      }
      if (sessionsChanged) this.prune("sessions","last_seen","session",SESSION_RETENTION);
    }
    return { fresh, usageChanged };
  }

  touchProject(e) {
    this.x("INSERT INTO projects(name,first_seen,last_seen,events) VALUES (?,?,?,1) ON CONFLICT(name) DO UPDATE SET last_seen=MAX(last_seen,excluded.last_seen),events=events+1", e.project, e.at, e.at);
  }

  touchSession(e) {
    const status = e.event === "session_end" ? (e.status || "completed") : null;
    this.x(
      `INSERT INTO sessions(session,project,src,model,started,ended,last_seen,reads,writes,tests,test_failures,errors,status)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(session) DO UPDATE SET
         model=COALESCE(excluded.model,model),
         started=MIN(started,excluded.started),
         ended=COALESCE(excluded.ended,ended),
         last_seen=MAX(last_seen,excluded.last_seen),
         reads=reads+excluded.reads,writes=writes+excluded.writes,tests=tests+excluded.tests,
         test_failures=test_failures+excluded.test_failures,errors=errors+excluded.errors,
         status=COALESCE(excluded.status,status)`,
      // Oturum modeli yalnız ana ajanın olaylarından: alt ajanın (agent alanlı) modeli oturumun/üst ajanın modelini ezmez.
      e.session, e.project, e.src, e.agent ? null : (e.model ?? null), e.at, e.event === "session_end" ? e.at : null, e.at,
      e.op === "read" ? 1 : 0, e.op === "write" ? 1 : 0, e.event === "test" ? 1 : 0,
      e.event === "test" && e.exit !== 0 ? 1 : 0, e.event === "error" ? 1 : 0, status,
    );
  }

  // Aynı istek (usage_key) yinelenirse alan başına en büyük değer korunur, toplanmaz.
  // Aynı oturum için ilk gelen kaynak (transcript/otel/hook) toplamlara girer; diğerleri hariç tutulur.
  recordUsage(e) {
    const key = e.usage_key || "evt:" + e.id;
    const source = e.usage_src || "hook";
    if (e.session) this.x("INSERT OR IGNORE INTO usage_source(session,source) VALUES (?,?)", e.session, source);
    this.x(
      `INSERT INTO usage(key,project,src,session,model,source,input,output,cached,cache_write,reasoning,at,agent,agent_name,effort,requested_model,requested_effort)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(key) DO UPDATE SET ${USAGE_FIELDS.map(maxOrKeep).join(",")},model=COALESCE(excluded.model,model),at=MAX(at,excluded.at),
         agent=COALESCE(excluded.agent,agent),agent_name=COALESCE(excluded.agent_name,agent_name),effort=COALESCE(excluded.effort,effort),
         requested_model=COALESCE(excluded.requested_model,requested_model),requested_effort=COALESCE(excluded.requested_effort,requested_effort)`,
      key, e.project, e.src, e.session ?? null, e.model ?? null, source,
      ...USAGE_FIELDS.map((k) => (k in e ? e[k] : null)), e.at,
      e.agent ?? null, e.agentName ?? null, e.effort ?? null, e.requestedModel ?? null, e.requestedEffort ?? null,
    );
    return true;
  }

  rollup() {
    if (this.rollupCache) return this.rollupCache;
    const counted = "(u.session IS NULL OR s.source IS NULL OR s.source=u.source)";
    const sums = USAGE_FIELDS.map((f) => `SUM(u.${f}) AS ${f}`).join(",");
    const base = `FROM usage u LEFT JOIN usage_source s ON s.session=u.session WHERE ${counted}`;
    return (this.rollupCache = {
      byModel: this.x(`SELECT u.src,u.model,${sums},COUNT(*) AS requests ${base} GROUP BY u.src,u.model`),
      bySession: this.x(`SELECT u.session,u.project,u.src,u.model,${sums},COUNT(*) AS requests ${base} AND u.session IS NOT NULL GROUP BY u.session,u.model`),
      // Alt ajan başına: istenen (meta.json) ve gerçek (kendi transcript'i) model/efor ayrı; üst ajan modeli çocuğa yazılmaz.
      byAgent: this.x(`SELECT u.session,u.project,u.src,u.agent,MAX(u.agent_name) AS agent_name,MAX(u.requested_model) AS requested_model,MAX(u.requested_effort) AS requested_effort,
        GROUP_CONCAT(DISTINCT u.model) AS models,GROUP_CONCAT(DISTINCT u.effort) AS efforts,${sums},COUNT(*) AS requests ${base} AND u.agent IS NOT NULL GROUP BY u.session,u.agent`),
      excluded: this.x(`SELECT COUNT(*) AS n FROM usage u JOIN usage_source s ON s.session=u.session WHERE s.source<>u.source`)[0].n,
    });
  }

  sessions() {
    return this.x("SELECT * FROM sessions ORDER BY last_seen DESC LIMIT 100");
  }

  projects() {
    return this.x("SELECT * FROM projects ORDER BY last_seen DESC LIMIT 100");
  }

  snapshot(now = new Date().toISOString()) {
    return { type: "snapshot", events: this.history(), rollup: this.rollup(), sessions: this.sessions(), projects: this.projects(), server_time: now };
  }
}
