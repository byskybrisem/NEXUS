import {
  WebGLRenderer, Scene, PerspectiveCamera, Points, BufferGeometry, BufferAttribute, ShaderMaterial, LineSegments, LineBasicMaterial,
  AdditiveBlending, Color, Vector3, Sprite, SpriteMaterial, CanvasTexture, DynamicDrawUsage, Mesh, DoubleSide,
} from "three";
import { KINDS, SRC_COLOR, projectColor, PROVIDERS, OP_COLOR } from "./store.js";
import { Layout, L } from "./layout.js";
import { CoreRig, styleOf } from "./cores.js";
import { Controls } from "./controls.js";
import { FxManager } from "./fx.js";

const SHAPE = { core: 0, provider: 0, project: 2, agent: 4, subagent: 1, model: 2, task: 0, file: 0, pr: 3 };
// Dünya birimi çapı. Çekirdekler (190) normal ajan düğümünden (38) 5 kat büyüktür; çekirdekler nokta değil 3B ağdır (cores.js).
const SIZE = { core: 190, provider: 190, project: 30, agent: 34, subagent: 28, model: 20, task: 10, file: 6, pr: 14 };
// Uzaklaşınca da okunur kalsın: aygıt pikseli cinsinden en küçük çap.
const MINPX = { agent: 6, subagent: 5, project: 14, model: 7, pr: 8, task: 5 }; // alt sınır ≤ gerçek çap: çekirdek/ajan oranı ekranda da ≥5×
export const QUALITY = {
  high: { dpr: 2, stars: 2600, dust: 420, labels: 46 },
  medium: { dpr: 1.6, stars: 1300, dust: 180, labels: 30 },
  low: { dpr: 1, stars: 600, dust: 60, labels: 18 },
};
const tmp = new Color(), tmpV = new Vector3();

const COMMON_VERT = `
  uniform float uScale;
  attribute vec3 aColor; attribute float aSize; attribute float aAlpha;
  varying vec3 vColor; varying float vAlpha;
`;
const nodeMat = () => new ShaderMaterial({
  transparent: true, depthWrite: false, blending: AdditiveBlending,
  uniforms: { uScale: { value: 600 }, uTime: { value: 0 }, uPR: { value: 1 } },
  vertexShader: `
    uniform float uScale; uniform float uTime; uniform float uPR;
    attribute vec3 aColor; attribute float aSize; attribute float aShape; attribute float aHeat; attribute float aProg; attribute float aState; attribute float aMin;
    varying vec3 vColor; varying float vShape, vHeat, vProg, vState;
    void main(){
      vColor=aColor; vShape=aShape; vHeat=aHeat; vProg=aProg; vState=aState;
      vec4 mv=modelViewMatrix*vec4(position,1.0);
      gl_Position=projectionMatrix*mv;
      float live=step(0.5,aState);
      float pulse=1.0+0.09*sin(uTime*3.1+position.x*0.04+position.z*0.03)*live;
      float sz=max(aSize*pulse*uScale/max(-mv.z,1.0)*(1.0+0.5*aHeat), aHeat*15.0*uPR*step(0.5,aSize));
      gl_PointSize=min(max(sz, aMin*uPR*step(0.5,aSize)), 300.0);
    }`,
  fragmentShader: `
    varying vec3 vColor; varying float vShape, vHeat, vProg, vState;
    void main(){
      vec2 p=gl_PointCoord*2.0-1.0; float r=length(p);
      if(r>1.0) discard;
      float e=vState;                                   // ajan enerjisi 0..1; -1 = ajan değil
      float life=e<0.0?1.0:(0.28+0.72*smoothstep(0.05,0.9,e));
      vec3 c=mix(vColor, vec3(1.0), vHeat*0.55);
      float halo=exp(-r*r*3.4)*(0.42+0.60*vHeat+0.9*max(e,0.0)*0.55);
      float body=0.0;
      if(vShape<0.5) body=smoothstep(0.34,0.28,r);
      else if(vShape<1.5){ float d=abs(p.x)+abs(p.y); body=smoothstep(0.42,0.36,d); }
      else if(vShape<2.5){ body=smoothstep(0.40,0.36,r)*smoothstep(0.20,0.25,r)+smoothstep(0.12,0.08,r)*0.8; }
      else if(vShape<3.5){ float d=max(abs(p.x),abs(p.y)); body=smoothstep(0.34,0.30,d); }
      else { float d=max(abs(p.x)*0.866+abs(p.y)*0.5, abs(p.y)); body=smoothstep(0.38,0.33,d)*(0.75+0.25*smoothstep(0.0,0.3,r)); }
      vec3 col=c*(body*1.15+halo);
      if(e>0.5) col+=vec3(1.0)*smoothstep(0.16,0.0,r)*0.55*e;   // çalışan ajanın beyaz sıcak çekirdeği
      if(vProg>=0.0){
        float ang=atan(p.x,-p.y); if(ang<0.0) ang+=6.28318;
        float ring=smoothstep(0.66,0.62,r)*smoothstep(0.54,0.58,r);
        float on=step(ang/6.28318, vProg);
        col+=vec3(0.45,1.0,0.7)*ring*(0.18+0.95*on);
      }
      gl_FragColor=vec4(col*life,1.0);
    }`,
});
// Aktif ajanların etrafında dönen eğik enerji halkaları (ekran-yönlü sprite içinde 3 elips, ışıklı yay + boncuk).
const auraMat = () => new ShaderMaterial({
  transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { uScale: { value: 600 }, uPR: { value: 1 }, uTime: { value: 0 } },
  vertexShader: `uniform float uScale, uPR; attribute vec3 aColor; attribute float aSize, aE, aPh, aMin; varying vec3 vColor; varying float vE, vPh;
    void main(){ vColor=aColor; vE=aE; vPh=aPh; vec4 mv=modelViewMatrix*vec4(position,1.0); gl_Position=projectionMatrix*mv;
      float sz=aSize*uScale/max(-mv.z,1.0); float lo=aMin*uPR; gl_PointSize=aE<0.2?0.0:min(max(sz,lo),360.0); }`,
  fragmentShader: `uniform float uTime; varying vec3 vColor; varying float vE, vPh;
    void main(){
      vec2 p=gl_PointCoord*2.0-1.0; if(length(p)>1.0) discard;
      float I=0.0, work=smoothstep(0.35,0.7,vE);
      for(int k=0;k<3;k++){
        float fk=float(k), dir=(k==1)?-1.0:1.0;
        float a=uTime*(0.5+0.45*fk)*(0.35+1.15*vE)*dir+vPh+fk*2.09;
        float c=cos(a), s=sin(a); vec2 q=vec2(c*p.x+s*p.y,-s*p.x+c*p.y);
        float A=0.60+0.12*fk, B=A*(0.30+0.17*fk);
        vec2 u=q/vec2(A,B); float len=length(u)+1e-4; float f=len-1.0; vec2 g=u/(len*vec2(A,B));
        float d=abs(f)/max(length(g),1e-3); float w=0.026+0.012*fk;
        float line=exp(-d*d/(w*w));
        float ang=atan(u.y,u.x); float arc=0.30+0.70*pow(0.5+0.5*sin(ang*1.0-uTime*(2.2+fk)*dir*(0.5+vE)+fk*1.7),2.0);
        float bead=exp(-pow(mod(ang-uTime*(1.6+0.7*fk)*dir*(0.5+vE)+6.2832,6.2832)-3.1416,2.0)*3.0)*exp(-d*d/(w*w*7.0));
        I+=(line*arc+bead*2.2)*(k==0?1.0:0.55+0.45*work);
      }
      float fade=smoothstep(1.0,0.82,length(p));
      vec3 col=vColor*I*(0.55+1.25*vE)*fade+vec3(1.0)*I*0.12*fade*work;
      gl_FragColor=vec4(col,1.0);
    }`,
});

