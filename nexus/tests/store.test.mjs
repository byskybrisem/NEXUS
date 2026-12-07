import test from "node:test";
import assert from "node:assert/strict";
import { NexusStore } from "../core/store.mjs";
import { memorySql, at } from "./helpers.mjs";

const S = "a".repeat(20);
const usage = (id, over) => ({ kind: "telemetry", id, src: "claude", project: "P", event: "usage", session: S, model: "claude-opus-5-5", at: at(), usage_src: "transcript", ...over });

test("aynı usage_key yinelenirse toplanmaz, alan başına en büyük değer kalır", () => {
  const s = new NexusStore(memorySql());
  s.ingest([usage("e1", { usage_key: "k".repeat(20), input: 10, output: 5 })]);
  s.ingest([usage("e2", { usage_key: "k".repeat(20), input: 10, output: 9, cached: 100 })]);
  const [m] = s.rollup().byModel;
  assert.deepEqual([m.input, m.output, m.cached, m.requests], [10, 9, 100, 1]);
});

test("aynı oturumda ikinci kaynak (otel) transcript ile çift sayılmaz", () => {
  const s = new NexusStore(memorySql());
  s.ingest([usage("e1", { usage_key: "a".repeat(20), input: 10, output: 5 })]);
  s.ingest([usage("e2", { usage_key: "b".repeat(20), input: 10, output: 5, usage_src: "otel" })]);
  const r = s.rollup();
  assert.equal(r.byModel[0].input, 10);
  assert.equal(r.excluded, 1);
});

test("olmayan alan toplamda unknown (null) kalır, sıfıra çevrilmez", () => {
  const s = new NexusStore(memorySql());
  s.ingest([usage("e1", { usage_key: "c".repeat(20), input: 3 })]);
  const m = s.rollup().byModel[0];
  assert.equal(m.input, 3); assert.equal(m.reasoning, null);
});

test("olay tekrarında yalnız ilk kez görülenler döner; oturum özeti güncellenir", () => {
  const s = new NexusStore(memorySql());
  const ev = [
    { kind: "telemetry", id: "s1", src: "claude", project: "P", event: "session_start", session: S, at: at(0) },
    { id: "f1", src: "claude", op: "read", path: "P/a.ts", project: "P", session: S, at: at(1) },
    { id: "f2", src: "claude", op: "write", path: "P/a.ts", project: "P", session: S, at: at(2) },
    { kind: "telemetry", id: "t1", src: "claude", project: "P", event: "test", runner: "pytest", exit: 1, session: S, at: at(3) },
    { kind: "telemetry", id: "s2", src: "claude", project: "P", event: "session_end", status: "completed", session: S, at: at(9) },
  ];
  assert.equal(s.ingest(ev).fresh.length, 5);
  assert.equal(s.ingest(ev).fresh.length, 0);
  const row = s.sessions()[0];
  assert.deepEqual([row.reads, row.writes, row.tests, row.test_failures, row.status, row.started, row.ended], [1, 1, 1, 1, "completed", at(0), at(9)]);
  assert.equal(s.projects()[0].name, "P");
});

test("pencere sınırı: eski olaylar silinir, snapshot yalnız pencereyi taşır", async () => {
  const { EVENT_WINDOW } = await import("../core/store.mjs");
  const s = new NexusStore(memorySql());
  const batch = (from) => Array.from({ length: 50 }, (_, i) => ({ id: "x" + (from + i), src: "claude", op: "read", path: "P/f" + (from + i), project: "P", session: S, at: at(0) }));
  for (let i = 0; i < EVENT_WINDOW + 100; i += 50) s.ingest(batch(i));
  assert.equal(s.history().length, EVENT_WINDOW);
});

test("oturum modeli yalnız ana ajandan: alt ajanın usage modeli oturumu ezmez", () => {
  const s = new NexusStore(memorySql());
  s.ingest([{ kind: "telemetry", id: "m1", src: "claude", project: "P", event: "tool_start", session: S, model: "claude-opus-5-5", at: at(0) }]);
  s.ingest([usage("c1", { agent: "b".repeat(20), model: "claude-sonnet-5-5", usage_key: "d".repeat(20), input: 1, at: at(1) })]);
  assert.equal(s.sessions()[0].model, "claude-opus-5-5");
  assert.deepEqual(s.rollup().byModel.map((m) => m.model), ["claude-sonnet-5-5"]); // ölçüm kaydı yine alt ajanın kendi modeliyle
});

