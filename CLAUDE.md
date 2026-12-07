# NEXUS için Claude Code talimatları

## Token tasarrufu (ortak)

- **Önce index:** Yapı veya "bu nerede?" sorusunda bu dosyada adı geçen index aracını (BRAIN-INDEX `brain_index.py query` ya da Graphify) bir kez sorgula; sonra yalnız çıkan dosyada `offset`/`limit` ile oku. Repo veya klasör taraması yapma. Sonuç boş, eski veya kısmi ise `grep -n` kullan. Index sonucunu değiştireceğin kaynak kodla doğrula.
- **Alt ajan serbest, brifsiz keşif değil:** Kapsamlı iş için alt ajan kullan. Brife dosya yolu veya satır aralığı, kabul ölçütü ve "en fazla 15 satır özet dön" yaz. Ajan repoyu baştan taramaz, ortak hafızayı yeniden okumaz. İlişkili adımları tek ajanda birleştir; aynı bilgiyi ikinci ajana yeniden okutma.
- **Model:** Haiku salt okunur özet, log ve doküman; Sonnet uygulama ve test; Opus karar ve kritik inceleme (kayıt, para, güvenlik, satın alma, yayın). Opus yüksek efor yalnız kritik kararda. Tek dosya veya birkaç satırlık iş için ajan açma, doğrudan yap.
- **Hata payı için doğrulama:** Her düzenlemede en dar testi çalıştır, tam test ve typecheck adım sonunda bir kez. Opus diff'in tamamını değil kritik kısmı inceler. Test ve lint çıktısı başarıda tek satır, hatada yalnız hatalı kısım.
- Aynı dosyayı değişmedikçe yeniden okuma. Bağlam şişince `/compact` veya yeni oturum öner.
