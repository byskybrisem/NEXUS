import {
  Group, Mesh, SphereGeometry, IcosahedronGeometry, WireframeGeometry, LineSegments, LineBasicMaterial, TorusGeometry, MeshBasicMaterial,
  ShaderMaterial, AdditiveBlending, Sprite, SpriteMaterial, CanvasTexture, Color, BackSide, FrontSide,
} from "three";
import { L } from "./layout.js";

// 3 boyutlu enerji çekirdekleri: AI-BRAIN, Claude Code, Codex (ve varsa ek sağlayıcılar).
// Çekirdek = akışkan plazma küresi + fresnel kabuğu + dönen kafes + eğik eksenli enerji halkaları + halo.
// Tüm hareket `energy` (0..1) ile ölçeklenir; energy gerçek olay tazeliğinden gelir (store.energy), burada üretilmez.
export const CORE_STYLE = {
  core: { c1: "#ffe3a0", c2: "#8a5bff", name: "AI-BRAIN" },
  claude: { c1: "#ffb86b", c2: "#ff4d1f", name: "Claude Code" },
  codex: { c1: "#8dff8a", c2: "#0f9d6a", name: "Codex" },
  other: { c1: "#a4d4a2", c2: "#3a7d6f", name: "" },
};
export const styleOf = (n) => (n.kind === "core" ? CORE_STYLE.core : CORE_STYLE[n.src] || CORE_STYLE.other);
export const radiusOf = (n) => (n.kind === "core" || n.src === "claude" || n.src === "codex" ? L.coreR : L.subCoreR);

const PLASMA_V = `varying vec3 vP; varying vec3 vN; varying vec3 vV;
  void main(){ vP=position; vec4 mv=modelViewMatrix*vec4(position,1.0); vN=normalize(normalMatrix*normal); vV=normalize(-mv.xyz); gl_Position=projectionMatrix*mv; }`;
const NOISE = `
  float h31(vec3 p){ p=fract(p*0.3183099+vec3(0.1,0.2,0.3)); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
  float vn(vec3 x){ vec3 i=floor(x), f=fract(x); f=f*f*(3.0-2.0*f);
    return mix(mix(mix(h31(i),h31(i+vec3(1,0,0)),f.x),mix(h31(i+vec3(0,1,0)),h31(i+vec3(1,1,0)),f.x),f.y),
               mix(mix(h31(i+vec3(0,0,1)),h31(i+vec3(1,0,1)),f.x),mix(h31(i+vec3(0,1,1)),h31(i+vec3(1,1,1)),f.x),f.y),f.z); }
  float fbm(vec3 p){ float a=0.5, s=0.0; for(int i=0;i<4;i++){ s+=a*vn(p); p=p*2.03+vec3(1.7,9.2,3.1); a*=0.5; } return s; }`;
