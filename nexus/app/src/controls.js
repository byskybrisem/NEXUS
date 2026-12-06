// Dokunmatik ve fare ile orbit / yakınlaştırma / kaydırma. Hedef ve mesafe yumuşakça hedefe doğru ilerler.
export class Controls {
  constructor(el, camera, opts = {}) {
    this.el = el; this.camera = camera; this.onTap = opts.onTap || (() => {}); this.onDouble = opts.onDouble || (() => {}); this.onInteract = opts.onInteract || (() => {});
    this.target = { x: 0, y: 0, z: 0 }; this.goal = { x: 0, y: 0, z: 0 };
    this.yaw = 0.6; this.pitch = 0.35; this.dist = 900; this.goalDist = 900; this.vYaw = 0; this.vPitch = 0;
    this.follow = null; this.followFn = null; this.lastInput = performance.now(); this.autoRotate = !!opts.autoRotate; // kamera kendiliğinden dönmez: kullanıcı kontrolü bozulmaz
    this.pointers = new Map(); this.down = null; this.lastTap = 0;
    el.style.touchAction = "none";
    this.bind();
  }
  bind() {
    const el = this.el;
    const pos = (e) => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    el.addEventListener("pointerdown", (e) => {
      el.setPointerCapture?.(e.pointerId);
      this.pointers.set(e.pointerId, pos(e));
      this.touch();
      this.down = this.pointers.size === 1 ? { ...pos(e), t: performance.now(), moved: 0 } : null;
      this.gesture = this.pointers.size === 2 ? this.measure() : null;
      if (this.gesture) { this.gesture0 = this.gesture; this.gestureDist = this.dist; }
    });
    el.addEventListener("pointermove", (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      const prev = this.pointers.get(e.pointerId), cur = pos(e);
      this.pointers.set(e.pointerId, cur);
      this.touch();
      if (this.pointers.size === 1) {
        const dx = cur.x - prev.x, dy = cur.y - prev.y;
        if (this.down) this.down.moved += Math.abs(dx) + Math.abs(dy);
        if (e.shiftKey || e.buttons === 2) this.pan(dx, dy);
        else { this.vYaw = -dx * 0.0052; this.vPitch = dy * 0.0052; this.yaw += this.vYaw; this.pitch = clamp(this.pitch + this.vPitch, -1.45, 1.45); }
      } else if (this.pointers.size === 2 && this.gesture) {
        const g = this.measure();
        this.goalDist = clamp(this.gestureDist * (this.gesture0.d / Math.max(g.d, 1)), 40, 4200);
        this.dist = this.goalDist;
        this.pan(g.cx - this.gesture.cx, g.cy - this.gesture.cy);
        this.gesture = g;
      }
    });
    const up = (e) => {
      const had = this.pointers.has(e.pointerId);
      this.pointers.delete(e.pointerId);
      if (!had) return;
      if (this.down && this.pointers.size === 0 && this.down.moved < 9 && performance.now() - this.down.t < 450) {
        const now = performance.now(), p = this.down;
        if (now - this.lastTap < 320) { this.onDouble(p.x, p.y); this.lastTap = 0; } else { this.onTap(p.x, p.y); this.lastTap = now; }
      }
      this.down = null; this.gesture = null;
      if (this.pointers.size === 1) { this.gesture = null; }
      this.gestureDist = this.dist;
    };
    el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", (e) => { e.preventDefault(); this.touch(); this.goalDist = clamp(this.goalDist * Math.exp(e.deltaY * 0.0012), 40, 4200); }, { passive: false });
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    this.gestureDist = this.dist;
  }
  measure() {
    const [a, b] = [...this.pointers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  }
  touch() { this.lastInput = performance.now(); this.follow = this.pointers.size > 1 ? null : this.follow; this.onInteract(); }
  pan(dx, dy) {
    const k = this.dist * 0.0016, c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    this.goal.x -= (c * dx) * k; this.goal.z -= (-s * dx) * k;
    this.goal.y += dy * k;
    this.follow = null;
  }
  focus(pos, dist, followFn) { this.goal = { ...pos }; if (dist) this.goalDist = dist; this.followFn = followFn || null; this.follow = followFn ? true : null; }
  update(dt) {
    if (this.followFn && this.follow) { const p = this.followFn(); if (p) this.goal = { ...p }; }
    const k = 1 - Math.exp(-dt * 5.5);
    for (const a of ["x", "y", "z"]) this.target[a] += (this.goal[a] - this.target[a]) * k;
    this.dist += (this.goalDist - this.dist) * k;
    if (this.pointers.size === 0) {
      this.vYaw *= 0.92; this.vPitch *= 0.92;
      this.yaw += this.vYaw * 0.6; this.pitch = clamp(this.pitch + this.vPitch * 0.6, -1.45, 1.45);
      if (this.autoRotate && performance.now() - this.lastInput > 9000) this.yaw += dt * 0.035;
    }
    const cp = Math.cos(this.pitch);
    this.camera.position.set(this.target.x + this.dist * cp * Math.sin(this.yaw), this.target.y + this.dist * Math.sin(this.pitch), this.target.z + this.dist * cp * Math.cos(this.yaw));
    this.camera.lookAt(this.target.x, this.target.y, this.target.z);
  }
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
