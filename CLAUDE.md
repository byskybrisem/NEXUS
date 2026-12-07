# Token tasarrufu kuralları

Bu repoda çalışırken token ve kota kullanımını düşük tut. Aşağıdakiler varsayılan davranıştır.

- Keşif için alt ajan (Explore, general-purpose, uygulayici vb.) kullanma. Alt ajan her seferinde sıfırdan başlar ve aynı dosyaları yeniden okur. Dosya yolunu ve satır numarasını doğrudan ver.
- Büyük dosyaları baştan sona okuma. `offset` ve `limit` ile ilgili bölümü oku, ya da `grep -n` ile yeri bul.
- Aynı dosyayı tekrar okuma. Önceki okumanın sonucu bağlamda duruyorsa onu kullan.
- Test, typecheck ve lint çıktısında başarı durumunda tek satır özet ver. Hata varsa yalnızca hatalı kısmı göster.
- Tam test takımını her düzenlemede değil, iş adımının sonunda bir kez çalıştır.
- Alt ajanı yalnızca uzun ve birbirinden bağımsız yazım işleri için kullan. Ona gerekli dosya yollarını ve kısıtları eksiksiz ver.
- Basit düzenlemeleri doğrudan yap. Küçük iş için ajan açmak çoğu zaman daha pahalıdır.
- Bir iş tamamlanınca bağlam şişmişse kullanıcıya `/compact` veya yeni oturum öner.
- Yanıtlarda gereksiz tekrar ve uzun dökümler yok. Sonuç ve gerekli bilgi yeter.
- Commit ve push yalnızca kullanıcı istediğinde yapılır.
