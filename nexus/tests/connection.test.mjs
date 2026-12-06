// WebSocket bağlantı mantığı: eski soketin geç `close` olayı yeni bağlantının kalp atışını silmemeli.
import test, { mock } from "node:test";
import assert from "node:assert/strict";

class FakeWS {
  static all = [];
  constructor() { this.sent = []; this.readyState = 0; FakeWS.all.push(this); }
  send(m) { this.sent.push(m); }
  close() { this.closed = true; }
  open() { this.readyState = 1; this.onopen?.(); }
  serverClose() { this.onclose?.(); }
  message(d) { this.onmessage?.({ data: d }); }
}
globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
globalThis.addEventListener = () => {}; globalThis.removeEventListener = () => {};
const { Connection } = await import("../app/src/connection.js");
const tick = async (ms) => { mock.timers.tick(ms); for (let i = 0; i < 5; i++) await Promise.resolve(); };

test("yeniden bağlanma sonrası eski soketin close'u yeni bağlantının ping'ini silmez; sessizlik döngüsü oluşmaz", async () => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
  FakeWS.all = [];
  const states = [];
  const conn = new Connection({ open: () => new FakeWS(), onSnapshot() {}, onEvents() {}, onState: (s) => states.push(s.state) });
  await tick(0);
  const ws1 = FakeWS.all[0]; ws1.open();
  await tick(26000);
  assert.ok(ws1.sent.includes("ping"), "ilk soket ping gönderir");
  conn.reconnectNow(); await tick(0);
  const ws2 = FakeWS.all[1]; assert.ok(ws2, "yeni soket açıldı"); ws2.open();
  ws1.serverClose(); // eski soketin geç kapanışı
  const before = ws2.sent.length;
  await tick(26000);
  assert.ok(ws2.sent.length > before, "yeni bağlantı ping göndermeye devam eder");
  // sunucu pong'larına yanıt veriyor: 5 dakikada bekçi tetiklenmez
  for (let i = 0; i < 12; i++) { await tick(25000); ws2.message("pong"); }
  assert.equal(FakeWS.all.length, 2, "gereksiz yeniden bağlanma yok");
  assert.equal(conn.state, "open");
  conn.stop();
  assert.ok(ws2.closed);
  mock.timers.reset();
});

test("ping olmazsa (sunucu sustu) 70 sn bekçisi bağlantıyı yeniler", async () => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
  FakeWS.all = [];
  const conn = new Connection({ open: () => new FakeWS(), onSnapshot() {}, onEvents() {}, onState() {} });
  await tick(0); FakeWS.all[0].open();
  await tick(80000);
  await tick(0);
  assert.ok(FakeWS.all.length >= 2, "bekçi yeni soket açtı");
  conn.stop(); mock.timers.reset();
});
