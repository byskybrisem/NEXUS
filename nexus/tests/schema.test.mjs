import test from "node:test";
import assert from "node:assert/strict";
import { normalize, validProject } from "../core/schema.mjs";
import { at } from "./helpers.mjs";

test("dinamik proje kabul edilir, OLVEX hiçbir zaman", () => {
  assert.ok(validProject("YeniProje-2"));
  assert.ok(!validProject("OLVEX") && !validProject("olvex") && !validProject("../x") && !validProject(".git"));
  assert.equal(normalize({ kind: "telemetry", id: "a1", src: "claude", project: "OLVEX", event: "session_start", at: at() }), null);
  assert.ok(normalize({ kind: "telemetry", id: "a1", src: "claude", project: "YeniProje", event: "session_start", at: at() }));
});

test("dosya olayı: gizli yol ve proje uyuşmazlığı reddedilir", () => {
  const base = { id: "f1", src: "claude", op: "read", at: at(), session: "a".repeat(20) };
  assert.ok(normalize({ ...base, path: "PAYTIME/src/app.ts" }));
  assert.equal(normalize({ ...base, path: "PAYTIME/.env" }), null);
  assert.equal(normalize({ ...base, path: "PAYTIME/config/api-token.json" }), null);
  assert.equal(normalize({ ...base, path: "PAYTIME/key.pem" }), null);
  assert.equal(normalize({ ...base, path: "OLVEX/a.ts" }), null);
  assert.equal(normalize({ ...base, path: "PAYTIME/a.ts", project: "FABRIKATOR" }), null);
  assert.equal(normalize({ ...base, session: undefined, path: "PAYTIME/a.ts" }), null);
});

test("test olayı: bilinmeyen koşucu ve uydurma alanlar reddedilir/atılır", () => {
  const t = { kind: "telemetry", id: "t1", src: "claude", project: "P", event: "test", at: at(), runner: "pytest", exit: 1, passed: 4, failed: 1, command: "pytest -k secret" };
  const e = normalize(t);
  assert.equal(e.exit, 1); assert.equal(e.passed, 4); assert.ok(!("command" in e));
  assert.equal(normalize({ ...t, runner: "curl" }), null);
  assert.equal(normalize({ ...t, exit: "0" }), null);
});

test("plan: done<=total zorunlu; usage: en az bir sayaç", () => {
  const b = { kind: "telemetry", src: "codex", project: "P", at: at() };
  assert.equal(normalize({ ...b, id: "p1", event: "plan", done: 3, total: 2 }), null);
  assert.equal(normalize({ ...b, id: "p2", event: "plan", done: 2, total: 5 }).total, 5);
  assert.equal(normalize({ ...b, id: "u1", event: "usage" }), null);
  assert.equal(normalize({ ...b, id: "u2", event: "usage", input: 5, usage_src: "otel", usage_key: "b".repeat(20) }).usage_src, "otel");
});

test("github olayı yalnız meta alanları taşır", () => {
  const e = normalize({ kind: "github", id: "g1", project: "AI-BRAIN", event: "pr_opened", number: 7, state: "open", sha: "ABCDEF1".toLowerCase(), at: at(), title: "gizli başlık", body: "x" });
  assert.equal(e.number, 7); assert.ok(!("title" in e) && !("body" in e));
});

test("usage: istenen model/efor ve gerçek efor ayrı alanlar; özel alt ajan türü kabul edilir", async () => {
  const { normalize } = await import("../core/schema.mjs");
  const base = { id: "u1", src: "claude", project: "P", event: "usage", kind: "telemetry", at: new Date().toISOString(), input: 1 };
  const e = normalize({ ...base, agent: "a".repeat(20), agentName: "uygulayici", model: "claude-sonnet-5-5", effort: "medium", requestedModel: "sonnet", requestedEffort: "high" });
  assert.deepEqual([e.agentName, e.model, e.effort, e.requestedModel, e.requestedEffort], ["uygulayici", "claude-sonnet-5-5", "medium", "sonnet", "high"]);
  const bad = normalize({ ...base, agentName: "Kötü Ad!", effort: "turbo", requestedEffort: "x", requestedModel: "gpt;rm" });
  for (const k of ["agentName", "effort", "requestedEffort", "requestedModel"]) assert.equal(k in bad, false, k);
  assert.equal(normalize({ ...base, requestedModel: "claude-sonnet-5-5" }).requestedModel, "claude-sonnet-5-5");
  assert.equal(normalize({ ...base, requestedModel: "inherit" }).requestedModel, "inherit");
});
