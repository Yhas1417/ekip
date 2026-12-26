# Meydan

Ekip görev havuzu: görevler ortaya atılır, yetkisi olan alır, bitince bildirir.

## Cloudflare'e kurulum (önerilen)

Sunucu gerekmez; ücretsiz planda çalışır. Kod Workers'ta, veriler Durable Object içindeki SQLite veritabanında durur.

1. [Cloudflare paneli](https://dash.cloudflare.com) > **Workers & Pages** > **Create application** > **GitHub** > `ekip` deposu.
2. Proje adı `ekip` olsun. Build command boş, deploy command `npx wrangler deploy`. **Save and Deploy**.
3. **Settings > Variables and Secrets > Add**: tür **Secret**, ad `KURULUM_KODU`, değer en az 12 karakterlik, tahmin edilemez bir kod. **Deploy**.
4. **Settings > Domains & Routes > Add > Custom Domain**: örneğin `gorev.alanadin.com`.
5. Adresi aç, kurulum koduyla Lider hesabını oluştur, **Ekip > Davet et** ile ekibi çağır.

`main` dalına gelen her değişiklik kendiliğinden yayınlanır; veriler korunur.
`KURULUM_KODU` Lider parolasını da sıfırlayabilir: kimseyle paylaşma.
Ücretsiz planın günlük sınırları 00.00 UTC'de (Türkiye'de 03.00) yenilenir; sınır dolarsa site o saate kadar açılmaz.

## Kendi bilgisayarında çalıştırma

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

Görev eklerken bir ya da daha fazla rütbe seçilirse görevi yalnızca o rütbedekiler alabilir; bu, Lider için de geçerlidir. Seçilmezse görev alma yetkisi olan herkese açıktır.

Alt görevler bitmeden üst görev bitirilemez.

## Üyelik

- **Hesap aç:** İsteyen giriş ekranından başvurur. Yöneten biri **Ekip** bölümünde rütbe seçip onaylayana kadar giriş yapamaz.
- **Davet et:** Bu bağlantıyla gelenler onay beklemeden, seçilen rütbeyle katılır.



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

- **Yedek indir:** Lider, sağ üstte adına tıklayıp bütün veriyi tek dosya olarak indirir. Boş bir kurulumun ilk ekranındaki **Yedekten geri yükle** ile geri yüklenir; bilgisayardan Cloudflare'e taşımak için de bu kullanılır.
- Kendi bilgisayarında bütün veri `data` klasöründedir. Yedek için programı kapatıp klasörü kopyala.
- Lider parolası unutulursa: Cloudflare'de giriş ekranındaki **Lider parolasını sıfırla** düğmesini, bilgisayarda `node server.js --parola kullaniciadi` komutunu kullan.

Geliştirme: `npm install`, `npm test` (Node), `HEDEF=cf npm test` (Cloudflare). Kurallar `core.mjs` dosyasında ortaktır.
