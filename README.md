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

## Farklı yerlerden kullanım

Ekip aynı ağda değilse programı bir sunucuda çalıştır. Önüne **HTTPS** sağlayan bir vekil (Caddy, nginx vb.) koy;
vekil `X-Forwarded-Proto` başlığını iletmeli. HTTPS olmadan internete açma: parolalar şifrelenmeden gider.

    docker build -t meydan .
    docker run -d --restart unless-stopped -p 127.0.0.1:3000:3000 -v meydan-veri:/data meydan

Ayarlar: `PORT` (3000), `DATA_DIR` (`data`).

## Yedek ve parola

- Bütün veri `data` klasöründedir. Yedek için programı kapatıp klasörü kopyala.
- Lider parolası unutulursa: `node server.js --parola kullaniciadi`

Test: `npm test`
