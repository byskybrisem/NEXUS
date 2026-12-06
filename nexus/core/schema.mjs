// NEXUS olay şeması: Worker ve testler ortak kullanır. Yalnız allowlist'teki alanlar kabul edilir.
export const BLOCKED_PROJECTS = new Set(["olvex"]); // kullanıcı kararı: kapsam dışı
export const SOURCES = ["codex", "claude", "claude-code", "chatgpt"];
export const TELEMETRY_EVENTS = [
  "session_start", "session_end", "turn_start", "turn_end", "agent_start", "agent_end",
  "model_start", "model_end", "tool_start", "tool_end", "plan", "usage", "test", "error",
];
export const GITHUB_EVENTS = ["pr_opened", "pr_closed", "pr_merged", "pr_updated", "check", "workflow", "push"];
export const TOOLS = ["Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "Bash", "apply_patch", "Glob", "Grep",
  "Agent", "Task", "TodoWrite", "update_plan", "TaskCreate", "TaskUpdate"];
export const RUNNERS = ["pytest", "unittest", "jest", "vitest", "node:test", "cargo", "go", "npm", "mocha", "tsc", "eslint"];
export const ERROR_CLASSES = ["tool_failed", "test_failed", "nonzero_exit", "interrupted"];
export const AGENT_NAMES = ["general-purpose", "Explore", "Plan", "default", "worker", "explorer", "claude-code-guide", "statusline-setup", "web-fetch"];
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const REQUESTED_ALIASES = ["sonnet", "opus", "haiku", "fable", "inherit"];
export const CUSTOM_AGENT = /^[a-z][a-z0-9_-]{0,39}$/; // özel alt ajan türleri (ör. uygulayici)
export const USAGE_SOURCES = ["transcript", "hook", "otel"];
const COUNT_FIELDS = ["input", "output", "cached", "cache_write", "reasoning", "duration_ms", "done", "total", "passed", "failed", "skipped"];
const PRIVATE_PART = /(?:^|[._-])(?:env|secret[s]?|credentials?|password|tokens?|private[_-]?key)(?:[._-]|$)/i;
const PRIVATE_EXT = /\.(pem|key|p12|pfx|jks|crt|cer|keystore)$/i;

export const validId = (v) => typeof v === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(v);
export const validProject = (v) =>
  typeof v === "string" && /^[A-Za-z0-9._-]{1,60}$/.test(v) && !v.startsWith(".") && !BLOCKED_PROJECTS.has(v.toLowerCase());
const validTime = (v) => typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v));
export const isPrivatePath = (path) => path.split("/").some((p) => !p || p.startsWith(".") || PRIVATE_PART.test(p)) || PRIVATE_EXT.test(path);

function identity(event, x) {
  for (const key of ["session", "turn", "agent", "request"]) {
    if (typeof x[key] === "string" && /^[a-f0-9]{20}$/.test(x[key])) event[key] = x[key];
  }
  if (typeof x.model === "string" && /^(gpt-[a-z0-9.-]+|o[134](-[a-z0-9.-]+)?|claude-[a-z0-9.-]+|codex-[a-z0-9.-]+)$/.test(x.model) && x.model.length <= 100) event.model = x.model;
  if (typeof x.agentName === "string" && (AGENT_NAMES.includes(x.agentName) || CUSTOM_AGENT.test(x.agentName))) event.agentName = x.agentName;
  // Gerçek (ajanın kendi transcript'inden) efor ile İSTENEN model/efor ayrı alanlardır; biri diğerinin yerine geçmez.
  if (EFFORTS.includes(x.effort)) event.effort = x.effort;
  if (EFFORTS.includes(x.requestedEffort)) event.requestedEffort = x.requestedEffort;
  if (typeof x.requestedModel === "string" && (REQUESTED_ALIASES.includes(x.requestedModel) || (/^claude-[a-z0-9.-]+$/.test(x.requestedModel) && x.requestedModel.length <= 100))) event.requestedModel = x.requestedModel;
  if (TOOLS.includes(x.tool)) event.tool = x.tool;
}

function normalizeFile(x) {
  const { id, src, op, path, at } = x;
  if (!validId(id) || !SOURCES.includes(src) || !["read", "write"].includes(op) || typeof path !== "string" || path.length > 240 ||
      !/^[\p{L}\p{N}_. /@()+-]+$/u.test(path) || !validTime(at)) return null;
  const [project, ...parts] = path.split("/");
  if (!validProject(project) || !parts.length || isPrivatePath(path)) return null;
  if (x.project !== undefined && x.project !== project) return null;
  const event = { id, src, op, path, project, at: new Date(at).toISOString() };
  if (!x.session && !path.endsWith(".md")) return null;
  identity(event, x);
  return event;
}

