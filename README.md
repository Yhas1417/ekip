# Meydan

Ekip görev havuzu: görevler ortaya atılır, yetkisi olan alır, bitince bildirir.

## Başlatma

1. [nodejs.org](https://nodejs.org) adresinden Node.js LTS kur (22.13 veya üstü). Başka kurulum gerekmez.
2. Windows'ta `baslat.bat` dosyasına çift tıkla. Mac/Linux'ta bu klasörde `npm start` çalıştır.
3. Pencerede yazan **aynı ağdan** adresini aç, yine orada yazan kurulum koduyla Lider hesabını oluştur.
4. **Ekip > Davet et** ile bağlantı oluşturup ekibe gönder.

Program açık kaldığı sürece ekip bağlanabilir. Windows güvenlik duvarı sorarsa özel ağlar için izin ver.

## Rütbeler

Hazır rütbeler, üstten alta:

| Rütbe | Görev atar | Görev alır | Yönetir |
|---|---|---|---|
| Lider | evet | evet | evet |
| Yönetici | evet | evet | evet |
| Sorumlu | evet | evet | |
| Üye | | evet | |
| Aday | | | |

- Görev atamayanlar öneri gönderir; görev atan biri onaylayınca ortaya düşer.
- Yöneten kişi yalnızca kendinden düşük rütbedekileri yönetir, onlara kendinden düşük rütbe verir.
- **Ekip > Rütbeler** bölümünde Lider rütbe ekler, adını ve yetkilerini değiştirir, sıralar, siler.

Alt görevler bitmeden üst görev bitirilemez.

## Farklı yerlerden kullanım (sunucu)

Ubuntu 24.04 kurulu, genel IP adresi olan boş bir sunucuda root olarak çalıştır:

    curl -fsSL https://raw.githubusercontent.com/Yhas1417/ekip/main/kur.sh -o kur.sh && bash kur.sh

Betik Docker'ı kurar, HTTPS sertifikasını alır, sonunda adresi ve kurulum kodunu yazar.
Kendi alan adın varsa A kaydını sunucuya yönlendir ve `bash kur.sh gorev.ornek.com` çalıştır;
yoksa sunucunun IP'sinden ücretsiz bir `sslip.io` adresi kullanılır.
80 ve 443 numaralı portlar açık olmalı. Bu portları başka bir site kullanıyorsa betik hiçbir şey değiştirmeden durur.

- Güncelleme: aynı komutu yeniden çalıştır. Veriler ve adres korunur.
- Yedek (sunucuda, `/opt/meydan` içinde): `docker compose stop app && docker compose cp app:/data ./yedek && docker compose start app`
- Parola sıfırlama: `docker compose exec app node server.js --parola kullaniciadi`

Ayarlar: `PORT` (3000), `DATA_DIR` (`data`), `TRUST_PROXY` (vekil arkasında `1`).

## Yedek ve parola

- Kendi bilgisayarında bütün veri `data` klasöründedir. Yedek için programı kapatıp klasörü kopyala.
- Lider parolası unutulursa: `node server.js --parola kullaniciadi`

Test: `npm test`
