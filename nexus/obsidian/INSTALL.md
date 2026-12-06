# NEXUS kurulumu

NEXUS iki yüzeyde aynı 3D çekirdeği çalıştırır: Worker'ın `/` adresindeki PWA (iPhone'da Safari → Ana Ekrana Ekle) ve bu Obsidian eklentisi.

## Obsidian eklentisi (iPhone dahil)

1. `main.js`, `manifest.json` ve `styles.css` dosyalarını kasanın `.obsidian/plugins/ai-brain-nexus/` dizinine birlikte kopyala. Eski sürüm kuruluysa üç dosyayı değiştir.
2. Obsidian'ı yeniden başlat; Community plugins bölümünde **AI-BRAIN NEXUS** eklentisini etkinleştir.
3. Şerit simgesi veya **NEXUS 3D grafiğini aç** komutuyla görünümü aç, görüntüleme anahtarını giriş kutusuna yaz. Anahtar yalnız oturum belleğinde tutulur. Eklenti ayarlarında kendi sunucunuzun `wss://<host>/native` adresini girin; varsayılan yerel adres `ws://127.0.0.1:8787/native` olur.
4. Tek parmak: döndür. İki parmak: yakınlaştır/kaydır. Düğüme dokun: kamera odaklanır, ayrıntı çekmecesi açılır. Çift dokunuş: sığdır.

Obsidian'da Cortex Graph eklentisi açıksa gerçek dosya okuma/yazma olayları oradaki görünümde de ışık olarak gösterilir.

Yeniden derleme: `cd nexus && npm ci && node build.mjs --obsidian`.

## Ajan tarafı (otomatik)

Yeni bir depoya hook kurmak için: `python3 nexus/bootstrap.py apply <depo-dizini>` — `.claude/settings.json` ve `.codex/config.toml` içine NEXUS hook'larını mevcut girişleri koruyarak ekler (idempotent; OLVEX reddedilir). Proje adı depo dizininden otomatik bulunur, sabit liste yoktur.

Çalıştırma ortamında `NEXUS_INGEST_URL` ve `NEXUS_INGEST_KEY` (gizli değişken veya ağ-enjekte Bearer ile `NEXUS_NETWORK_AUTH=1`) tanımlanır. İsteğe bağlı: `NEXUS_CLAUDE_TRANSCRIPT=1` (Claude token/model sayıları yerel transcript'ten), Claude Code OpenTelemetry → Worker `/v1/logs` (kaynak özniteliği `nexus.project`), GitHub webhook → `/api/github` (`GITHUB_WEBHOOK_SECRET`).

Codex Cloud'da yerel hook çalışmazsa bir dosya işlemini açıkça raporlamak için: `python3 nexus/codex-file.py read <yol>` veya stdin'den `write <yol>`. Komut yalnız kendi yaptığı dosya işlemini bildirir.

Gizlilik: ham prompt, düşünce, komut metni, kaynak içeriği ve kimlik bilgisi taşınmaz. Ölçülemeyen alan arayüzde "ölçülemiyor" yazar.