// Defense in depth: only bounded labels, never arbitrary prompt or tool payload.
function safeTaskLabel(v) {
  if (typeof v !== "string" || v.length < 1 || v.length > 96 || !/^[\p{L}\p{N}_ .,+()/\-]+$/u.test(v)) return null;
  if (/(secret|password|credential|bearer|api[ _-]?key|ingest[ _-]?key|view[ _-]?key|token|parola|şifre|gizli|anahtar|sk-|ghp_|https?\b|[a-z0-9_-]{24,}|\d{8,})/i.test(v)) return null;
  return v;
}

function normalizeTelemetry(x) {
  if (!validId(x.id) || !SOURCES.includes(x.src) || !validProject(x.project) || !TELEMETRY_EVENTS.includes(x.event) || !validTime(x.at)) return null;
  const e = { id: x.id, kind: "telemetry", src: x.src, project: x.project, event: x.event, at: new Date(x.at).toISOString() };
  identity(e, x);
  if (["completed", "failed", "cancelled", "success", "unknown"].includes(x.status)) e.status = x.status;
  for (const k of COUNT_FIELDS) if (Number.isSafeInteger(x[k]) && x[k] >= 0) e[k] = x[k];
  if (e.event === "plan" && (!Number.isInteger(e.done) || !Number.isInteger(e.total) || e.done > e.total || e.total > 1000)) return null;
  if (e.event === "turn_start") {
    const title = safeTaskLabel(x.title);
    if (title) e.title = title;
  }
  if (e.event === "plan" && Array.isArray(x.steps)) {
    const steps = x.steps.slice(0, 20).flatMap((s) => {
      const title = safeTaskLabel(s?.title);
      return title && ["pending", "in_progress", "completed"].includes(s?.status) ? [{ title, status: s.status }] : [];
    });
    if (steps.length) e.steps = steps;
  }
  if (e.event === "usage") {
    if (!["input", "output", "cached", "cache_write", "reasoning"].some((k) => k in e)) return null;
    if (typeof x.usage_key === "string" && /^[a-f0-9]{20}$/.test(x.usage_key)) e.usage_key = x.usage_key;
    e.usage_src = USAGE_SOURCES.includes(x.usage_src) ? x.usage_src : "hook";
  }
  if (e.event === "test") {
    if (!RUNNERS.includes(x.runner) || !Number.isInteger(x.exit) || x.exit < -255 || x.exit > 255) return null;
    e.runner = x.runner;
    e.exit = x.exit;
  }
  if (e.event === "error") {
    if (!ERROR_CLASSES.includes(x.errclass)) return null;
    e.errclass = x.errclass;
  }
  return e;
}

function normalizeGithub(x) {
  if (!validId(x.id) || !validProject(x.project) || !GITHUB_EVENTS.includes(x.event) || !validTime(x.at)) return null;
  const e = { id: x.id, kind: "github", src: "github", project: x.project, event: x.event, at: new Date(x.at).toISOString() };
  if (Number.isSafeInteger(x.number) && x.number > 0) e.number = x.number;
  if (["open", "closed", "merged", "queued", "in_progress", "completed", "pending"].includes(x.state)) e.state = x.state;
  if (["success", "failure", "cancelled", "skipped", "timed_out", "neutral", "action_required", "stale"].includes(x.conclusion)) e.conclusion = x.conclusion;
  if (typeof x.sha === "string" && /^[a-f0-9]{7,40}$/.test(x.sha)) e.sha = x.sha.slice(0, 12);
  if (typeof x.name === "string" && /^[\p{L}\p{N}_. /:()+-]{1,80}$/u.test(x.name)) e.name = x.name;
  return e;
}

// ---- NEXUS LINK olayları: yalnız Hub'ın iç yolu üretir (internal === true); gövde/ek alan reddedilir ----
export const LINK_AGENTS = ["claude", "codex", "chatgpt"];
export const LINK_EVENTS = ["link_ask", "link_task", "link_review", "link_reply", "link_notify", "link_cancel", "link_done", "link_claim", "link_expire", "link_purge"];
const LINK_FIELDS = new Set(["kind", "id", "src", "to", "event", "thread", "project", "at"]);

