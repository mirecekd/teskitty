#!/usr/bin/env bash
#
# Container entrypoint. Serves HTTPS when USE_HTTPS=true, otherwise plain HTTP.
#
# HTTPS matters because getUserMedia and WebRTC only work in a secure context,
# so audio cannot be tested over plain HTTP (except on localhost).
#
# A self-signed certificate is generated on first start and then reused from
# /app/certs, which is on the data volume - so the fingerprint stays stable
# across restarts and you do not have to re-accept the warning every time.
#
set -euo pipefail

PORT="${PORT:-5010}"
ARGS=(app.main:app --host "${HOST:-0.0.0.0}" --port "$PORT"
      --proxy-headers --forwarded-allow-ips "*")

if [ "${USE_HTTPS:-false}" = "true" ]; then
    CERT_DIR="/app/certs"
    CERT="$CERT_DIR/cert.pem"
    KEY="$CERT_DIR/key.pem"
    mkdir -p "$CERT_DIR"

    if [ ! -f "$CERT" ] || [ ! -f "$KEY" ]; then
        echo "Generating a self-signed certificate..."

        # Put every address you might use into the SAN, otherwise the browser
        # complains about a name mismatch on top of the untrusted-issuer warning.
        ALT="DNS:localhost,IP:127.0.0.1"
        [ -n "${PUBLIC_IP:-}" ] && ALT="$ALT,IP:$PUBLIC_IP"
        [ -n "${PUBLIC_DOMAIN:-}" ] && ALT="$ALT,DNS:$PUBLIC_DOMAIN"

        echo "  subjectAltName: $ALT"
        openssl req -x509 -nodes -newkey rsa:2048 \
            -keyout "$KEY" -out "$CERT" \
            -days 825 -subj "/CN=${PUBLIC_DOMAIN:-teskitty}" \
            -addext "subjectAltName=$ALT" 2>/dev/null
        chmod 600 "$KEY"
    fi

    echo "Serving HTTPS on port $PORT (self-signed - accept the warning)"
    ARGS+=(--ssl-keyfile "$KEY" --ssl-certfile "$CERT")
else
    echo "Serving HTTP on port $PORT (no microphone access outside localhost)"
fi

exec uvicorn "${ARGS[@]}"
