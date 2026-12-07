// Deterministic synthetic replay. Never connects to an account, Worker API or WebSocket.
export const DEMO_PROJECT = "DEMO-PROJECT";
export function demoFrames(at, cycle=0) {
  let n=0;
  const sessions={claude:"a".repeat(20),codex:"b".repeat(20)}, agent="c".repeat(20);
  const model={claude:"claude-opus-5-5",codex:"gpt-5.1-codex"};
  const base=(src)=>({id:"demo-"+cycle+"-"+(++n),src,project:DEMO_PROJECT,session:sessions[src],at});
  const tel=(src,event,extra={})=>({...base(src),kind:"telemetry",event,...extra});
  const file=(src,op,path,extra={})=>({...base(src),op,path:DEMO_PROJECT+"/"+path,...extra});
  return [
    [tel("claude","session_start",{model:model.claude}),tel("codex","session_start",{model:model.codex}),tel("claude","turn_start",{model:model.claude}),tel("codex","turn_start",{model:model.codex})],
    [tel("claude","agent_start",{agent,agentName:"worker",requestedModel:"sonnet",requestedEffort:"medium"}),file("codex","read","src/index.ts",{tool:"Read"})],
    [tel("claude","model_start",{agent,model:"claude-sonnet-5-5",effort:"medium"}),file("claude","read","src/service.ts",{agent,tool:"Read"})],
    [file("claude","write","src/service.ts",{agent,tool:"Write"}),file("codex","write","tests/service.test.ts",{tool:"apply_patch"})],
    [tel("claude","model_end",{agent,model:"claude-sonnet-5-5"}),tel("codex","test",{runner:"node:test",exit:0,passed:4,failed:0})],
    [tel("claude","agent_end",{agent,status:"completed"}),tel("codex","turn_end",{status:"completed"})],
    [tel("claude","session_end"),tel("codex","session_end")]
  ];
}
export function createDemoConnection(h,{now=()=>new Date().toISOString(),every=1700}={}) {
  let cycle=0,index=0,frames=[],timer;
  const step=()=>{
    if(index===0){
      frames=demoFrames(now(),cycle++);
      h.onSnapshot({type:"snapshot",events:[],rollup:{byModel:[],bySession:[],excluded:0}});
    }
    const events=frames[index].map(e=>({...e,at:now()}));
    h.onEvents({type:"events",events});
    index=(index+1)%frames.length;
  };
  h.onState({state:"open"});
  step();timer=setInterval(step,every);
  return {stop(){clearInterval(timer);}};
}
