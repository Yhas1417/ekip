window.WIKI_PAGES = {
  "ana-sayfa": {
    "title": "Ana Sayfa",
    "updated": "2026-12-28T15:25:28.700Z",
    "content": "Bu wiki tarayıcıda düzenlenir ve sayfaları gelişmiş Markdown ile yazılır.\n\n- Bu sayfayı değiştirmek için **Düzenle**'ye basın.\n- Yeni bir konu açmak için **Yeni sayfa**'yı kullanın.\n- Yazım biçimlerinin tamamı [[Markdown Rehberi]] sayfasında.\n\n> [!IMPORTANT]\n> Kaydettikleriniz önce yalnızca kendi tarayıcınızda durur. Herkesin görmesi için **Yayın dosyasını indir** ile aldığınız `pages.js` dosyasını depodaki `wiki/pages.js` ile değiştirin.\n"
  },
  "markdown-rehberi": {
    "title": "Markdown Rehberi",
    "updated": "2026-12-28T15:25:28.700Z",
    "content": "Her örneğin kaynağını görmek için **Düzenle**'ye basın.\n\n## Metin\n\n**Kalın**, *italik*, ~~üstü çizili~~, ==vurgulu==, `kod` ve <kbd>Ctrl</kbd>+<kbd>S</kbd>.\n\nBaşka bir sayfaya `[[Ana Sayfa]]` ya da `[[Ana Sayfa|farklı metin]]` ile bağlanılır: [[Ana Sayfa|ana sayfaya dön]]. Olmayan sayfalar kırmızı görünür: [[Örnek Yeni Sayfa]].\n\nDipnot da eklenebilir.[^1]\n\n[^1]: Dipnotlar sayfanın sonunda toplanır.\n\n## Listeler\n\n1. Birinci adım\n2. İkinci adım\n   - Alt madde\n\n- [x] Bitmiş görev\n- [ ] Bekleyen görev\n\n## Tablo\n\n| Özellik | Yazım | Sayı |\n| :-- | :-: | --: |\n| Vurgu | `==metin==` | 1 |\n| Wiki bağlantısı | [[Ana Sayfa\\|bağlantı]] | 20 |\n\n## Bilgi kutuları\n\n> [!NOTE]\n> Ek bilgi.\n\n> [!TIP]\n> İşe yarar bir öneri.\n\n> [!WARNING] Kendi başlığınız\n> Kutunun başlığını değiştirebilirsiniz. Diğer türler: `IMPORTANT` ve `CAUTION`.\n\n## Kod\n\n```js\n// Sayfa adını adrese çevirir\nconst selamla = (ad) => `Merhaba ${ad}!`;\nconsole.log(selamla(\"dünya\"), 42);\n```\n\n## Matematik\n\nSatır içinde $a^2 + b^2 = c^2$ veya ayrı satırda:\n\n$$\n\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}\n$$\n\n## Diyagram\n\n```mermaid\ngraph LR\n  A[Yaz] --> B{Hazır mı?}\n  B -->|Evet| C[Yayımla]\n  B -->|Hayır| A\n```\n\n## Açılır bölüm\n\n<details>\n<summary>Ayrıntıları göster</summary>\n\nGizli içerikte de **Markdown** çalışır.\n\n</details>\n"
  }
};
