#!/bin/sh
# Installs and updates PieCard. Same command for both:
#
#   curl -fsSL https://raw.githubusercontent.com/OpenTseboo/piecard/master/install.sh | sh
#
# An existing .env is never overwritten: a second run only pulls compose file and image.
# The first run creates the first tenant and prints the admin's invitation link.
# Options via environment:
#   curl -fsSL .../install.sh | PIECARD_DIR=/opt/piecard APP_BASE_URL=https://chat.example.com ADMIN_EMAIL=you@example.com sh
# Phone (SIP, off by default): asked on first run; PIECARD_PHONE=1 enables it without asking, PIECARD_PHONE=0 skips the question.
#   EXTERNAL_IP=<public IPv4> overrides the detected address Asterisk announces for RTP.
set -eu

DIR=${PIECARD_DIR:-$PWD/piecard}
RAW=${PIECARD_RAW:-https://raw.githubusercontent.com/OpenTseboo/piecard/master}

command -v docker >/dev/null || { echo "docker missing: https://docs.docker.com/engine/install/"; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "docker compose (v2) missing."; exit 1; }

mkdir -p "$DIR"
cd "$DIR"
curl -fsSL "$RAW/docker-compose.selfhost.yml" -o docker-compose.yml

# openssl is often missing on slim servers, /dev/urandom never is.
rand() { head -c 32 /dev/urandom | base64 | tr -d '\n=+/'; }

FIRST=
if [ -f .env ]; then
  echo "→ .env stays unchanged."
  # Installs from before calls (M3) get the LiveKit secret added.
  grep -q '^LIVEKIT_API_SECRET=' .env || { echo "LIVEKIT_API_SECRET=$(rand)$(rand)" >> .env; echo "→ LiveKit secret added to .env."; }
else
  FIRST=1
  APP_PORT=${APP_PORT:-3000}
  RT_PORT=${RT_PORT:-3001}
  APP_BASE_URL=${APP_BASE_URL:-http://localhost:$APP_PORT}
  HOST=$(echo "$APP_BASE_URL" | sed -E 's#^[a-z]+://##; s#[:/].*##')
  # Behind an HTTPS proxy, route /rt on each tenant domain to the realtime port; without one, the browser connects to it directly.
  # Same for LiveKit signaling: /lk (strip prefix) or the LiveKit port directly.
  LK_PORT=${LK_PORT:-7880}
  case "$APP_BASE_URL" in https://*) REALTIME_URL=/rt; LIVEKIT_PUBLIC_URL=/lk ;; *) REALTIME_URL=ws://$HOST:$RT_PORT; LIVEKIT_PUBLIC_URL=ws://$HOST:$LK_PORT ;; esac
  cat > .env <<EOF
APP_PORT=$APP_PORT
RT_PORT=$RT_PORT
APP_BASE_URL=$APP_BASE_URL
REALTIME_URL=$REALTIME_URL
LK_PORT=$LK_PORT
LIVEKIT_PUBLIC_URL=$LIVEKIT_PUBLIC_URL
DB_PASSWORD=$(rand)
APP_DB_PASSWORD=$(rand)
REALTIME_SECRET=$(rand)
LIVEKIT_API_SECRET=$(rand)$(rand)
# Optional, e.g. smtp://user:pass@mail.example.com:587. Without it, mails go to the web log (docker compose logs web).
SMTP_URL=
MAIL_FROM=PieCard <noreply@$HOST>
EOF
  PHONE=${PIECARD_PHONE:-}
  if [ -z "$PHONE" ] && (: </dev/tty) 2>/dev/null; then
    printf 'Telefon (SIP) einrichten? [j/N] ' >/dev/tty; read -r ANS </dev/tty || ANS=
    case "$ANS" in j|J|y|Y) PHONE=1 ;; esac
  fi
  if [ "$PHONE" = 1 ]; then
    # Asterisk sits behind NAT/Docker and must announce the public IP in SDP: detected via ipify, override with EXTERNAL_IP.
    EXTERNAL_IP=${EXTERNAL_IP:-$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)}
    cat >> .env <<EOF
COMPOSE_PROFILES=phone
PHONE_ENABLED=1
SIP_SECRET=$(rand)$(rand)
SIP_HOOK_SECRET=$(rand)$(rand)
AMI_PASSWORD=$(rand)$(rand)
LIVEKIT_SIP_PASSWORD=$(rand)$(rand)
EXTERNAL_IP=$EXTERNAL_IP
EOF
    echo "→ Phone enabled. Open UDP 10000-10100 (RTP) in the firewall.${EXTERNAL_IP:+ Public IP: $EXTERNAL_IP}"
    [ -n "$EXTERNAL_IP" ] || echo "  Public IP not detected: set EXTERNAL_IP in .env, then docker compose up -d."
  fi
  chmod 600 .env
  echo "→ .env created."
fi

docker compose up -d --pull always --wait

if [ -n "$FIRST" ]; then
  docker compose exec -T web node scripts/piecard.ts tenant create --domain "$HOST" --admin "${ADMIN_EMAIL:-admin@$HOST}"
fi
echo "→ running. Directory: $DIR. More tenants: docker compose exec web node scripts/piecard.ts tenant create --domain <domain> --admin <email>"