export function normalizeLink(x) {
  if (!x || typeof x !== "object" || Object.keys(x).some((k) => !LINK_FIELDS.has(k))) return null;
  if (x.kind !== "link" || !validId(x.id) || !LINK_AGENTS.includes(x.src) || !LINK_AGENTS.includes(x.to) || x.src === x.to) return null;
  if (!LINK_EVENTS.includes(x.event) || typeof x.thread !== "string" || !/^[a-f0-9]{20}$/.test(x.thread) || !validTime(x.at)) return null;
  const e = { id: x.id, kind: "link", src: x.src, to: x.to, event: x.event, thread: x.thread, at: new Date(x.at).toISOString() };
  if (x.project !== undefined) { if (!validProject(x.project)) return null; e.project = x.project; }
  return e;
}

// `internal` yalnız Hub'ın link yolundan true gelir; /api/events için link olayı her zaman reddedilir.
export function normalize(x, internal = false) {
  if (!x || typeof x !== "object") return null;
  if (x.kind === "link") return internal === true ? normalizeLink(x) : null;
  if (x.kind === "telemetry") return normalizeTelemetry(x);
  if (x.kind === "github") return normalizeGithub(x);
  return normalizeFile(x);
}

// ---- Kalıcı bilgi ağı (graph_sync.py → /api/graph) ----
export const GRAPH_KINDS = ["code", "note"];
export const GRAPH_LIMITS = { nodes: 4000, edges: 20000, cross: 4000, graphs: 40, body: 950000 };
const GRAPH_PATH = /^[\p{L}\p{N}_./@()+ -]{1,200}$/u;
const blockedSegment = (path) => path.split("/").some((s) => BLOCKED_PROJECTS.has(s.toLowerCase()) || s.toLowerCase().startsWith("olvex"));
export const validGraphPath = (p) =>
  typeof p === "string" && GRAPH_PATH.test(p) && !p.startsWith("/") && !p.split("/").includes("..") && !isPrivatePath(p) && !blockedSegment(p) &&
  validProject(p.split("/")[0]) && p.includes("/");
const flag = (v) => (v === 1 ? 1 : 0);

export function normalizeGraph(x) {
  if (!x || typeof x !== "object" || !validProject(x.project)) return null;
  const nodes = [];
  const seen = new Set();
  if (!Array.isArray(x.nodes) || x.nodes.length > GRAPH_LIMITS.nodes) return null;
  for (const n of x.nodes) {
    if (!n || !GRAPH_KINDS.includes(n.kind) || !validGraphPath(n.path) || seen.has(n.path)) { nodes.push(null); continue; }
    const label = typeof n.label === "string" ? n.label.slice(0, 120) : n.path.split("/").at(-1);
    seen.add(n.path);
    nodes.push({ path: n.path, kind: n.kind, label });
  }
  // Geçersiz düğümler çıkarılır; dizin eşlemesi korunur.
  const remap = new Map();
  const kept = [];
  nodes.forEach((n, i) => { if (n) { remap.set(i, kept.length); kept.push(n); } });
  const edges = [];
  if (!Array.isArray(x.edges) || x.edges.length > GRAPH_LIMITS.edges) return null;
  for (const e of x.edges) {
    if (!Array.isArray(e) || !Number.isInteger(e[0]) || !Number.isInteger(e[1])) continue;
    const a = remap.get(e[0]), b = remap.get(e[1]);
    if (a === undefined || b === undefined || a === b) continue;
    edges.push([a, b, flag(e[2])]);
  }
  const cross = [];
  for (const c of Array.isArray(x.x) ? x.x.slice(0, GRAPH_LIMITS.cross) : []) {
    if (!Array.isArray(c) || !Number.isInteger(c[0]) || !validGraphPath(c[1])) continue;
    const a = remap.get(c[0]);
    if (a !== undefined) cross.push([a, c[1], flag(c[2])]);
  }
  const aliases = (Array.isArray(x.aliases) ? x.aliases : []).filter(validProject).slice(0, 10);
  const hash = typeof x.hash === "string" && /^[0-9a-f]{20}$/.test(x.hash) ? x.hash : null;
  if (!hash) return null;
  return { project: x.project, hash, aliases, nodes: kept, edges, x: cross, truncated: x.truncated ? 1 : 0 };
}

export function normalizeGraphs(body) {
  if (!body || !Array.isArray(body.graphs) || body.graphs.length < 1 || body.graphs.length > GRAPH_LIMITS.graphs) return null;
  const graphs = body.graphs.map(normalizeGraph);
  if (graphs.some((g) => !g)) return null;
  if (new Set(graphs.map((g) => g.project)).size !== graphs.length) return null;
  return { graphs, complete: body.complete === true };
}
