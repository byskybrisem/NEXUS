export const CSS = `
.nx-root{position:absolute;inset:0;overflow:hidden;background:#02030a;color:#e8ecf8;font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent}
.nx-root *{box-sizing:border-box}
.nx-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;outline:none}
.nx-labels{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.nx-vignette{position:absolute;inset:0;pointer-events:none;background:radial-gradient(ellipse at center,rgba(0,0,0,0) 45%,rgba(1,2,8,.78) 100%)}
.nx-label{position:absolute;left:0;top:0;white-space:nowrap;text-align:center;text-shadow:0 0 6px #000,0 0 2px #000;will-change:transform;contain:layout style}
.nx-label b{display:block;font-weight:650;font-size:12px;letter-spacing:.2px;color:#f2f5ff}
.nx-label em{display:inline-block;font-style:normal;font-size:9px;font-weight:700;letter-spacing:1.1px;padding:1px 7px;margin:2px 0 1px;border-radius:99px;color:var(--rc,#8fa3c7);border:1px solid var(--rc,#8fa3c7);background:color-mix(in srgb,var(--rc,#8fa3c7) 18%,rgba(2,3,10,.55));text-shadow:none}
.nx-label i{display:block;font-style:normal;font-size:10.5px;color:#9fb0d6;margin-top:1px}
.nx-label.nx-core b{font-size:17px;letter-spacing:4px;color:#ffe9b8;text-shadow:0 0 12px rgba(255,200,120,.7),0 0 3px #000}
.nx-label.nx-provider b{font-size:18px;font-weight:800;letter-spacing:2.2px;color:#fff1db;text-shadow:0 0 12px rgba(255,255,255,.35),0 0 3px #000}
.nx-label.nx-agent b,.nx-label.nx-subagent b{font-size:14px;font-weight:800;letter-spacing:1.6px;color:var(--rc,#fff);text-shadow:0 0 10px color-mix(in srgb,var(--rc,#fff) 70%,transparent),0 0 3px #000}
.nx-label.nx-agent i,.nx-label.nx-subagent i{max-width:176px;overflow:hidden;text-overflow:ellipsis;font-size:10.5px;color:#c9d6f5}
.nx-label[data-state=idle]{opacity:.62}
.nx-label[data-state=idle] b{color:#9fb0d6}
.nx-label[data-state=stale],.nx-label[data-state=ended]{opacity:.5}
.nx-label[data-state=stale] b,.nx-label[data-state=ended] b{color:#8796b8}
.nx-label[data-state=idle] em,.nx-label[data-state=stale] em,.nx-label[data-state=ended] em{border-style:dashed}
.nx-label[data-state=failed] em{color:#ff6b6b;border-color:#ff6b6b}
.nx-label.nx-provider i{font-size:11px}
.nx-label.nx-project b{font-size:13px;letter-spacing:1px}
.nx-label.nx-file b{font-weight:400;font-size:10.5px;color:#b9c6e6}
.nx-label.nx-task b{font-weight:400;font-size:10px;color:#9be7b0}
.nx-label.sel b{color:#fff;text-shadow:0 0 10px #7fb0ff,0 0 3px #000}
.nx-label[data-state=active] i{color:#8dffbf}
.nx-label[data-state=stale] i{color:#ffd58a}
.nx-label[data-state=failed] i{color:#ff7d8a}
.nx-roster{position:absolute;left:calc(env(safe-area-inset-left) + 10px);right:calc(env(safe-area-inset-right) + 10px);top:calc(env(safe-area-inset-top) + 66px);display:grid;gap:4px;pointer-events:none;z-index:2}
.nx-r{display:flex;align-items:center;gap:7px;padding:5px 10px 5px 9px;border-radius:10px;border:1px solid color-mix(in srgb,var(--c) 55%,transparent);background:linear-gradient(90deg,color-mix(in srgb,var(--c) 22%,rgba(3,5,14,.82)),rgba(3,5,14,.78) 70%);max-width:100%;white-space:nowrap;overflow:hidden;animation:nxin .3s ease-out}
.nx-r .d{flex:none;width:8px;height:8px;border-radius:50%;background:var(--c);box-shadow:0 0 10px var(--c),0 0 2px #fff}
.nx-r b{flex:none;font-size:12.5px;font-weight:800;letter-spacing:1.1px;color:var(--c);text-transform:uppercase}
.nx-r small{min-width:0;overflow:hidden;text-overflow:ellipsis;font-size:11px;color:#c9d6f5}
.nx-r.wait{opacity:.7}.nx-r.wait .d{animation:none;box-shadow:0 0 4px var(--c)}
.nx-r.idle{border-color:rgba(120,150,255,.16);background:rgba(3,5,14,.55);color:#7e8fb8;font-size:11px;padding:4px 10px;width:max-content;max-width:100%}.nx-r.idle .d{--c:#5b6a92;box-shadow:none}
@media(prefers-reduced-motion:no-preference){.nx-r:not(.wait):not(.idle) .d{animation:nxbeat 1.2s ease-in-out infinite}}
@keyframes nxbeat{50%{transform:scale(1.5)}}
.nx-label[data-state=ended] b,.nx-label[data-state=ended] i{opacity:.55}
.nx-top{flex-wrap:wrap;row-gap:2px;position:absolute;left:0;right:0;top:0;display:flex;align-items:center;gap:10px;padding:calc(env(safe-area-inset-top) + 8px) calc(env(safe-area-inset-right) + 10px) 8px calc(env(safe-area-inset-left) + 12px);pointer-events:none;background:linear-gradient(180deg,rgba(2,3,10,.82),rgba(2,3,10,0))}
.nx-brand{font-weight:700;letter-spacing:5px;font-size:13px;color:#ffe0a8}
.nx-pill{pointer-events:auto;display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;font-size:11px;background:rgba(14,18,34,.7);border:1px solid rgba(120,150,255,.25);white-space:nowrap}
.nx-pill::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--c,#888);box-shadow:0 0 8px var(--c,#888)}
.nx-pill[data-s=open]{--c:#4dffa6}.nx-pill[data-s=retrying],.nx-pill[data-s=connecting]{--c:#ffd36b}.nx-pill[data-s=unauthorized],.nx-pill[data-s=closed]{--c:#ff5d6e}
.nx-metrics{order:3;flex:1 0 100%;min-width:0;font-size:11px;color:#9fb0d6;line-height:1.3}
.nx-btns{display:flex;gap:6px;pointer-events:auto}
.nx-btn{min-width:40px;height:40px;border-radius:12px;border:1px solid rgba(120,150,255,.28);background:rgba(14,18,34,.72);color:#dfe7ff;font-size:15px;display:grid;place-items:center;padding:0 10px;-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}
.nx-btn:active{background:rgba(60,80,150,.6)}
.nx-feed{position:absolute;left:calc(env(safe-area-inset-left) + 10px);bottom:calc(env(safe-area-inset-bottom) + 10px);width:min(420px,calc(100% - 20px));max-height:34%;overflow:hidden;font-size:11px;color:#b6c4e6;pointer-events:none;text-shadow:0 0 6px #000,0 0 2px #000}
.nx-feed.open{pointer-events:auto;overflow:auto;max-height:52%;background:rgba(6,9,20,.78);border:1px solid rgba(120,150,255,.2);border-radius:12px;padding:6px 8px;mask-image:none}
.nx-feed div{padding:2px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.nx-feed.open div{white-space:normal}
.nx-feed time{color:#6f7ea6;margin-right:6px}
.nx-feed div.old0{opacity:.62}.nx-feed div.old1{opacity:.4}.nx-feed div.old2{opacity:.24}
.nx-feed div.cur{font-size:12.5px;color:#f2f6ff;padding:4px 0 4px 9px;margin-top:2px;border-left:2px solid var(--c);background:linear-gradient(90deg,color-mix(in srgb,var(--c) 22%,transparent),transparent 82%);animation:nxin .32s ease-out}
.nx-feed div.late{opacity:.5;font-style:italic}
@keyframes nxin{from{opacity:0;transform:translateX(-10px)}to{opacity:1;transform:none}}
.nx-feed .d{display:inline-block;width:6px;height:6px;border-radius:50%;margin-right:6px;background:var(--c)}
.nx-drawer{position:absolute;right:0;bottom:0;width:min(380px,100%);max-height:52%;overflow:auto;background:rgba(7,10,22,.9);border:1px solid rgba(120,150,255,.25);border-radius:16px 16px 0 0;padding:12px 14px calc(env(safe-area-inset-bottom) + 14px);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);transform:translateY(105%);transition:transform .22s ease;-webkit-user-select:text;user-select:text}
.nx-drawer.open{transform:none}
@media(min-width:800px){.nx-drawer{top:60px;bottom:auto;max-height:calc(100% - 80px);border-radius:16px;right:12px}}
.nx-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:10px;font-size:11px;color:#8fa3c7}.nx-chip{font:inherit;color:#cfe0ff;background:rgba(120,150,255,.14);border:1px solid rgba(120,150,255,.28);border-radius:99px;padding:3px 9px;cursor:pointer;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.nx-open{margin-top:10px;width:100%;height:34px}\n.nx-drawer h3{margin:0 0 8px;font-size:15px;font-weight:600;display:flex;align-items:center;gap:8px}
.nx-drawer h3 small{font-size:10px;font-weight:500;letter-spacing:1px;text-transform:uppercase;padding:2px 7px;border-radius:99px;background:rgba(120,150,255,.18);color:#a9bdf0}
.nx-drawer h3 button{margin-left:auto}
.nx-drawer dl{margin:0;display:grid;grid-template-columns:auto 1fr;gap:5px 12px}
.nx-drawer dt{color:#7e8fb8;font-size:11px}
.nx-drawer dd{margin:0;word-break:break-word;white-space:pre-line}
.nx-drawer dd.u{color:#8794b5;font-style:italic}
.nx-empty{position:absolute;left:50%;top:58%;transform:translate(-50%,0);text-align:center;color:#7e8fb8;font-size:12px;max-width:80%;pointer-events:none}
.nx-login{position:absolute;inset:0;display:grid;place-items:center;background:rgba(2,3,10,.82);z-index:5}
.nx-login form{width:min(340px,86%);display:grid;gap:10px;padding:18px;border:1px solid rgba(120,150,255,.28);border-radius:16px;background:rgba(10,14,28,.92)}
.nx-login h2{margin:0;letter-spacing:5px;font-size:15px;color:#ffe0a8}
.nx-login input{height:46px;border-radius:10px;border:1px solid rgba(120,150,255,.35);background:#050816;color:#fff;padding:0 12px;font-size:16px;-webkit-user-select:text;user-select:text}
.nx-login .nx-btn{width:100%}
.nx-login p{margin:0;color:#ff8d9a;min-height:16px;font-size:12px}
.nx-now{display:grid;gap:5px;margin:0 0 10px;padding:8px 10px 8px 12px;border-left:2px solid var(--c,#8fa3c7);background:linear-gradient(90deg,rgba(120,150,255,.12),transparent);position:relative}
.nx-now .d{position:absolute;left:-5px;top:11px;width:8px;height:8px;border-radius:50%;background:var(--c);box-shadow:0 0 10px var(--c)}
.nx-now small{display:block;color:#7e8fb8;font-size:10px;letter-spacing:.8px;text-transform:uppercase}
.nx-now span{word-break:break-word;font-size:13px;color:#f2f6ff}.nx-now span.u{color:#8794b5;font-style:italic;font-size:12px}
.nx-tl{list-style:none;margin:12px 0 0;padding:0;font-size:11px;color:#b6c4e6}
.nx-tl li{padding:2px 0;display:flex;gap:6px;align-items:baseline}.nx-tl li.h{color:#7e8fb8;font-size:10px;letter-spacing:.8px;text-transform:uppercase;margin-bottom:2px}
.nx-tl .d{flex:none;width:6px;height:6px;border-radius:50%;background:var(--c);align-self:center;box-shadow:0 0 6px var(--c)}.nx-tl time{flex:none;color:#6f7ea6}
.nx-canvas.nx-glitch{animation:nxg .4s steps(2,end)}
@keyframes nxg{0%{transform:translate(calc(var(--g,1)*-3px),calc(var(--g,1)*1px));filter:saturate(1.6) contrast(1.15)}25%{transform:translate(calc(var(--g,1)*3px),calc(var(--g,1)*-1px))}50%{transform:translate(calc(var(--g,1)*-2px),0)}75%{transform:translate(calc(var(--g,1)*2px),calc(var(--g,1)*1px))}100%{transform:none;filter:none}}
@media(prefers-reduced-motion:reduce){.nx-canvas.nx-glitch{animation:none}.nx-feed div.cur{animation:none}}
.nx-webgl{position:absolute;inset:0;display:grid;place-items:center;padding:30px;text-align:center;color:#ff9aa6}
`;