test("byAgent: alt ajan başına istenen ve gerçek model/efor ayrı; üst ajan modeli çocuğa yazılmaz", () => {
  const s = new NexusStore(memorySql());
  const A = "c".repeat(20);
  s.ingest([
    usage("m1", { usage_key: "m".repeat(20), input: 7, output: 1 }), // ana ajan (agent yok)
    usage("c1", { usage_key: "p".repeat(20), agent: A, agentName: "uygulayici", model: "claude-sonnet-5-5", effort: "medium", requestedModel: "sonnet", requestedEffort: "medium", input: 3, output: 2, cached: 10, cache_write: 4 }),
    usage("c2", { usage_key: "q".repeat(20), agent: A, agentName: "uygulayici", model: "claude-sonnet-5-5", effort: "medium", requestedModel: "sonnet", requestedEffort: "medium", input: 5, output: 1 }),
  ]);
  const rows = s.rollup().byAgent;
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.deepEqual([r.agent, r.agent_name, r.requested_model, r.requested_effort, r.models, r.efforts], [A, "uygulayici", "sonnet", "medium", "claude-sonnet-5-5", "medium"]);
  assert.deepEqual([r.input, r.output, r.cached, r.cache_write, r.requests], [8, 3, 10, 4, 2]);
  assert.ok(!String(r.models).includes("opus"));
});

test("eski usage tablosu ALTER ile yeni sütunlara geçer", () => {
  const sql = memorySql();
  sql.exec("CREATE TABLE usage (key TEXT PRIMARY KEY,project TEXT,src TEXT,session TEXT,model TEXT,source TEXT,input INTEGER,output INTEGER,cached INTEGER,cache_write INTEGER,reasoning INTEGER,at TEXT)").toArray();
  const s = new NexusStore(sql);
  s.ingest([usage("e1", { usage_key: "k".repeat(20), agent: "d".repeat(20), requestedModel: "haiku", input: 1 })]);
  assert.equal(s.rollup().byAgent[0].requested_model, "haiku");
  new NexusStore(sql); // ikinci açılış: ALTER tekrar denenmez
});


test("retention: normal hook batches never scan usage history or seen paths", () => {
  const raw = memorySql(), queries = [];
  const sql = {exec(q,...args) { queries.push(q); return raw.exec(q,...args); }};
  const s = new NexusStore(sql);
  s.ingest([usage("u1",{input:3})]);
  const first = s.rollup();
  queries.length=0;
  for(let i=0;i<100;i++) s.ingest([{id:"f"+i,src:"claude",op:"read",path:"P/same.ts",project:"P",session:S,at:at(1)}]);
  assert.equal(s.rollup(), first);
  assert.ok(!queries.some(q=>/FROM usage\b|FROM kg_seen\b|OFFSET/i.test(q)), queries.join("\n"));
  queries.length=0;
  s.ingest([usage("u2",{input:4})]);
  assert.equal(s.rollup().byModel[0].input,7);
  const second=s.rollup();
  queries.length=0;
  assert.equal(s.rollup(),second);
  assert.equal(queries.length,0);
});

test("retention counts migrate existing rows and survive reopening, duplicate inserts and deletes", () => {
  const sql=memorySql();
  const s=new NexusStore(sql);
  s.ingest([usage("u1",{input:3}),usage("u2",{input:4})]);
  s.ingest([usage("u1",{input:8})]);
  assert.equal(s.x("SELECT n FROM nexus_counts WHERE name=?","usage")[0].n,2);
  assert.equal(s.prune("usage","at","key",1),true);
  assert.equal(s.x("SELECT COUNT(*) AS n FROM usage")[0].n,1);
  const reopened=new NexusStore(sql);
  assert.equal(reopened.x("SELECT n FROM nexus_counts WHERE name=?","usage")[0].n,1);
  assert.equal(reopened.prune("usage","at","key",1),false);
  assert.equal(reopened.rollup().byModel[0].requests,1);
});

test("legacy usage table counter initializes once without losing existing records", () => {
  const sql=memorySql();
  const s=new NexusStore(sql);
  s.ingest([usage("u1",{input:3}),usage("u2",{input:4})]);
  sql.exec("DROP TABLE nexus_counts").toArray();
  const reopened=new NexusStore(sql);
  assert.equal(reopened.x("SELECT n FROM nexus_counts WHERE name=?","usage")[0].n,2);
  assert.equal(reopened.rollup().byModel[0].input,7);
});

