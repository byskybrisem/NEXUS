// AI-BRAIN NEXUS — Obsidian eklentisi. Görünüm, PWA ile aynı 3D çekirdeği (app/src/app.js) bağlar;
// yalnız taşıma katmanı farklıdır: /native WebSocket, alt protokol ["nexus-v2","auth.<anahtar>"].
// Görüntüleme anahtarı yalnız bellekte tutulur, diske yazılmaz.
import { ItemView, Plugin, PluginSettingTab, Setting } from "obsidian";
import { mountNexus } from "../../app/src/app.js";
import { Connection } from "../../app/src/connection.js";

const VIEW = "nexus-operations-3d";
const ENDPOINT = "ws://127.0.0.1:8787/native";
const KEY_RE = /^[A-Za-z0-9._-]{16,128}$/;

class NexusView extends ItemView {
  getViewType() { return VIEW; }
  getDisplayText() { return "NEXUS"; }
  getIcon() { return "network"; }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass("nexus-host");
    const plugin = this.plugin;
    this.app3d = mountNexus(root, {
      makeConnection: (h) => new Connection({
        // Anahtar yoksa "unauthorized" durumu giriş kutusunu gösterir.
        probe: async () => !!plugin.key,
        open: () => new WebSocket(plugin.endpoint, ["nexus-v2", "auth." + plugin.key]),
        ...h,
        // Cortex Graph görünümü varsa gerçek dosya olaylarını oradaki ışık efektine de ilet.
        onEvents: (m) => { h.onEvents(m); plugin.relay(m.events); },
      }),
      openNote: (path) => plugin.app.workspace.openLinkText(path.replace(/\.md$/, ""), "", false),
      login: async (key) => {
        key = String(key || "").trim();
        if (!KEY_RE.test(key)) throw new Error("Anahtar biçimi geçersiz.");
        plugin.key = key;
      },
    });
  }

  async onClose() {
    this.app3d?.dispose();
    this.app3d = null;
  }
}

class Nexus extends Plugin {
  onload() {
    this.key = "";
    this.endpoint = ENDPOINT;
    this.registerView(VIEW, (leaf) => { const v = new NexusView(leaf); v.plugin = this; return v; });
    this.addRibbonIcon("network", "NEXUS 3D", () => this.openGraph());
    this.addCommand({ id: "open", name: "NEXUS 3D grafiğini aç", callback: () => this.openGraph() });
    this.addSettingTab(new NexusSettings(this.app, this));
  }

  onunload() { this.app.workspace.detachLeavesOfType(VIEW); }

  async openGraph() {
    let leaf = this.app.workspace.getLeavesOfType(VIEW)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf(true);
      await leaf.setViewState({ type: VIEW, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
  }

  relay(events) {
    const views = this.app.workspace.getLeavesOfType("cortex-graph-view");
    if (!views.length) return;
    for (const e of events || []) {
      if (!e?.path || !e.op) continue;
      for (const leaf of views) leaf.view.onActivity?.(e.path, e.op);
    }
  }
}

class NexusSettings extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }

  display() {
    const root = this.containerEl;
    root.empty();
    new Setting(root).setName("NEXUS server WebSocket URL").setDesc("Set your own wss://host/native endpoint, or a local ws://127.0.0.1:8787/native endpoint.").addText((field) => { field.setValue(this.plugin.endpoint).onChange((value) => { const v = value.trim(); if (/^wss:\/\/[a-z0-9.-]+(?::\d+)?\/native$/i.test(v) || /^ws:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/native$/.test(v)) this.plugin.endpoint = v; }); });
    new Setting(root).setName("Görüntüleme anahtarı").setDesc("Yalnız oturum belleğinde tutulur; diske yazılmaz.").addText((field) => {
      field.inputEl.type = "password";
      field.setValue(this.plugin.key).onChange((value) => { this.plugin.key = value.trim(); });
    });
    new Setting(root).setName("NEXUS 3D").addButton((b) => b.setButtonText("Aç").setCta().onClick(() => this.plugin.openGraph()))
      .addButton((b) => b.setButtonText("Anahtarı sil").onClick(() => { this.plugin.key = ""; this.display(); }));
  }
}

export default Nexus;