const plasmaMat = (lowCost) => new ShaderMaterial({
  uniforms: { uTime: { value: 0 }, uEnergy: { value: 0.2 }, uFlash: { value: 0 }, uC1: { value: new Color() }, uC2: { value: new Color() }, uSeed: { value: 0 } },
  vertexShader: PLASMA_V,
  fragmentShader: `uniform float uTime, uEnergy, uFlash, uSeed; uniform vec3 uC1, uC2; varying vec3 vP; varying vec3 vN; varying vec3 vV; ${NOISE}
    void main(){
      vec3 p=normalize(vP)*2.1+uSeed; float t=uTime*(0.12+0.85*uEnergy);
      float n=fbm(p+vec3(t*0.8,-t*0.55,t*0.35)); ${lowCost ? "float n2=n;" : "float n2=fbm(p*2.1-vec3(t*1.1,t*0.4,-t*0.7));"}
      float veins=smoothstep(0.42,0.0,abs(n*1.4+n2*0.6-0.95));
      float flow=smoothstep(0.22,0.92,n*0.65+n2*0.55);
      float fres=pow(1.0-abs(dot(normalize(vN),normalize(vV))),2.2);
      vec3 base=mix(uC2*0.28,uC1,flow);
      vec3 col=base*(0.22+1.25*uEnergy)+uC1*veins*(0.12+0.95*uEnergy)+uC1*fres*(0.35+1.5*uEnergy)+vec3(1.0)*(uFlash*0.55+veins*0.18*uEnergy);
      float core=pow(max(dot(normalize(vN),normalize(vV)),0.0),3.0); col+=mix(uC1,vec3(1.0),0.65)*core*(0.05+0.55*uEnergy);
      gl_FragColor=vec4(col,1.0);
    }`,
});
const shellMat = () => new ShaderMaterial({
  transparent: true, depthWrite: false, blending: AdditiveBlending, side: FrontSide,
  uniforms: { uEnergy: { value: 0.2 }, uFlash: { value: 0 }, uC1: { value: new Color() } },
  vertexShader: PLASMA_V,
  fragmentShader: `uniform float uEnergy, uFlash; uniform vec3 uC1; varying vec3 vP; varying vec3 vN; varying vec3 vV;
    void main(){ float f=pow(1.0-abs(dot(normalize(vN),normalize(vV))),2.6); float a=f*(0.22+1.7*uEnergy+uFlash*1.2); gl_FragColor=vec4(uC1*a+vec3(1.0)*f*f*uFlash*0.5,1.0); }`,
});
let haloTex;
const halo = () => {
  if (haloTex) return haloTex;
  const c = document.createElement("canvas"); c.width = c.height = 128;
  const g = c.getContext("2d"), grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  [[0, "rgba(255,255,255,0.9)"], [0.25, "rgba(255,255,255,0.28)"], [0.6, "rgba(255,255,255,0.06)"], [1, "rgba(255,255,255,0)"]].forEach(([o, col]) => grad.addColorStop(o, col));
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128); haloTex = new CanvasTexture(c); return haloTex;
};

