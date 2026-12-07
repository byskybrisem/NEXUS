// Incremental, durable usage summaries. Raw usage remains the source of truth.
// The dirty flag is also maintained by SQL triggers so an older Worker (rollback)
// cannot silently leave a stale materialized summary.
export const USAGE_FIELDS = ["input", "output", "cached", "cache_write", "reasoning"];
const META = ["agent_name", "requested_model", "requested_effort", "model", "effort"];
const JOIN = " FROM usage u LEFT JOIN usage_source s ON s.session=u.session";
const cmp = (a,b) => a===b ? 0 : a==null ? -1 : b==null ? 1 : a<b ? -1 : 1;
const keyFor = (dim,ids) => JSON.stringify([dim,...ids]);

function dimensions(row) {
  if (row.session != null && row.selected_source != null && row.selected_source !== row.source) {
    return row.source == null ? [] : [["excluded",[]]];
  }
  const out = [["byModel",[row.src,row.model]]];
  if (row.session != null) out.push(["bySession",[row.session,row.model]]);
  if (row.agent != null) out.push(["byAgent",[row.session,row.agent]]);
  return out;
}
function empty(dim,ids) {
  return {dim,ids,n:0,sums:USAGE_FIELDS.map(()=>0),present:USAGE_FIELDS.map(()=>0),pairs:[],meta:META.map(()=>[])};
}
function bump(list,value,delta) {
  if (value==null) return;
  const i=list.findIndex(x=>x[0]===value);
  if (i<0) {
    if (delta<0) throw new Error("Missing rollup value");
    list.push([value,delta]);
  } else {
    list[i][1]+=delta;
    if(list[i][1]<0) throw new Error("Negative rollup value");
    if(!list[i][1]) list.splice(i,1);
  }
}
function change(group,row,delta) {
  group.n+=delta;
  if(group.n<0) throw new Error("Negative rollup count");
  if(group.dim==="excluded") return;
  USAGE_FIELDS.forEach((f,i)=>{
    if(row[f]!=null){ group.sums[i]+=delta*row[f]; group.present[i]+=delta; }
    if(group.present[i]<0) throw new Error("Negative rollup measurement count");
    if(!group.present[i]) group.sums[i]=0;
  });
  if(group.dim!=="byModel") bump(group.pairs,JSON.stringify([row.project,row.src]),delta);
  if(group.dim==="byAgent") META.forEach((f,i)=>bump(group.meta[i],row[f],delta));
}
function output(group) {
  const values=Object.fromEntries(USAGE_FIELDS.map((f,i)=>[f,group.present[i]?group.sums[i]:null]));
  const [a,b]=group.ids;
  if(group.dim==="byModel") return {src:a,model:b,...values,requests:group.n};
  const [project,src]=JSON.parse(group.pairs[0][0]);
  if(group.dim==="bySession") return {session:a,project,src,model:b,...values,requests:group.n};
  const strings=group.meta.map(v=>v.map(x=>x[0]).sort(cmp));
  return {session:a,project,src,agent:b,agent_name:strings[0].at(-1)??null,
    requested_model:strings[1].at(-1)??null,requested_effort:strings[2].at(-1)??null,
    models:strings[3].length?strings[3].join(","):null,efforts:strings[4].length?strings[4].join(","):null,
    ...values,requests:group.n};
}

export class UsageRollups {
  constructor(x) {
    this.x=x;
    x("CREATE TABLE IF NOT EXISTS nexus_usage_groups (id TEXT PRIMARY KEY,body TEXT NOT NULL)");
    x("CREATE TABLE IF NOT EXISTS nexus_usage_summary (id INTEGER PRIMARY KEY,dirty INTEGER NOT NULL)");
    x("INSERT OR IGNORE INTO nexus_usage_summary(id,dirty) VALUES (1,1)");
    x("CREATE INDEX IF NOT EXISTS nexus_usage_session ON usage(session)");
    for(const table of ["usage","usage_source"]) for(const op of ["INSERT","UPDATE","DELETE"]) {
      x("CREATE TRIGGER IF NOT EXISTS nexus_summary_"+table+"_"+op.toLowerCase()+" AFTER "+op+" ON "+table+
        " BEGIN UPDATE nexus_usage_summary SET dirty=1 WHERE id=1 AND dirty=0; END");
    }
    this.ready=false;
    this.cache=null;
  }
  get(key) { return this.x("SELECT u.*,s.source AS selected_source"+JOIN+" WHERE u.key=?",key)[0]; }
  sessionRows(session) { return this.x("SELECT u.*,s.source AS selected_source"+JOIN+" WHERE u.session=?",session); }
  oldest(n) { return this.x("SELECT u.*,s.source AS selected_source"+JOIN+" ORDER BY u.at,u.key LIMIT ?",n); }
  begin() { this.ready=false; this.cache=null; }
  finish() { this.x("UPDATE nexus_usage_summary SET dirty=0 WHERE id=1 AND dirty=1"); this.ready=true; }
  // Combine all deltas for each group before performing a single indexed read/write.
  apply(changes) {
    this.cache=null;
    const work=new Map();
    for(const [row,delta] of changes) if(row) for(const [dim,ids] of dimensions(row)) {
      const id=keyFor(dim,ids);
      if(!work.has(id)) work.set(id,{dim,ids,changes:[]});
      work.get(id).changes.push([row,delta]);
    }
    for(const [id,item] of work) {
      const previous=this.x("SELECT body FROM nexus_usage_groups WHERE id=?",id)[0]?.body;
      const g=previous?JSON.parse(previous):empty(item.dim,item.ids);
      for(const [row,delta] of item.changes) change(g,row,delta);
      if(!g.n) {
        if(previous) this.x("DELETE FROM nexus_usage_groups WHERE id=?",id);
      } else {
        const body=JSON.stringify(g);
        if(body!==previous) this.x("INSERT INTO nexus_usage_groups(id,body) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",id,body);
      }
    }
  }
  ensure() {
    if(this.ready) return;
    const dirty=this.x("SELECT dirty FROM nexus_usage_summary WHERE id=1")[0].dirty;
    if(dirty) {
      this.cache=null;
      this.x("DELETE FROM nexus_usage_groups");
      // One bounded migration pass (and recovery after an older version writes).
      let cursor=0;
      while(true) {
        const rows=this.x("SELECT u.rowid AS scan_id,u.*,s.source AS selected_source"+JOIN+" WHERE u.rowid>? ORDER BY u.rowid LIMIT 500",cursor);
        if(!rows.length) break;
        this.apply(rows.map(r=>[r,1]));
        cursor=rows.at(-1).scan_id;
      }
      this.finish();
    } else this.ready=true;
  }
  read() {
    this.ensure();
    if(this.cache) return this.cache;
    const result={byModel:[],bySession:[],byAgent:[],excluded:0};
    const groups=this.x("SELECT body FROM nexus_usage_groups").map(r=>JSON.parse(r.body));
    groups.sort((a,b)=>cmp(a.dim,b.dim)||cmp(a.ids[0],b.ids[0])||cmp(a.ids[1],b.ids[1]));
    for(const g of groups) {
      if(g.dim==="excluded") result.excluded=g.n;
      else result[g.dim].push(output(g));
    }
    return (this.cache=result);
  }
}