const glowMat = (fragBody) => new ShaderMaterial({
  transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { uScale: { value: 600 }, uPR: { value: 1 } },
  vertexShader: `${COMMON_VERT} uniform float uPR; attribute float aFill; attribute float aMin; varying float vFill;
    void main(){ vColor=aColor; vAlpha=aAlpha; vFill=aFill; vec4 mv=modelViewMatrix*vec4(position,1.0); gl_Position=projectionMatrix*mv; float sz=aSize*uScale/max(-mv.z,1.0); float lo=aMin*uPR; if(aMin>0.0) sz=clamp(sz,lo,lo*2.6); gl_PointSize=min(sz,420.0); }`,
  fragmentShader: `varying vec3 vColor; varying float vAlpha; varying float vFill;
    void main(){ vec2 p=gl_PointCoord*2.0-1.0; float r=length(p); if(r>1.0||vAlpha<=0.003) discard; ${fragBody} }`,
});
// Işın şeridi: ekrana dönük, uçları yumuşak, çekirdeği beyaza kaçan enerji hattı (WebGL 1 px çizgi yerine).
const ribbonMat = () => new ShaderMaterial({
  transparent: true, depthWrite: false, depthTest: false, blending: AdditiveBlending, side: DoubleSide, uniforms: { uRes: { value: [800, 600] } },
  vertexShader: `uniform vec2 uRes; attribute vec3 aOther; attribute float aSide; attribute float aEnd; attribute float aW; attribute vec3 aColor; varying vec3 vColor; varying float vV;
    void main(){
      vec4 p0=projectionMatrix*modelViewMatrix*vec4(position,1.0); vec4 p1=projectionMatrix*modelViewMatrix*vec4(aOther,1.0);
      if(p0.w<0.5||p1.w<0.5){ gl_Position=vec4(2.0,2.0,2.0,1.0); vColor=vec3(0.0); vV=0.0; return; }
      vec2 s0=p0.xy/p0.w*uRes*0.5, s1=p1.xy/p1.w*uRes*0.5; vec2 d=s1-s0; float l=length(d); d=l>0.001?d/l:vec2(1.0,0.0);
      vec2 n=vec2(-d.y,d.x); if(aEnd>0.5) n=-n;
      p0.xy+=n*aSide*aW/(uRes*0.5)*p0.w;
      gl_Position=p0; vColor=aColor; vV=aSide;
    }`,
  fragmentShader: `varying vec3 vColor; varying float vV;
    void main(){ float a=exp(-vV*vV*2.6); float core=exp(-vV*vV*16.0); float lum=max(vColor.r,max(vColor.g,vColor.b));
      gl_FragColor=vec4(vColor*a*1.45+vec3(1.0)*core*lum*1.15,1.0); }`,
});
const pulseFrag = "float g=exp(-r*r*4.5); gl_FragColor=vec4((vColor*g*2.2+vec3(1.0)*pow(g,5.0)*0.6)*vAlpha,1.0);";
const ringFrag = "float ring=smoothstep(0.16,0.0,abs(r-0.82)); float fill=exp(-r*r*5.0)*vFill; gl_FragColor=vec4(vColor*(ring+fill)*vAlpha,1.0);";

function radialTexture(stops) {
  const c = document.createElement("canvas"); c.width = c.height = 128;
  const g = c.getContext("2d"), grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  stops.forEach(([o, col]) => grad.addColorStop(o, col));
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  return new CanvasTexture(c);
}
const seeded = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

