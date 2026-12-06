# AI-BRAIN NEXUS 4.5.2

Gerçek zamanlı, tam ekran 3D operasyon merkezi: AI-BRAIN çekirdeği, proje galaksileri, Claude/Codex ajanları, alt ajanlar, modeller, dosyalar ve görevler. Veriler yalnızca gerçek olaylardan gelir; ölçülemeyen alan arayüzde "ölçülemiyor" yazar. İzleme sistemi LLM çağrısı yapmaz.

- **Yüzeyler:** Worker'ın `/` adresindeki PWA (iPhone: Safari → Ana Ekrana Ekle) ve Obsidian eklentisi (`obsidian/INSTALL.md`). İkisi de `app/src` içindeki aynı 3D çekirdeği çalıştırır.
- **Taşıma:** hook → `POST /api/events` → Durable Object (SQLite) → WebSocket. GitHub taşıyıcı değildir; PR/CI yalnız `/api/github` webhook'u (HMAC) ile meta olarak gelir.
- **Token:** Claude transcript (`NEXUS_CLAUDE_TRANSCRIPT=1`) veya OpenTelemetry (`/v1/logs`), Codex `PostModelRequest`. Aynı istek `usage_key` (request_id) ile bir kez sayılır.
- **Proje keşfi:** proje adı `.git` bulunan depo dizininden otomatik; sabit liste yok. OLVEX engelli. Yeni depo: `python3 bootstrap.py apply <depo>`.
- **Kalıcı bilgi ağı (4.1):** AI-BRAIN notları, `CODE-GRAPH` indeksleri ve gerçek dosya ilişkileri (`## Connections` / wikilink) `graph_sync.py` ile ayrıştırılıp `POST /api/graph` ile Worker'daki SQLite'a (proje başına tek satır) yazılır; WS `graph` mesajı olarak PWA ve Obsidian'a **aynı** grafik gider. Ajan olayları aynı dosya anahtarına (`file/<Proje>/<yol>`) düşer: ikinci düğüm oluşmaz; ağ ajanlar çalışmazken de görünür. Yeni dosya/proje: oturum hook'ları (`--auto`, arka planda) ve isteğe bağlı kendi CI iş akışınız ağı yeniden dağıtımsız günceller. Dosya içeriği gönderilmez; yalnız yol, ad, ilişki. `GET /api/graph` görüntüleme çerezi/Bearer ister.
- **Olay animasyon katmanı (4.2):** `app/src/fx.js` (FxManager) olayları yönlü enerji akışına çevirir: okuma = hızlı cyan akış + küçük halka; yazma = altın lazer şeridi, kaynakta şarj, hedefte 3 halka + flash + kıvılcım + titreme; model = mor pulse + model düğümü parlaması; test geçti = yeşil tarama (ajanın yazdığı dosyalara), test kaldı = kırmızı darbe + titreme + kısa ekran glitch'i; hata = ≤3 kısa çatlak kolu + titreme; alt ajan = parçacıklı bağ (durumdan türetilir, bitince çözülür). Sabit havuzlar, öncelik + birleştirme, olay hızına göre degrade (normal → yoğun >12/sn → burst >40/sn), kalite kademesi (`?q=low|medium|high` ile kilitlenir; otomatik düşürme yalnız kilit yoksa). Canlı ama olay zamanı >10 sn eski (yeniden bağlanma/kuyruk) olaylar "gecikmiş": güç 0,3, kıvılcım/titreme/glitch yok. Kamera olaylarla kendiliğinden oynamaz.
- **Ajan detayı:** "Şu an", mevcut görev (yalnız oturum verisi; görev metni gizlilik gereği taşınmaz → "bilinmiyor/alınmadı"), son araç, plan adımı, test sayıları, hata sınıfı, okunan/yazılan dosyalar, token, son olaylar zaman çizelgesi.
- **Gizlilik:** ham prompt, düşünce, komut metni, kaynak içeriği, kimlik bilgisi taşınmaz; şema allowlist'i ve gizli yol filtresi hem adaptörde hem Worker'da uygulanır.

## Komutlar

```
cd nexus && npm ci
npm run build          # app/dist + dist/assets.mjs
node build.mjs --obsidian   # obsidian/main.js
npm test               # Node + Python birim testleri (fx, store, bağlantı dahil)
npm run test:e2e       # gerçek workerd'e karşı Worker testi
python3 graph_sync.py --dry-run             # bilgi ağını üret (göndermez)
NEXUS_INGEST_KEY=… python3 graph_sync.py --push   # canlı ağa gönder
node tools/make-installer.mjs      # iPhone Templater kurulum notu (eklenti sürümü manifest'ten)
node tests/visual-fx.mjs [dizin]   # yerel workerd + mobil emüle Chromium: ekran görüntüleri, video, metrikler (proof/)
npm run dev            # yerel Worker (wrangler.dev.toml, .dev.vars anahtarları)
NEXUS_URL=<url> node tests/post-deploy-check.mjs   # dağıtım sonrası doğrulama
NEXUS_URL=<url> INGEST_KEY=… VIEW_KEY=… node tests/live-hooks-check.mjs   # depo hook komutları gerçekten ulaşıyor mu
```

Bağımsız kurulum için kök README.md dosyasına bakın.

## 4.5.2 — istenen ve gerçek model/efor ayrı
- Alt ajan başına iki ayrı bilgi: **İstenen** (meta.json `model`/`effort`: sonnet · medium) ve **Gerçek** (ajanın kendi transcript satırları: claude-sonnet-5-5 · medium). Gerçek model/efor hiçbir zaman istenenden, `pickedEffortModel`'den (üst ajanın modeli) ya da ana ajandan türetilmez. Gerçek yoksa "MODEL DOĞRULANMADI"; istenen ve gerçek model ailesi farklıysa "MODEL FARKLI".
- Özel alt ajan türleri (ör. `uygulayici`, `^[a-z][a-z0-9_-]{0,39}$`) artık atılmaz. Sunucu `usage` olayında `effort`, `requestedModel`, `requestedEffort`, `agent`, `agentName` saklar (eski veritabanına korumalı `ALTER TABLE`), `rollup.byAgent` alt ajan başına toplam verir.
- **Proje depolarındaki hook kopyaları yeniden eşitlenmeli.** FABRIKATOR gibi depolar `nexus/telemetry.py` dosyasını `.claude/hooks/nexus-telemetry.py` olarak kopyalar; eski kopya 4.5.1 alt ajan transcript çözümlemesi olmadan "MODEL DOĞRULANMADI" üretir. Kontrol: `python3 nexus/tools/agent_models.py --check-vendored <kopya>` (çıkış 0 = aynı).
- Çevrimdışı rapor (ağ yok): `python3 nexus/tools/agent_models.py <oturum-klasörü>` ajan başına istenen/gerçek model-efor, istek sayısı ve token toplamlarını yazar.
- Sunucu (Worker) dağıtımı Cloudflare kimlik bilgisi gerektirir; bu dalda dağıtım yapılmadı (yalnız `wrangler deploy --dry-run`).