test("incremental rollups preserve SQL totals, nulls, duplicate keys and distinct agent metadata after reopen", () => {
  const sql=memorySql(), store=new NexusStore(sql);
  const A="b".repeat(20), B="c".repeat(20), S2="f".repeat(20);
  const fields=["input","output","cached","cache_write","reasoning"];
  const sums=fields.map(f=>"SUM(u."+f+") AS "+f).join(",");
  const base=" FROM usage u LEFT JOIN usage_source s ON s.session=u.session WHERE (u.session IS NULL OR s.source IS NULL OR s.source=u.source)";
  const canonical=r=>{
    const out=structuredClone(r);
    for(const key of ["byModel","bySession","byAgent"]) {
      for(const row of out[key]) for(const k of ["models","efforts"]) if(row[k]) row[k]=row[k].split(",").sort().join(",");
      out[key].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
    }
    return out;
  };
  const reference=()=>({
    byModel:store.x("SELECT u.src,u.model,"+sums+",COUNT(*) AS requests"+base+" GROUP BY u.src,u.model"),
    bySession:store.x("SELECT u.session,u.project,u.src,u.model,"+sums+",COUNT(*) AS requests"+base+" AND u.session IS NOT NULL GROUP BY u.session,u.model"),
    byAgent:store.x("SELECT u.session,u.project,u.src,u.agent,MAX(u.agent_name) AS agent_name,MAX(u.requested_model) AS requested_model,MAX(u.requested_effort) AS requested_effort,GROUP_CONCAT(DISTINCT u.model) AS models,GROUP_CONCAT(DISTINCT u.effort) AS efforts,"+sums+",COUNT(*) AS requests"+base+" AND u.agent IS NOT NULL GROUP BY u.session,u.agent"),
    excluded:store.x("SELECT COUNT(*) AS n FROM usage u JOIN usage_source s ON s.session=u.session WHERE s.source<>u.source")[0].n
  });
  const rows=[
    usage("u1",{usage_key:"k1",input:0,output:2}),
    usage("u2",{usage_key:"k2",agent:A,model:"claude-sonnet-5-5",effort:"medium",agentName:"worker",requestedModel:"sonnet",input:3}),
    usage("u3",{usage_key:"k3",agent:A,model:"claude-haiku-5",effort:"low",input:4,cached:20}),
    usage("u4",{usage_key:"k2",agent:A,model:"claude-opus-5-5",effort:"high",input:8,output:1}),
    usage("u5",{usage_key:"k4",usage_src:"otel",agent:A,input:100}),
    usage("u6",{usage_key:"k5",session:S2,agent:B,src:"codex",model:"gpt-5.1-codex",input:5}),
    usage("u7",{usage_key:"k6",session:null,agent:null,model:null,output:2}),
    usage("u8",{usage_key:"k3",agent:B,agentName:"explorer",model:"claude-sonnet-5-5",input:9}),
  ];
  for(const row of rows) {
    store.ingest([row]);
    assert.deepEqual(canonical(store.rollup()),canonical(reference()));
    const reopened=new NexusStore(sql);
    assert.deepEqual(canonical(reopened.rollup()),canonical(reference()));
  }
  store.prune("usage","at","key",3);
  assert.deepEqual(canonical(store.rollup()),canonical(reference()));
  // A pre-optimization Worker can still write raw rows during rollback.
  store.x("UPDATE usage SET input=99 WHERE key=?","k6");
  const recovered=new NexusStore(sql);
  assert.deepEqual(canonical(recovered.rollup()),canonical(reference()));
});

test("new usage and cold summary reads are indexed; no repeated raw usage table scan", () => {
  const raw=memorySql(), queries=[];
  const sql={exec(q,...p){queries.push(q);return raw.exec(q,...p)}};
  const s=new NexusStore(sql);
  s.ingest(Array.from({length:100},(_,i)=>usage("u"+i,{usage_key:"k"+i,input:i})));
  s.rollup();
  const cold=new NexusStore(sql);
  queries.length=0;
  assert.equal(cold.rollup().byModel[0].requests,100);
  assert.ok(!queries.some(q=>/FROM usage u\b/.test(q)),queries.join("\n"));
  queries.length=0;
  cold.ingest([usage("u100",{usage_key:"k100",input:1})]);
  assert.equal(cold.rollup().byModel[0].requests,101);
  const rawReads=queries.filter(q=>/FROM usage u\b/.test(q));
  assert.equal(rawReads.length,2);
  assert.ok(rawReads.every(q=>/WHERE u\.key=\?/.test(q)),rawReads.join("\n"));
});

test("legacy source selection reclassifies stored usage exactly once", () => {
  const sql=memorySql(), s=new NexusStore(sql);
  s.x("INSERT INTO usage(key,project,src,session,model,source,input,at) VALUES (?,?,?,?,?,?,?,?)","legacy","P","claude",S,"claude-opus-5-5","otel",10,at());
  const migrated=new NexusStore(sql);
  assert.equal(migrated.rollup().byModel[0].input,10);
  migrated.ingest([usage("new",{usage_key:"new",input:2})]);
  assert.equal(migrated.rollup().byModel[0].input,2);
  assert.equal(migrated.rollup().excluded,1);
});
