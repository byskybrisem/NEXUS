import { mountNexus } from "./app.js";
import { Connection } from "./connection.js";

const root = document.getElementById("app");
const scheme = location.protocol === "https:" ? "wss:" : "ws:";
const q = new URLSearchParams(location.search).get("q");
mountNexus(root, {
  quality: ["low", "medium", "high"].includes(q) ? q : undefined,
  makeConnection: (h) => new Connection({
    open: () => new WebSocket(`${scheme}//${location.host}/ws`),
    probe: async () => { try { return (await fetch("/api/session", { cache: "no-store", credentials: "same-origin" })).ok; } catch { return true; } },
    ...h,
  }),
  login: async (key) => {
    const r = await fetch("/api/login", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
    if (!r.ok) throw new Error(r.status === 401 ? "Anahtar geçersiz." : "Bağlantı başarısız.");
  },
});
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("/sw.js").catch(() => {});
