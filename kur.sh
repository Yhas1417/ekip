#!/usr/bin/env bash
# Meydan sunucu kurulumu ve güncellemesi (Ubuntu 24.04). Kullanım: bash kur.sh [alan-adi]
set -euo pipefail
DEPO=https://github.com/Yhas1417/ekip
KLASOR=/opt/meydan

main() {
  [ "$(id -u)" = 0 ] || { echo "Root olarak çalıştır: sudo bash kur.sh"; exit 1; }
  # Sunucuda başka siteler varsa hiçbir şey kurmadan dur (kendi Caddy'miz çalışıyorsa sorun yok).
  if ! { [ -f "$KLASOR/compose.yaml" ] && [ -f "$KLASOR/.env" ] && (cd "$KLASOR" && docker compose ps -q --status running caddy 2>/dev/null | grep -q .); }; then
    command -v ss >/dev/null || { apt-get update -qq; apt-get install -y -qq iproute2 >/dev/null; }
    local dolu; dolu=$(ss -Hltnp '( sport = :80 or sport = :443 )')
    if [ -n "$dolu" ]; then
      echo "80 veya 443 portunu başka bir program kullanıyor. Mevcut siteler bozulmasın diye durdum; hiçbir şey değişmedi."
      echo "$dolu"
      exit 1
    fi
  fi
  echo "Gerekli programlar kuruluyor..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq git curl ca-certificates >/dev/null
  # Docker zaten kuruluysa dokunma.
  docker compose version >/dev/null 2>&1 || apt-get install -y -qq docker.io docker-compose-v2 docker-buildx >/dev/null

  if [ -d "$KLASOR/.git" ]; then git -C "$KLASOR" pull --ff-only -q; else git clone -q "$DEPO" "$KLASOR"; fi
  cd "$KLASOR"

  local adres="${1:-}"
  if [ -z "$adres" ] && [ -f .env ]; then adres=$(sed -n 's/^ADRES=//p' .env); fi
  if [ -z "$adres" ]; then
    local ip; ip=$(curl -4 -fsS --max-time 15 https://api.ipify.org)
    adres="${ip//./-}.sslip.io"
  fi
  [[ "$adres" =~ ^[A-Za-z0-9.-]+\.[A-Za-z0-9-]+$ ]] || { echo "Alan adı geçersiz: $adres (https:// olmadan yaz)"; exit 1; }
  echo "ADRES=$adres" > .env

  echo "Meydan başlatılıyor..."
  docker compose up -d --build --quiet-pull
  echo "HTTPS sertifikası bekleniyor..."
  local bilgi=""
  for _ in $(seq 30); do
    bilgi=$(curl -fsS --max-time 5 "https://$adres/api/info" 2>/dev/null) && break
    sleep 3
  done
  if [ -z "$bilgi" ]; then
    echo; echo "Program kuruldu ama https://$adres henüz açılmıyor."
    echo "80 ve 443 portlarının açık, alan adının bu sunucuya yönlenmiş olduğunu denetle."
    echo "Ayrıntı: cd $KLASOR && docker compose logs --tail 40 caddy app"
    exit 1
  fi
  echo; echo "Hazır: https://$adres"
  if [[ "$bilgi" == *'"setup":true'* ]]; then
    echo "Kurulum kodu: $(docker compose logs --no-log-prefix app | sed -n 's/.*kurulum kodu: *//p' | tail -1)"
  fi
}
main "$@"
