import { mountNexus } from "./app.js";
import { Connection } from "./connection.js";
import { createDemoConnection } from "./demo.js";

const root = document.getElementById("app");
const scheme = location.protocol === "https:" ? "wss:" : "ws:";
const params = new URLSearchParams(location.search);
const q = params.get("q"), demo = params.get("demo") === "1";
mountNexus(root, {
  demo,
  quality: ["low", "medium", "high"].includes(q) ? q : undefined,
  makeConnection: (h) => demo ? createDemoConnection(h) : new Connection({
    open: () => new WebSocket(`${scheme}//${location.host}/ws`),
    probe: async () => { try { return (await fetch("/api/session", { cache: "no-store", credentials: "same-origin" })).ok; } catch { return true; } },
    ...h,
  }),
  login: async (key) => {
    const r = await fetch("/api/login", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
    if (!r.ok) throw new Error(r.status === 401 ? "Anahtar geçersiz." : "Bağlantı başarısız.");
  },
});
if (!demo && "serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("/sw.js").catch(() => {});
