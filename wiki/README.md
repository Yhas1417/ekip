# Wiki

Sunucu veya derleme gerektirmeyen, gelişmiş Markdown destekli wiki. `index.html` dosyasını tarayıcıda açmak yeterlidir.

## GitHub Pages'te yayımlama

Depoda **Settings → Pages → Deploy from a branch** seçin, dal olarak ana dalı ve klasör olarak `/ (root)` seçin. Wiki `https://<kullanıcı>.github.io/<depo>/wiki/` adresinde açılır.

## Değişiklikleri yayımlama

Sitede kaydedilen sayfalar yalnızca o tarayıcıda durur. Herkese açmak için:

1. Sol menüden **Yayın dosyasını indir**'e basın.
2. İnen `pages.js` dosyasını bu klasördeki `pages.js` ile değiştirip commit'leyin.

Dosya indirildiği tarayıcının gördüğü sürümü içerir. Birden çok kişi düzenliyorsa indirmeden önce sayfayı yenileyin ve GitHub'daki farka bakın.

Üçüncü taraf kütüphaneler ve lisansları `lib/` klasöründedir.
