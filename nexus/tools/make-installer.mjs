#!/usr/bin/env node
// iPhone için Templater kurulum notunu üretir: obsidian/{main.js,manifest.json,styles.css} dosyalarını base64 gömer.
// Kullanım: node build.mjs --obsidian && node tools/make-installer.mjs [çıktı.md]   (varsayılan: ../NEXUS-V4.5.2-KURULUM.md)
// Not anahtar içermez; eklenti anahtarı yalnızca bellekte tutar.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(process.argv[2] || join(root, "..", "NEXUS-V4.5.2-KURULUM.md"));
const dir = join(root, "obsidian");
const names = ["main.js", "manifest.json", "styles.css"];
const files = Object.fromEntries(names.map((n) => [n, readFileSync(join(dir, n)).toString("base64")]));
const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
if (manifest.id !== "ai-brain-nexus") throw new Error("Beklenmeyen eklenti kimliği");
const v = manifest.version;
const note = `# NEXUS ${v} — iPhone Obsidian güncellemesi

Bu not AI-BRAIN NEXUS eklentisinin üç dosyasını (sürüm ${v}) yükler. Eski dosyalar eklenti klasörü dışında yedeklenir. Diğer eklentiler, uygulama projeleri ve sunucu değişmez. Anahtar içermez. Yalnız bu not açıkken Templater → Replace templates in the active file komutunu çalıştır. Sonra Obsidian'ı tamamen kapatıp aç. Eklenti sunucudaki kalıcı bilgi ağını (PWA ile aynı grafik) gösterir; anahtarı yalnızca bellekte tutar.

## NEXUS 4.5.2

- Alt ajan kartı istenen model ve eforu, doğrulanmış model ve efordan ayrı gösterir. Model ailesi değişirse kartta uyarı görünür.
- Alt ajanın token sayaçları kendi ölçümlerinden gelir. Eski kayıtlarda ajan kimliği yoksa kart bunu ölçülemiyor olarak gösterir.

## NEXUS 4.5.1 neleri değiştirir
- Model kimliği her ajanın kendi Claude transcript'inden doğrulanır: ana oturum Opus, alt ajanlar kendi modeli (ör. Sonnet). Üst ajanın modeli alt ajana kopyalanmaz, sabit model adı yazılmaz; doğrulanamazsa "MODEL DOĞRULANMADI" kalır.
- Etiket rozetleri kimlik + durumu birlikte gösterir: "YÖNETİCİ · BOŞTA", "ÇALIŞAN · BİTTİ", "· ETKİNLİK YOK". Aktif olmayan ajanlar soluk ve kesikli çerçeveli; Türkçe büyük harf düzeltildi.
- Eski/bitmiş alt ajanlar da kendi modeliyle etiketlenir; geç gelen eski olay yeni modeli ezmez. Sunucuda oturum modeli alt ajan modeliyle ezilmez.

## NEXUS 4.5 neleri değiştirir
- AI-BRAIN, Claude Code ve Codex üç ayrı 3B enerji çekirdeği olarak görünür (sıradan düğümün ≥5 katı); yalnız gerçek olay tazeliğiyle canlanır, boşta sakin ve sönüktür.
- Opus = mor yönetici, Sonnet = turkuaz çalışan. Alt ajan modeli yalnız kendi doğrulanmış olayından gelir; ebeveynin modeli alt ajana atanmaz.
- Opus→Sonnet görev devri boyunca kesintisiz yönlü enerji akışı; okuma = mavi saldırı, yazma = altın lazer, ikisinde de çarpışma ve enerji dalgası.
- Ajan, model ve proje kümeleri çakışmaz; iPhone'da yakınlaştırmadan okunur. Boştaki ajanlar kaybolmaz, soluk görünür.

## Kurulum sırası
1. **PWA (Safari/Ana Ekran):** sunucu 4.5.2 dağıtıldıktan sonra sayfayı yenile; service worker ağ öncelikli olduğu için yeni uygulama otomatik gelir. Ek adım yok.
2. **Obsidian (bu not):** aşağıdaki Templater bloğu eklenti dosyalarını yazar. Templater → "Replace templates in the active file", sonra Obsidian'ı tamamen kapatıp aç. Görüntüleme anahtarını eklentide bir kez gir (diske yazılmaz).
3. Sunucu tarafı (Cloudflare 4.5.2 dağıtımı) bu notun kapsamında değildir; bkz. kök HANDOFF.md.

<%*
const files = ${JSON.stringify(files)};
const a = tp.app.vault.adapter;
const config = tp.app.vault.configDir || ".obsidian";
const dir = config + "/plugins/ai-brain-nexus";
const names = Object.keys(files);
const data = {};
for (const n of names) data[n] = new TextDecoder("utf-8",{fatal:true}).decode(Uint8Array.from(atob(files[n]),c=>c.charCodeAt(0)));
const manifest = JSON.parse(data["manifest.json"]);
if (manifest.id !== "ai-brain-nexus" || manifest.version !== ${JSON.stringify(v)} || data["main.js"].length < 400000) throw new Error("NEXUS paket doğrulaması başarısız.");
async function mkdir(p) { if (!(await a.exists(p))) await a.mkdir(p); }
await mkdir(config);
await mkdir(config+"/plugins");
await mkdir(dir);
const old = {};
for (const n of names) { if(await a.exists(dir+"/"+n)) old[n]=await a.read(dir+"/"+n); }
const backup = config + "/nexus-backup-"+Date.now();
if (Object.keys(old).length) { await mkdir(backup); for (const [n,v] of Object.entries(old)) { await a.write(backup+"/"+n,v); if(await a.read(backup+"/"+n)!==v) throw new Error("Yedek doğrulanamadı."); } }
try {
 for (const n of names) { await a.write(dir+"/"+n,data[n]); if(await a.read(dir+"/"+n)!==data[n]) throw new Error("Dosya doğrulanamadı: "+n); }
} catch (e) {
 for (const n of names) { if(n in old) await a.write(dir+"/"+n,old[n]); else if(await a.exists(dir+"/"+n)) await a.remove(dir+"/"+n); }
 throw e;
}
tR += "\\n**NEXUS ${v} dosyaları yazıldı ve tekrar okunarak doğrulandı.**\\n\\nEski dosyaların yedeği: "+(Object.keys(old).length?backup:"Eski dosya yok")+".\\n\\nObsidian'ı tamamen kapatıp aç; AI-BRAIN NEXUS eklentisini etkinleştir ve NEXUS 3D grafiğini aç. Canlı bağlantı ve cihaz testi ayrıca yapılmalıdır.";
%>
`;
writeFileSync(out, note);
console.log(`yazıldı: ${out} (${note.length} bayt, eklenti ${v})`);