export class CoreRig {
  constructor(scene, tier = "medium") {
    this.scene = scene; this.rigs = new Map(); this.setTier(tier);
  }
  setTier(tier) {
    this.tier = tier;
    const seg = { high: [48, 32], medium: [32, 22], low: [20, 14] }[tier] || [32, 22];
    this.seg = seg; this.lattice = tier !== "low"; this.lowCost = tier !== "high";
    if (this.rigs.size) { for (const [k, r] of this.rigs) { this.scene.remove(r.group); this._dispose(r); } this.rigs.clear(); }
  }
  _dispose(r) { r.group.traverse((o) => { o.geometry?.dispose?.(); if (o.material && !(o.material.map && o.material.map === haloTex)) o.material.dispose?.(); }); }
  _make(n) {
    const st = styleOf(n), R = radiusOf(n), c1 = new Color(st.c1), c2 = new Color(st.c2), group = new Group();
    const plasma = new Mesh(new SphereGeometry(R * 0.62, this.seg[0], this.seg[1]), plasmaMat(this.lowCost));
    plasma.material.uniforms.uC1.value.copy(c1); plasma.material.uniforms.uC2.value.copy(c2); plasma.material.uniforms.uSeed.value = (n.key.length * 7.3) % 10;
    const shell = new Mesh(new SphereGeometry(R * 0.78, this.seg[0], this.seg[1]), shellMat()); shell.material.uniforms.uC1.value.copy(c1);
    group.add(plasma, shell);
    let lattice = null;
    if (this.lattice) {
      lattice = new LineSegments(new WireframeGeometry(new IcosahedronGeometry(R * 0.92, 1)), new LineBasicMaterial({ color: c1, transparent: true, opacity: 0.2, blending: AdditiveBlending, depthWrite: false }));
      group.add(lattice);
    }
    // eğik eksenli üç halka (gimbal): dış halka AI-BRAIN'de boşta bile yavaş döner
    const rings = [];
    [[1.22, 0.075, 0.45, 0.0], [1.44, 0.055, -0.85, 1.1], [1.68, 0.045, 1.2, 2.3]].forEach(([rr, tube, tilt, ph], i) => {
      const m = new Mesh(new TorusGeometry(R * rr, R * tube * 0.5, 6, this.tier === "low" ? 48 : 96), new MeshBasicMaterial({ color: i === 1 ? c2.clone().lerp(c1, 0.35) : c1, transparent: true, opacity: 0.2, blending: AdditiveBlending, depthWrite: false }));
      m.rotation.x = Math.PI / 2 + tilt * 0.35; m.rotation.y = ph; m.userData = { tilt, ph, speed: 0.5 + i * 0.37 };
      group.add(m); rings.push(m);
    });
    const sprite = new Sprite(new SpriteMaterial({ map: halo(), color: c1, transparent: true, opacity: 0.2, blending: AdditiveBlending, depthWrite: false, depthTest: false }));
    sprite.scale.setScalar(R * 6.2); sprite.renderOrder = -1; group.add(sprite);
    const sprite2 = new Sprite(new SpriteMaterial({ map: halo(), color: c2, transparent: true, opacity: 0.1, blending: AdditiveBlending, depthWrite: false, depthTest: false }));
    sprite2.scale.setScalar(R * 11); sprite2.renderOrder = -2; group.add(sprite2);
    this.scene.add(group);
    return { group, plasma, shell, lattice, rings, sprite, sprite2, R, phase: Math.random() * 6.28, e: 0.12, c1, c2 };
  }
  // nodes: görünür core/provider düğümleri. energyOf/flashOf: gerçek veriden gelen 0..1 değerler.
  update(nodes, dt, time, energyOf, flashOf) {
    const seen = new Set();
    for (const n of nodes) {
      seen.add(n.key);
      let r = this.rigs.get(n.key);
      if (!r) { r = this._make(n); this.rigs.set(n.key, r); }
      r.group.position.set(n.x, n.y, n.z);
      const target = energyOf(n), k = 1 - Math.exp(-dt * (target > r.e ? 6 : 1.6)); // hızlı yüklenir, yavaş söner
      r.e += (target - r.e) * k;
      const e = r.e, flash = Math.min(1.4, flashOf(n));
      r.phase += dt * (0.25 + 2.3 * e);
      const pu = r.plasma.material.uniforms; pu.uTime.value = time; pu.uEnergy.value = e; pu.uFlash.value = flash;
      const su = r.shell.material.uniforms; su.uEnergy.value = e; su.uFlash.value = flash;
      const breath = 1 + (0.012 + 0.03 * e) * Math.sin(time * (1.4 + 3 * e)) + flash * 0.05;
      r.plasma.scale.setScalar(breath); r.shell.scale.setScalar(breath * (1 + flash * 0.04));
      r.plasma.rotation.y += dt * (0.05 + 0.5 * e); r.plasma.rotation.x += dt * 0.03;
      if (r.lattice) { r.lattice.rotation.y -= dt * (0.08 + 0.7 * e); r.lattice.rotation.z += dt * 0.05; r.lattice.material.opacity = 0.1 + 0.5 * e + flash * 0.2; }
      r.rings.forEach((m, i) => {
        const d = m.userData; m.rotation.z += dt * d.speed * (0.18 + 2.0 * e) * (i === 1 ? -1 : 1);
        m.rotation.x = Math.PI / 2 + d.tilt * 0.35 + Math.sin(r.phase * 0.35 + d.ph) * 0.18 * (0.3 + e);
        m.material.opacity = 0.07 + (i === 0 ? 0.55 : 0.4) * e + flash * 0.25;
      });
      r.sprite.material.opacity = 0.09 + 0.45 * e + flash * 0.25; r.sprite2.material.opacity = 0.04 + 0.16 * e;
    }
    for (const [key, r] of this.rigs) if (!seen.has(key)) { this.scene.remove(r.group); this._dispose(r); this.rigs.delete(key); }
  }
  dispose() { for (const r of this.rigs.values()) { this.scene.remove(r.group); this._dispose(r); } this.rigs.clear(); }
}
