#!/usr/bin/env node
// Depolara COMMIT'LENMİŞ hook komutlarını olduğu gibi çalıştırıp Worker'a gerçekten veri gittiğini doğrular.
//   yerel : NEXUS_URL=http://127.0.0.1:8787 INGEST_KEY=… VIEW_KEY=… NEXUS_REPOS="/yol/a:/yol/b" node tests/live-hooks-check.mjs
//   canlı : NEXUS_URL=https://nexus.example.invalid INGEST_KEY=… VIEW_KEY=… node tests/live-hooks-check.mjs
// Anahtarlar yalnızca ortam değişkeninden okunur, çıktıya yazılmaz. Her depo için SessionStart, PostToolUse(Read) ve
// SessionEnd hook'u çalıştırılır; olaylar benzersiz bir oturum kimliğiyle /api/history'den aranır. Gerçek bir
// kaynak dosya okunmuş gibi yalnızca bir olay gönderilir (dosya içeriği okunmaz, taşınmaz).
// Yerel (127.0.0.1) kullanımda telemetry.py URL'yi NEXUS_INGEST_URL ile alır; canlıda varsayılan üretim URL'si kullanılır.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const vault = resolve(here, "../..");
const BASE = (process.env.NEXUS_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const { INGEST_KEY, VIEW_KEY } = process.env;
const local = /^http:\/\/127\.0\.0\.1:\d+$/.test(BASE);
const sha20 = (s) => createHash("sha256").update(s).digest("hex").slice(0, 20);
const repos = (process.env.NEXUS_REPOS ? process.env.NEXUS_REPOS.split(":") : [vault, ...["fabrikator", "FABRIKATOR", "paytime", "PAYTIME", "vayymatik", "VAYYMATIK"].map((n) => join(vault, "..", n))])
  .map((p) => resolve(p)).filter((p, i, a) => existsSync(join(p, ".git")) && a.indexOf(p) === i);
const expectName = (dir) => ({ "ai-brain": "AI-BRAIN", fabrikator: "FABRIKATOR", paytime: "PAYTIME", vayymatik: "VAYYMATIK" }[basename(dir).toLowerCase()] || basename(dir));

if (!INGEST_KEY || !VIEW_KEY) { console.error("INGEST_KEY ve VIEW_KEY ortam değişkenleri gerekli (değerleri yazdırılmaz)."); process.exit(2); }
if (!repos.length) { console.error("Git deposu bulunamadı (NEXUS_REPOS=/a:/b ile verin)."); process.exit(2); }

// Her depo için ağdaki gerçek bir kaynak dosya (graph_sync çıktısı) seç: çalışma kopyasında var olmalı.
const tmp = mkdtempSync(join(tmpdir(), "nexus-hooks-"));
spawnSync("python3", [join(vault, "nexus/graph_sync.py"), "--vault", vault, "--out", join(tmp, "g.json")], { encoding: "utf8" });
const graphs = existsSync(join(tmp, "g.json")) ? JSON.parse(readFileSync(join(tmp, "g.json"), "utf8")).graphs : [];
rmSync(tmp, { recursive: true, force: true });
const pickFile = (dir, name) => {
  const g = graphs.find((x) => x.project === name);
  const rel = g?.nodes.filter((n) => n.kind === "code").map((n) => n.path.slice(name.length + 1)).find((r) => existsSync(join(dir, r)));
  return rel || (existsSync(join(dir, "README.md")) ? "README.md" : null);
};

const results = [];
const check = (name, ok, extra = "") => results.push([name, ok, extra]);
const hookCmds = (dir, event) => {
  try {
    const cfg = JSON.parse(readFileSync(join(dir, ".claude/settings.json"), "utf8"));
    return (cfg.hooks?.[event] || []).flatMap((g) => g.hooks || []).map((h) => h.command).filter((c) => c && c.includes("nexus/telemetry.py"));
  } catch { return []; }
};

const runs = [];
for (const dir of repos) {
  const name = expectName(dir), session = "selfcheck-" + randomBytes(6).toString("hex"), file = pickFile(dir, name);
  const env = { ...process.env, NEXUS_INGEST_KEY: INGEST_KEY, CLAUDE_PROJECT_DIR: dir, NEXUS_STATE_DIR: join(vault, ".nexus-selfcheck-state"), NEXUS_GRAPH_SYNC: "0" };
  if (local) env.NEXUS_INGEST_URL = BASE + "/api/events"; else delete env.NEXUS_INGEST_URL;
  delete env.AI_BRAIN_DIR; // gerçek çözümleme: depo yanındaki ../AI-BRAIN
  const fire = (event, payload) => {
    const cmds = hookCmds(dir, event);
    if (!cmds.length) return false;
    for (const c of cmds) spawnSync("bash", ["-c", c], { cwd: dir, env, input: JSON.stringify({ session_id: session, cwd: dir, hook_event_name: event, ...payload }), encoding: "utf8", timeout: 20000 });
    return true;
  };
  const hasHook = hookCmds(dir, "PostToolUse").length > 0;
  check(`${name}: commit'li hook komutu mevcut`, hasHook, hasHook ? "" : "(.claude/settings.json içinde nexus/telemetry.py yok — hook PR'ı birleşmemiş olabilir)");
  if (!hasHook) continue;
  const resolves = ["$AI_BRAIN_DIR", `${dir}/../AI-BRAIN`, "$HOME/AI-BRAIN", "/home/user/AI-BRAIN"].some((d) => existsSync(join(d.replace("$HOME", process.env.HOME || ""), "nexus/telemetry.py")) && !d.startsWith("$AI"));
  check(`${name}: hook'un aradığı AI-BRAIN klonunda nexus/telemetry.py var`, resolves);
  fire("SessionStart", { source: "startup" });
  fire("PostToolUse", { tool_name: "Read", tool_input: { file_path: join(dir, file || "README.md") }, tool_response: { type: "text" } });
  fire("SessionEnd", { reason: "other" });
  runs.push({ dir, name, session: sha20(session), file });
}

const login = await fetch(BASE + "/api/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ key: VIEW_KEY }) });
if (login.status !== 200) { console.error("Görüntüleme girişi başarısız: " + login.status); process.exit(2); }
const cookie = login.headers.get("set-cookie").split(";")[0];
await new Promise((r) => setTimeout(r, 1200));
const hist = await (await fetch(BASE + "/api/history", { headers: { Cookie: cookie } })).json();
for (const r of runs) {
  const mine = hist.events.filter((e) => e.session === r.session);
  check(`${r.name}: oturum başladı/bitti olayları sunucuya ulaştı`, mine.some((e) => e.event === "session_start") && mine.some((e) => e.event === "session_end"), `(${mine.length} olay)`);
  const read = mine.find((e) => e.op === "read");
  check(`${r.name}: dosya okuma olayı ulaştı`, !!read, read ? read.path : "");
  check(`${r.name}: proje adı kanonik (${r.name})`, !!read && read.project === r.name && read.path.startsWith(r.name + "/"), read ? `proje=${read.project}` : "");
}
const graph = await (await fetch(BASE + "/api/graph", { headers: { Cookie: cookie } })).json().catch(() => ({ graphs: [] }));
for (const r of runs.filter((x) => x.name !== "AI-BRAIN")) {
  const g = graph.graphs?.find((x) => x.project === r.name);
  const read = hist.events.find((e) => e.session === r.session && e.op === "read");
  check(`${r.name}: okunan dosya bilgi ağındaki aynı düğüm`, !!g && !!read && g.nodes.some((n) => n.path === read.path), g ? "" : "(sunucuda bilgi ağı yok: graph_sync.py --push çalıştırılmadı)");
}
let bad = 0;
for (const [n, ok, extra] of results) { console.log((ok ? "✔ " : "✘ ") + n + (extra ? " " + extra : "")); if (!ok) bad++; }
console.log(bad ? `\n${bad} kontrol başarısız` : "\nTüm kontroller geçti");
process.exit(bad ? 1 : 0);