export class NexusScene {
  constructor(canvas, labelLayer, store, opts = {}) {
    this.canvas = canvas; this.labelLayer = labelLayer; this.store = store; this.opts = opts;
    this.quality = opts.quality || (matchMedia("(pointer: coarse)").matches ? "medium" : "high");
    this.q = QUALITY[this.quality];
    try {
      this.renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: "high-performance" });
    } catch { this.active = false; return; }
    this.active = true;
    this.renderer.setClearColor(0x02030a, 1);
    this.camera = new PerspectiveCamera(58, 1, 1, 9000);
    this.scene = new Scene();
    this.layout = new Layout(store);
    this.controls = new Controls(canvas, this.camera, { onTap: (x, y) => this.tap(x, y, false), onDouble: (x, y) => this.tap(x, y, true), onInteract: () => { this.userMoved = true; opts.onInteract?.(); } });
    this.controls.goalDist = this.controls.dist = 1500; this.controls.yaw = 0.14; this.controls.pitch = 0.13; // komuta merkezi: neredeyse karşıdan, hafif üstten
    this.nodeSlots = new Map(); this.labels = new Map(); this.dust = new Map(); this.glows = new Map();
    this.selected = null; this.time = 0; this.frameTimes = []; this.userMoved = false;
    this.buildStars(); this.buildNodes(); this.buildEdges(); this.buildFx(); this.buildAura(); this.cores = new CoreRig(this.scene, this.quality);
    this.nebula();
    this.resize();
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(canvas);
    this.last = performance.now();
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
    document.addEventListener("visibilitychange", this.onVis = () => { if (!document.hidden) { this.last = performance.now(); } });
  }

  // ------------------------------------------------------------ sahne parçaları
  buildStars() {
    const n = this.q.stars, pos = new Float32Array(n * 3), col = new Float32Array(n * 3), size = new Float32Array(n), a = new Float32Array(n);
    const rnd = seeded(42);
    for (let i = 0; i < n; i++) {
      const r = 2200 + rnd() * 3200, th = rnd() * 6.2832, ph = Math.acos(2 * rnd() - 1);
      pos.set([r * Math.sin(ph) * Math.cos(th), r * Math.cos(ph), r * Math.sin(ph) * Math.sin(th)], i * 3);
      tmp.setHSL(0.55 + rnd() * 0.2, 0.5, 0.65 + rnd() * 0.3); col.set([tmp.r, tmp.g, tmp.b], i * 3);
      size[i] = 5 + rnd() * rnd() * 34; a[i] = 0.25 + rnd() * 0.75;
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(pos, 3)); g.setAttribute("aColor", new BufferAttribute(col, 3));
    g.setAttribute("aSize", new BufferAttribute(size, 1)); g.setAttribute("aAlpha", new BufferAttribute(a, 1)); g.setAttribute("aFill", new BufferAttribute(new Float32Array(n).fill(1), 1));
    this.stars = new Points(g, glowMat("float g=exp(-r*r*6.0); gl_FragColor=vec4(vColor*g*vAlpha,1.0);"));
    this.stars.frustumCulled = false;
    this.scene.add(this.stars);
  }
  nebula() {
    const tex = radialTexture([[0, "rgba(255,255,255,0.55)"], [0.35, "rgba(255,255,255,0.14)"], [1, "rgba(255,255,255,0)"]]);
    this.nebulaTex = tex;
    [["#2a4bd6", [-1600, 500, -2600], 3600], ["#a93bd9", [1900, -300, -2200], 3000], ["#13a8b8", [200, -900, 2600], 3400]].forEach(([c, p, s]) => {
      const sp = new Sprite(new SpriteMaterial({ map: tex, color: c, transparent: true, opacity: 0.2, blending: AdditiveBlending, depthWrite: false }));
      sp.position.set(...p); sp.scale.set(s, s, 1); this.scene.add(sp);
    });
  }
  buildNodes() {
    this.nodeCap = 0; this.grow("node", 256);
  }
  grow(what, cap) {
    if (what === "node") {
      const old = this.nodePoints; if (old) { this.scene.remove(old); old.geometry.dispose(); }
      this.nodeCap = cap;
      const g = new BufferGeometry();
      const mk = (name, size) => { const a = new BufferAttribute(new Float32Array(cap * size), size); a.setUsage(DynamicDrawUsage); g.setAttribute(name, a); };
      mk("position", 3); mk("aColor", 3); mk("aSize", 1); mk("aShape", 1); mk("aHeat", 1); mk("aProg", 1); mk("aState", 1); mk("aMin", 1);
      this.nodePoints = new Points(g, this.nodeMaterial || (this.nodeMaterial = nodeMat()));
      this.nodePoints.frustumCulled = false; this.scene.add(this.nodePoints);
    } else {
      const old = this.edgeLines; if (old) { this.scene.remove(old); old.geometry.dispose(); }
      this.edgeCap = cap;
      const g = new BufferGeometry();
      const p = new BufferAttribute(new Float32Array(cap * 6), 3), c = new BufferAttribute(new Float32Array(cap * 6), 3);
      p.setUsage(DynamicDrawUsage); c.setUsage(DynamicDrawUsage);
      g.setAttribute("position", p); g.setAttribute("color", c);
      this.edgeLines = new LineSegments(g, this.edgeMaterial || (this.edgeMaterial = new LineBasicMaterial({ vertexColors: true, transparent: true, blending: AdditiveBlending, depthWrite: false })));
      this.edgeLines.frustumCulled = false; this.scene.add(this.edgeLines);
    }
  }
  buildEdges() { this.edgeCap = 0; this.grow("edge", 512); }
  buildFx() {
    this.fx = new FxManager({ tier: this.quality, reduce: !!this.opts.reduceMotion, onGlitch: (p) => this.opts.onGlitch?.(p) });
    const o = this.fx.out, dyn = (arr, n) => { const a = new BufferAttribute(arr, n); a.setUsage(DynamicDrawUsage); return a; };
    const points = (src, frag) => {
      const g = new BufferGeometry();
      g.setAttribute("position", dyn(src.pos, 3)); g.setAttribute("aColor", dyn(src.col, 3)); g.setAttribute("aSize", dyn(src.size, 1)); g.setAttribute("aAlpha", dyn(src.alpha, 1)); g.setAttribute("aFill", dyn(src.fill, 1)); g.setAttribute("aMin", dyn(src.min, 1));
      const p = new Points(g, glowMat(frag)); p.frustumCulled = false; p.renderOrder = 3; this.scene.add(p); return p;
    };
    this.pulsePoints = points(o.pts, pulseFrag);
    this.ringPoints = points(o.rings, ringFrag);
    const g = new BufferGeometry(), r = o.rib;
    g.setAttribute("position", dyn(r.pos, 3)); g.setAttribute("aOther", dyn(r.other, 3)); g.setAttribute("aSide", dyn(r.side, 1)); g.setAttribute("aEnd", dyn(r.end, 1)); g.setAttribute("aW", dyn(r.w, 1)); g.setAttribute("aColor", dyn(r.col, 3));
    g.setIndex(new BufferAttribute(r.index, 1));
    this.ribbon = new Mesh(g, ribbonMat()); this.ribbon.frustumCulled = false; this.ribbon.renderOrder = 2; this.scene.add(this.ribbon);
    this.materials = [this.nodeMaterial, this.pulsePoints.material, this.ringPoints.material, this.stars.material];
  }
  buildAura() {
    const n = 40, F = (k) => new Float32Array(n * k), g = new BufferGeometry();
    this.aura = { pos: F(3), col: F(3), size: F(1), e: F(1), ph: F(1), min: F(1), count: 0 };
    const dyn = (a, k) => { const b = new BufferAttribute(a, k); b.setUsage(DynamicDrawUsage); return b; };
    g.setAttribute("position", dyn(this.aura.pos, 3)); g.setAttribute("aColor", dyn(this.aura.col, 3)); g.setAttribute("aSize", dyn(this.aura.size, 1));
    g.setAttribute("aE", dyn(this.aura.e, 1)); g.setAttribute("aPh", dyn(this.aura.ph, 1)); g.setAttribute("aMin", dyn(this.aura.min, 1));
    this.auraPoints = new Points(g, auraMat()); this.auraPoints.frustumCulled = false; this.auraPoints.renderOrder = 2; this.scene.add(this.auraPoints);
    this.materials.push(this.auraPoints.material);
  }
  ensureDust(project) {
    if (this.dust.has(project.key) || !this.q.dust) return;
    const n = this.q.dust, rnd = seeded([...project.key].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 2147483647, 7) || 7);
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), size = new Float32Array(n), a = new Float32Array(n);
    const base = new Color(projectColor(project.label));
    for (let i = 0; i < n; i++) {
      const arm = i % 3, r = 14 + Math.pow(rnd(), 0.7) * (L.projR - 14), ang = arm * 2.094 + r * 0.045 + (rnd() - 0.5) * 0.7;
      pos.set([Math.cos(ang) * r, (rnd() - 0.5) * 12 * (1 - r / (L.projR + 20)), Math.sin(ang) * r], i * 3);
      tmp.copy(base).lerp(new Color("#ffffff"), rnd() * 0.5); col.set([tmp.r, tmp.g, tmp.b], i * 3);
      size[i] = 3 + rnd() * 9; a[i] = 0.12 + rnd() * 0.35;
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(pos, 3)); g.setAttribute("aColor", new BufferAttribute(col, 3));
    g.setAttribute("aSize", new BufferAttribute(size, 1)); g.setAttribute("aAlpha", new BufferAttribute(a, 1)); g.setAttribute("aFill", new BufferAttribute(new Float32Array(n).fill(1), 1));
    const m = glowMat("float g=exp(-r*r*5.0); gl_FragColor=vec4(vColor*g*vAlpha,1.0);");
    m.uniforms.uCenter = { value: new Vector3() }; m.uniforms.uTime = { value: 0 };
    m.vertexShader = `${COMMON_VERT} uniform vec3 uCenter; uniform float uTime; attribute float aFill; varying float vFill;
      void main(){ vColor=aColor; vAlpha=aAlpha; vFill=aFill; float rad=length(position.xz); float w=uTime*0.16/(0.6+rad*0.02); float c=cos(w), s=sin(w);
        vec3 p=vec3(position.x*c-position.z*s, position.y, position.x*s+position.z*c)+uCenter; vec4 mv=modelViewMatrix*vec4(p,1.0); gl_Position=projectionMatrix*mv; gl_PointSize=min(aSize*uScale/max(-mv.z,1.0),120.0); }`;
    const pts = new Points(g, m); pts.frustumCulled = false; this.scene.add(pts);
    const glow = new Sprite(new SpriteMaterial({ map: this.nebulaTex, color: projectColor(project.label), transparent: true, opacity: 0.2, blending: AdditiveBlending, depthWrite: false }));
    glow.scale.set(L.projR * 2.6, L.projR * 2.6, 1); this.scene.add(glow);
    this.dust.set(project.key, { pts, glow });
  }

  // ------------------------------------------------------------ efektler
  // Store'dan gelen canlı efektleri yöneticiye verir. Gizli sekmede biriktirilmez (dönüşte bayat animasyon olmaz).
  effect(f) {
    if (document.hidden) return;
    const now = performance.now(), store = this.store;
    const r = this.fx.spawn(f, now);
    if (!f.late && (f.type === "shock" || (f.type === "test" && !f.ok))) { const n = store.nodes.get(f.at || f.from); if (n) n.shock = now; }
    if (f.type === "spawn" && !f.late) { const n = store.nodes.get(f.at); if (n) n.born = store.now(); }
    return r;
  }
  // Aktif alt ajanlar için ebeveyn–çocuk bağı: durumdan türetilir (yeniden bağlanınca da doğru), biten/uyuyan bağ çözülür.
  syncBonds(t) {
    const list = this.store.activeBonds();
    this.fx.syncBonds(list, t);
  }

  // ------------------------------------------------------------ seçim ve kamera
  tap(x, y, dbl) {
    const key = this.pick(x, y);
    if (!key) { this.select(null); if (dbl) this.fit(); return; }
    this.select(key);
    this.focus(key);
  }
  pick(x, y) {
    let best = null, bd = Infinity; const w = this.canvas.clientWidth, h = this.canvas.clientHeight, v = new Vector3();
    for (const n of this.store.nodes.values()) {
      if (n.x === undefined || !this.store.isVisible(n.key)) continue;
      v.set(n.x, n.y, n.z).project(this.camera);
      if (v.z > 1) continue;
      const sx = (v.x * 0.5 + 0.5) * w, sy = (-v.y * 0.5 + 0.5) * h;
      const big = n.kind === "core" || n.kind === "provider";
      const reach = big ? Math.max(40, (L.coreR * 1.05 * this.pxScale) / this.renderer.getPixelRatio() / Math.max(1, this.camera.position.distanceTo(tmpV.set(n.x, n.y, n.z)))) : 26 + (n.kind === "file" ? 0 : 8);
      const d = Math.hypot(sx - x, sy - y);
      const score = d - (n.kind === "file" ? 0 : 10);
      if (d < reach && score < bd) { bd = score; best = n.key; }
    }
    return best;
  }
  select(key) { this.selected = key; if (!key) { this.controls.follow = null; this.controls.followFn = null; } /* seçim kalkınca kamera düğümü izlemeyi bırakır */ this.opts.onSelect?.(key ? this.store.nodes.get(key) : null); }
  focus(key) {
    const n = this.store.nodes.get(key); if (!n) return;
    const dist = n.kind === "core" || n.kind === "provider" ? 360 : n.kind === "project" ? 300 : n.kind === "file" ? 120 : 170;
    this.controls.focus({ x: n.x, y: n.y, z: n.z }, dist, () => { const m = this.store.nodes.get(key); return m && { x: m.x, y: m.y, z: m.z }; });
  }
  // Kamera düzlemine izdüşüm sınırlarına göre sığdırır: portrede dikey, yatayda yatay uzantı belirleyicidir.
  fit() {
    const ns = [...this.store.nodes.values()].filter((n) => n.x !== undefined && this.store.isVisible(n.key));
    if (!ns.length) return;
    const c = this.controls, cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch);
    const R = [cy, 0, -sy], U = [-sp * sy, cp, -sp * cy], F = [-cp * sy, -sp, -cp * cy];
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (const n of ns) {
      const rad = n.kind === "core" || n.kind === "provider" ? L.coreR * 1.9 : n.kind === "project" ? L.projR + 20 : n.kind === "file" ? 8 : 34;
      const px = n.x * R[0] + n.y * R[1] + n.z * R[2], py = n.x * U[0] + n.y * U[1] + n.z * U[2], pz = n.x * F[0] + n.y * F[1] + n.z * F[2];
      x0 = Math.min(x0, px - rad); x1 = Math.max(x1, px + rad); const lp = n.kind === "core" || n.kind === "provider" ? 240 : 60; y0 = Math.min(y0, py - rad - lp); y1 = Math.max(y1, py + rad + lp); z0 = Math.min(z0, pz - rad); z1 = Math.max(z1, pz + rad);
    }
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, mz = (z0 + z1) / 2;
    const vf = (this.camera.fov * Math.PI) / 180, hf = 2 * Math.atan(Math.tan(vf / 2) * this.camera.aspect);
    // HUD (üst çubuk + özet) ve alt olay şeridi için kenar boşluğu
    const H = this.canvas.clientHeight || 844, top = (this.hud?.top || 0) / H, bot = (this.hud?.bottom || 0) / H, free = Math.max(0.4, 1 - top - bot);
    const visH = ((y1 - y0) * 1.04) / free, dist = Math.max(((x1 - x0) / 2) * 1.04 / Math.tan(hf / 2), visH / 2 / Math.tan(vf / 2)) + (z1 - z0) / 2;
    const vh = 2 * Math.tan(vf / 2) * Math.max(1, dist - (z1 - z0) / 2), myT = my + ((top - bot) / 2) * vh; // içerik HUD bandının altında kalsın
    this.userMoved = false;
    this.controls.focus({ x: mx * R[0] + myT * U[0] + mz * F[0], y: mx * R[1] + myT * U[1] + mz * F[1], z: mx * R[2] + myT * U[2] + mz * F[2] }, Math.min(6200, Math.max(500, dist)));
  }

  // ------------------------------------------------------------ çerçeve
  resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight; if (!w || !h) return;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.q.dpr));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.layout.setPortrait(h > w * 1.05);
    const scale = (h * this.renderer.getPixelRatio()) / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    for (const m of this.materials || []) { m.uniforms.uScale.value = scale; if (m.uniforms.uPR) m.uniforms.uPR.value = this.renderer.getPixelRatio(); }
    for (const d of this.dust.values()) d.pts.material.uniforms.uScale.value = scale;
    if (this.ribbon) this.ribbon.material.uniforms.uRes.value = [w, h];
    this.pxScale = scale;
  }
  setHud(top, bottom) { this.hud = { top, bottom }; }
  setInset(x, y) { this.insetGoal = { x, y }; }
  applyInset(dt) {
    const g = this.insetGoal || { x: 0, y: 0 }, cur = this.inset || (this.inset = { x: 0, y: 0 });
    const k = 1 - Math.exp(-dt * 7); cur.x += (g.x - cur.x) * k; cur.y += (g.y - cur.y) * k;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (Math.abs(cur.x) + Math.abs(cur.y) < 0.5 && !g.x && !g.y) { if (this.camera.view) this.camera.clearViewOffset(); }
    else this.camera.setViewOffset(w, h, cur.x, cur.y, w, h);
  }
  adapt(dt) {
    this.frameTimes.push(dt); if (this.frameTimes.length < 150) return;
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length; this.frameTimes = [];
    this.avgFrameMs = avg * 1000;
    const order = ["high", "medium", "low"], i = order.indexOf(this.quality);
    if (avg > 0.034 && i < 2 && !this.opts.lockQuality) { this.quality = order[i + 1]; this.q = QUALITY[this.quality]; this.fx.setTier(this.quality); this.cores.setTier(this.quality); this.resize(); this.opts.onQuality?.(this.quality); for (const d of this.dust.values()) d.pts.visible = this.q.dust > 100; }
  }
  loop(t) {
    this.raf = requestAnimationFrame(this.loop);
    if (document.hidden || !this.active) return;
    const dt = Math.min(0.1, (t - this.last) / 1000); this.last = t; this.time += dt; this.dtLast = dt;
    this.adapt(dt);
    this.store.tick();
    this.layout.step();
    // Kamera olaylarla kendiliğinden oynamaz: yalnız ilk yüklemede (kullanıcı dokunmadıysa) sığdırılır; sonrası kullanıcıya aittir.
    this.controls.update(dt);
    this.applyInset(dt);
    if (t - (this.bondAt || 0) > 250) { this.bondAt = t; this.syncBonds(t); }
    this.updateNodes(t);
    this.updateEdges();
    this.updateFx(t);
    this.updateLabels();
    for (const m of this.materials) if (m.uniforms.uTime) m.uniforms.uTime.value = this.time;
    this.renderer.render(this.scene, this.camera);
    this.frames = (this.frames || 0) + 1;
  }
  nodeVisual(n, t) {
    const store = this.store, st = store.status(n);
    let color = n.kind === "project" ? projectColor(n.label) : n.kind === "provider" ? SRC_COLOR[n.src] || KINDS[n.kind].color : KINDS[n.kind].color;
    let energy = -1;
    if (n.kind === "agent" || n.kind === "subagent") { color = store.identity(n).color; energy = store.energy(n); } // renk yalnız doğrulanmış modelden: Opus mor, Sonnet turkuaz
    if (n.kind === "file") color = n.lastOp === "write" && n.heat > 0.05 ? OP_COLOR.write : n.heat > 0.05 ? OP_COLOR.read : n.sub === "note" ? "#f3d98b" : "#8fa3c7";
    if (n.kind === "pr") color = n.state === "merged" ? "#c6a2ff" : n.state === "closed" ? "#8a8fa5" : "#8bd0ff";
    if (n.shock && t - n.shock < 900) color = "#ff4d5e";
    let size = SIZE[n.kind];
    if (n.kind === "project") size += Math.min(10, Math.sqrt(Math.max(n.files?.size || 0, n.graph?.nodes || 0)));
    if (n.kind === "file") size += Math.min(4, (n.readers + n.writers) * 0.4) + (n.sub === "note" ? 3 : 0);
    const age = (store.now() - n.born) / 700; size *= age < 1 ? 1 - Math.pow(1 - Math.max(0, age), 3) * 0.999 + 0.001 : 1;
    if (n.key === this.selected) size *= 1.25;
    if (n.kind === "core" || n.kind === "provider") size = 0; // çekirdekler 3B ağdır (CoreRig)
    const prog = (n.kind === "agent" || n.kind === "subagent") && n.plan && n.plan.total ? n.plan.done / n.plan.total : -1;
    return { color, size, state: energy, prog, min: MINPX[n.kind] || 0 };
  }
  updateNodes(t) {
    const nodes = [...this.store.nodes.values()].filter((n) => n.x !== undefined && this.store.isVisible(n.key));
    if (nodes.length > this.nodeCap) this.grow("node", Math.ceil(nodes.length * 1.5));
    const A = this.nodePoints.geometry.attributes, off = { x: 0, y: 0, z: 0 }, au = this.aura; au.count = 0;
    const big = [];
    nodes.forEach((n, i) => {
      if (this.fx.offsetOf(n.key, t, off)) A.position.setXYZ(i, n.x + off.x, n.y + off.y, n.z + off.z); else A.position.setXYZ(i, n.x, n.y, n.z);
      const v = this.nodeVisual(n, t); tmp.set(v.color);
      const isBig = n.kind === "core" || n.kind === "provider"; if (isBig) big.push(n);
      A.aColor.setXYZ(i, tmp.r, tmp.g, tmp.b); A.aSize.setX(i, v.size); A.aShape.setX(i, SHAPE[n.kind]); A.aHeat.setX(i, isBig ? 0 : n.heat + this.fx.heatOf(n.key, t) + (n.key === this.selected ? 0.4 : 0)); A.aProg.setX(i, v.prog); A.aState.setX(i, v.state); A.aMin.setX(i, v.min);
      if ((n.kind === "agent" || n.kind === "subagent") && v.state >= 0.2 && au.count < 40) { // enerji halkaları: gerçek olay tazeliğiyle aktif ajanlarda
        const k = au.count++;
        au.pos[k * 3] = n.x; au.pos[k * 3 + 1] = n.y; au.pos[k * 3 + 2] = n.z; au.col[k * 3] = tmp.r; au.col[k * 3 + 1] = tmp.g; au.col[k * 3 + 2] = tmp.b;
        au.size[k] = v.size * 3.6; au.e[k] = v.state; au.ph[k] = (n.key.length * 1.3 + n.key.charCodeAt(n.key.length - 1)) % 6.28; au.min[k] = n.kind === "agent" ? 56 : 44;
      }
      if (n.kind === "project") { this.ensureDust(n); const d = this.dust.get(n.key); if (d) { d.pts.material.uniforms.uCenter.value.set(n.x, n.y, n.z); d.pts.material.uniforms.uTime.value = this.time; d.glow.position.set(n.x, n.y, n.z); d.glow.material.opacity = 0.12 + Math.min(0.2, (n.activeSessions || 0) * 0.1); } }
    });
    this.nodeIndex = nodes;
    this.nodePoints.geometry.setDrawRange(0, nodes.length);
    for (const k of Object.keys(A)) A[k].needsUpdate = true;
    const ag = this.auraPoints.geometry; ag.setDrawRange(0, au.count); for (const k of Object.keys(ag.attributes)) ag.attributes[k].needsUpdate = true;
    const store = this.store, nowT = t;
    this.cores.update(big, this.dtLast || 0.016, this.time, (n) => store.energy(n), (n) => n.heat * 0.6 + this.fx.heatOf(n.key, nowT) * 0.7);
  }
  updateEdges() {
    const edges = [...this.store.edges.values()].filter((e) => this.store.nodes.get(e.a)?.x !== undefined && this.store.nodes.get(e.b)?.x !== undefined && this.store.isVisible(e.a) && this.store.isVisible(e.b));
    if (edges.length > this.edgeCap) this.grow("edge", Math.ceil(edges.length * 1.5));
    const P = this.edgeLines.geometry.attributes.position, C = this.edgeLines.geometry.attributes.color;
    edges.forEach((e, i) => {
      const a = this.store.nodes.get(e.a), b = this.store.nodes.get(e.b);
      P.setXYZ(i * 2, a.x, a.y, a.z); P.setXYZ(i * 2 + 1, b.x, b.y, b.z);
      const base = e.kind === "structure" || e.kind === "spine" ? 0.2 : e.kind === "uses" ? 0.1 : e.kind === "contain" ? 0.07 : e.kind === "ref" ? (e.conf ? 0.1 : 0.17) : 0.1;
      let mult = base + e.heat * 1.1;
      tmp.set(e.heat > 0.02 && e.color ? e.color : "#4a5f9a");
      if (e.kind === "spine" && (a.kind === "provider" || b.kind === "provider")) { const pv = a.kind === "provider" ? a : b; tmp.set(SRC_COLOR[pv.src] || "#4a5f9a"); mult = 0.12 + 0.55 * this.store.energy(pv); } // merkez → merkez enerji hattı: sağlayıcı çalışıyorsa parlar
      tmp.multiplyScalar(mult);
      C.setXYZ(i * 2, tmp.r, tmp.g, tmp.b); C.setXYZ(i * 2 + 1, tmp.r, tmp.g, tmp.b);
    });
    this.edgeLines.geometry.setDrawRange(0, edges.length * 2);
    P.needsUpdate = C.needsUpdate = true;
  }
  updateFx(t) {
    this.fx.step(t, { get: (key) => this.store.isVisible(key) ? this.store.nodes.get(key) : undefined });
    const o = this.fx.out;
    const set = (mesh, count, mult = 1) => { mesh.geometry.setDrawRange(0, count * mult); for (const a of Object.values(mesh.geometry.attributes)) a.needsUpdate = true; if (mesh.geometry.index) mesh.geometry.index.needsUpdate = false; };
    set(this.pulsePoints, o.pts.count); set(this.ringPoints, o.rings.count); set(this.ribbon, o.rib.segs, 6);
  }

  // ------------------------------------------------------------ etiketler (HTML): gerçek ad, model, durum
  // Etiket: {a: ad, chip: rol/durum rozeti, b: alt satır, st: durum, rc: rozet rengi, place}. Kimlik yalnız doğrulanmış modelden.
  labelText(n, detail = true) {
    const store = this.store, t = store.now();
    if (n.kind === "provider" || n.kind === "core") {
      const e = store.energy(n, t), on = e > 0.5;
      if (n.kind === "core") return { a: "AI-BRAIN", chip: on ? "AKTİF" : "SAKİN", b: on ? "bellek kullanılıyor" : "ortak hafıza", st: on ? "active" : "idle", rc: on ? "#ffe3a0" : "#8fa3c7", place: "below" };
      const count = store.providerActive(n.key);
      const subs = [...store.nodes.values()].filter((a) => a.kind === "subagent" && a.src === n.src && store.isVisible(a.key) && store.status(a, t) === "active").length;
      const name = (PROVIDERS[n.src] || n.label).toUpperCase();
      return { a: name, chip: count ? "ÇALIŞIYOR" : "BOŞTA", b: count ? `${count} oturum${subs ? " · " + subs + " alt ajan" : ""}` : "çalışan oturum yok", st: count ? "active" : "idle", rc: count ? "#5dff9a" : "#8fa3c7", place: this.layout.portrait && n.y < 0 ? "below" : "above" };
    }
    if (n.kind === "agent" || n.kind === "subagent") {
      const id = store.identity(n), st = store.status(n, t), e = store.energy(n, t);
      const stateTxt = { active: e >= 0.5 ? "çalışıyor" : "bekliyor", idle: "boşta", stale: "etkinlik yok", ended: "bitti", failed: "başarısız", unknown: "?" }[st];
      const plan = n.plan?.total ? ` · plan ${n.plan.done}/${n.plan.total}` : "";
      const hot = n.now && st === "active" && t - n.now.at < 6000;
      const a = id.verified ? (id.name || "").toUpperCase() : n.kind === "subagent" ? "ALT AJAN" : "OTURUM";
      // Rozet kimlik + durum: aktif olmayan (boşta/etkinlik yok/bitti) ajan rolünü korur ama durumu açıkça yazar.
      const base = id.verified ? (id.role ? id.role.toLocaleUpperCase("tr-TR") : n.kind === "subagent" ? "ALT AJAN" : "") : "MODEL DOĞRULANMADI";
      const stChip = { idle: "BOŞTA", stale: "ETKİNLİK YOK", ended: "BİTTİ", failed: "BAŞARISIZ", unknown: "BİLİNMİYOR" }[st];
      const mi = n.kind === "subagent" ? store.modelInfo(n, false) : null;
      const chip0 = stChip ? (base ? base + " · " + stChip : stChip) : base;
      const chip = mi && mi.mismatch ? "MODEL FARKLI · " + chip0 : chip0;
      const who = n.kind === "subagent" ? (n.label && !/^Alt ajan /.test(n.label) ? n.label : "alt ajan") : n.project;
      const act = hot ? `▸ ${n.now.text.replace(/ · [^ ·]*\/([^/ ]+)$/, " · $1").slice(0, 34)}` : `${stateTxt}${plan}`;
      const par = n.kind === "subagent" ? store.nodes.get(n.parent) : null;
      const rg = mi && detail && (mi.requested || mi.actual) ? ` · İstenen: ${mi.requested || "?"} · Gerçek: ${mi.actual || "doğrulanmadı"}` : "";
      return { a, chip, b: detail ? `${who} · ${act}${rg}` : "", st, rc: id.color, place: par ? (n.x >= par.x ? "right" : "left") : "below" };
    }
    if (n.kind === "project") return { a: n.label, b: n.activeSessions ? `${n.activeSessions} aktif ajan` : "", place: "below" };
    if (n.kind === "model") return { a: n.label, b: PROVIDERS[n.src] || "", place: "below" };
    if (n.kind === "pr") return { a: n.label, b: n.state || "", place: "below" };
    if (n.kind === "task") return { a: n.label, b: n.ended ? "tamam" : "sürüyor", place: "below" };
    return { a: n.label, b: "", place: "below" };
  }
  updateLabels() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight, v = new Vector3(), want = [], cssScale = this.pxScale / this.renderer.getPixelRatio();
    for (const n of this.nodeIndex || []) {
      v.set(n.x, n.y, n.z).project(this.camera);
      if (v.z > 1 || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05) continue;
      const important = (n.kind !== "file" && n.kind !== "task") || n.sub === "note";
      const near = n.kind === "file" && (n.heat > 0.15 || n.key === this.selected || this.controls.dist < 220);
      const task = n.kind === "task" && !n.ended;
      if (!(important || near || task || n.key === this.selected)) continue;
      const prio = (n.key === this.selected ? 100 : 0) + { core: 70, provider: 68, project: 40, agent: 55, subagent: 50, model: 20, pr: 15, task: 12, file: 8 }[n.kind] + n.heat * 10 - v.z * 4;
      want.push({ n, x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h, prio });
    }
    want.sort((a, b) => b.prio - a.prio);
    const used = new Set(), taken = [], rects = [];
    for (const it of want.slice(0, this.q.labels)) {
      const big = it.n.kind === "core" || it.n.kind === "provider", ag = it.n.kind === "agent" || it.n.kind === "subagent";
      // çakışma önleme: büyük merkez ve ajan etiketleri her zaman kalır; diğerleri daha öncelikli etiketin yakınında gizlenir
      if (!big && !ag && it.n.key !== this.selected && taken.some((t) => Math.abs(t.x - it.x) < (it.n.kind === "file" || it.n.kind === "task" ? 80 : 118) && Math.abs(t.y - it.y) < 36)) continue;
      taken.push(it);
      const key = it.n.key; used.add(key);
      let el = this.labels.get(key);
      if (!el) { el = document.createElement("div"); el.className = "nx-label nx-" + it.n.kind; el.innerHTML = "<b></b><em></em><i></i>"; this.labelLayer.appendChild(el); this.labels.set(key, el); }
      const detail = key === this.selected || this.controls.dist < 1000, lt = this.labelText(it.n, detail), sig = [lt.a, lt.chip, lt.b, lt.st, lt.rc].join("|");
      if (el._sig !== sig) { el._sig = sig; el.children[0].textContent = lt.a; el.children[1].textContent = lt.chip || ""; el.children[1].style.display = lt.chip ? "" : "none"; el.children[2].textContent = lt.b; el.children[2].style.display = lt.b ? "" : "none"; el.dataset.state = lt.st || ""; el.style.setProperty("--rc", lt.rc || "#8fa3c7"); }
      const dist = Math.max(1, this.camera.position.distanceTo(tmpV.set(it.n.x, it.n.y, it.n.z)));
      const rpx = big ? (it.n.kind === "provider" && it.n.src !== "claude" && it.n.src !== "codex" ? L.subCoreR : L.coreR) * 1.18 * cssScale / dist : Math.max((SIZE[it.n.kind] || 10) * 0.5 * cssScale / dist, (MINPX[it.n.kind] || 4) * 0.55);
      const off = Math.min(150, rpx + 8), above = lt.place === "above";
      // Etiket kutusu çakışma çözümü: önce merkez etiketleri yerleşir; ajan etiketi çakışırsa aşağı kayar (en çok 4 adım).
      const bw = big ? 170 : 104, bh = big ? 62 : lt.b ? 60 : 40, side = lt.place === "right" || lt.place === "left";
      let lx = it.x - bw / 2, ly = above ? it.y - off - bh : it.y + off;
      if (side) { ly = it.y - bh / 2; lx = lt.place === "right" ? it.x + rpx + 7 : it.x - rpx - 7 - bw; }
      const hit = (y) => rects.some((r) => lx < r.x + r.w && r.x < lx + bw && y < r.y + r.h && r.y < y + bh);
      if (ag) for (let k = 0; k < 2 && hit(ly); k++) ly += bh + 3; // ajan etiketleri en çok 2 adım kayar
      const hideIt = it.n.kind === "project" && it.n.key !== this.selected && hit(ly); // proje etiketi çakışırsa gizlenir (ajan/merkez önceliklidir)
      el.style.display = hideIt ? "none" : "";
      if (!hideIt) rects.push({ x: lx, y: ly, w: bw, h: bh });
      el.style.textAlign = side ? (lt.place === "right" ? "left" : "right") : "center";
      el.style.transform = side ? `translate3d(${Math.round(lx)}px,${Math.round(ly)}px,0)` : `translate3d(${Math.round(it.x)}px,${Math.round(ly)}px,0) translate(-50%,0)`;
      el.classList.toggle("sel", key === this.selected);
    }
    for (const [key, el] of this.labels) if (!used.has(key)) { el.remove(); this.labels.delete(key); }
  }
  dispose() {
    cancelAnimationFrame(this.raf); this.ro?.disconnect(); document.removeEventListener("visibilitychange", this.onVis);
    this.labels.forEach((el) => el.remove());
    this.cores?.dispose(); this.renderer?.dispose();
  }
}
