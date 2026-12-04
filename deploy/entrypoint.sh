#!/bin/sh
set -eu

json_escape() {
  printf '%s' "$1" | tr '\r\n\t' '   ' | sed 's/\\/\\\\/g; s/"/\\"/g'
}

# Valida token-a-token ALLOWED_FRAME_ANCESTORS contra injeção de diretivas Nginx/CSP.
# Aceita apenas keywords CSP ('self', 'none'), '*' ou origens/esquemas válidos.
sanitize_frame_ancestors() {
  case "$1" in
    *';'*|*'"'*|*'{'*|*'}'*|*'$'*|*'`'*|*'\'*)
      printf '%s' "'self'"
      return
      ;;
  esac

  raw="$(printf '%s' "$1" | tr '\r\n\t' '   ')"
  safe_list=""
  set -f
  for token in $raw; do
    case "$token" in
      "'self'"|"'none'"|'*'|'https:'|'http:')
        safe_list="${safe_list}${safe_list:+ }${token}"
        ;;
      *)
        if printf '%s' "$token" | grep -Eq '^https?://(\*\.)?[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*(:[0-9]{1,5})?(/[A-Za-z0-9._~/%+-]*)?$' || \
           printf '%s' "$token" | grep -Eq '^localhost(:[0-9]{1,5})?$' || \
           printf '%s' "$token" | grep -Eq '^(\*\.)?[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:[0-9]{1,5})?$'; then
          safe_list="${safe_list}${safe_list:+ }${token}"
        fi
        ;;
    esac
  done
  set +f

  if [ -z "$safe_list" ]; then
    printf '%s' "'self'"
  else
    printf '%s' "$safe_list"
  fi
}

parse_stream_count() {
  val="$1"
  fallback="$2"
  case "$val" in
    ''|*[!0-9]*)
      printf '%s' "$fallback"
      return
      ;;
  esac
  if [ "$val" -lt 1 ]; then
    printf '%s' "1"
  elif [ "$val" -gt 8 ]; then
    printf '%s' "8"
  else
    printf '%s' "$val"
  fi
}

NGINX_TEMPLATE="${NGINX_TEMPLATE_PATH:-/etc/nginx/templates/default.conf.template}"
NGINX_OUT="${NGINX_CONF_OUT:-/etc/nginx/conf.d/default.conf}"
WEB_ROOT_DIR="${WEB_ROOT:-/usr/share/nginx/html}"
SKIP_EXEC="${TESTAI_SKIP_NGINX_EXEC:-0}"

ISP_NAME_VAL="${ISP_NAME:-TestAi}"
SERVER_LABEL_VAL="${SERVER_LABEL:-On-Net Server}"
MEASUREMENT_MODE_RAW="${MEASUREMENT_MODE:-commercial}"
DL_STREAMS_RAW="${PARALLEL_DOWNLOAD_STREAMS:-6}"
UL_STREAMS_RAW="${PARALLEL_UPLOAD_STREAMS:-4}"
FRAME_ANCESTORS_RAW="${ALLOWED_FRAME_ANCESTORS:-'self'}"
ROBOTS_ALLOW_INDEX_RAW="${ROBOTS_ALLOW_INDEX:-false}"

case "$MEASUREMENT_MODE_RAW" in
  sustained|commercial)
    MEASUREMENT_MODE_VAL="$MEASUREMENT_MODE_RAW"
    ;;
  *)
    MEASUREMENT_MODE_VAL="commercial"
    ;;
esac

# Padrão fail-safe: somente 'true' exato habilita indexação On-Net; ausente/vazio/inválido bloqueia.
if [ "$ROBOTS_ALLOW_INDEX_RAW" = "true" ]; then
  ROBOTS_DEFAULT_TAG=""
else
  ROBOTS_DEFAULT_TAG="noindex, nofollow"
fi

DL_STREAMS_VAL="$(parse_stream_count "$DL_STREAMS_RAW" 6)"
UL_STREAMS_VAL="$(parse_stream_count "$UL_STREAMS_RAW" 4)"
ISP_NAME_ESC="$(json_escape "$ISP_NAME_VAL")"
SERVER_LABEL_ESC="$(json_escape "$SERVER_LABEL_VAL")"
FRAME_ANCESTORS_VAL="$(sanitize_frame_ancestors "$FRAME_ANCESTORS_RAW")"

if [ ! -f "$NGINX_TEMPLATE" ] && [ -f "$NGINX_OUT" ]; then
  mkdir -p "$(dirname "$NGINX_TEMPLATE")"
  cp "$NGINX_OUT" "$NGINX_TEMPLATE"
fi

if [ -f "$NGINX_TEMPLATE" ]; then
  FRAME_ANCESTORS_SED="$(printf '%s' "$FRAME_ANCESTORS_VAL" | sed 's/[&|]/\\&/g')"
  ROBOTS_DEFAULT_SED="$(printf '%s' "$ROBOTS_DEFAULT_TAG" | sed 's/[&|]/\\&/g')"
  mkdir -p "$(dirname "$NGINX_OUT")"
  sed \
    -e "s|frame-ancestors 'self';|frame-ancestors ${FRAME_ANCESTORS_SED};|g" \
    -e "s|default \"noindex, nofollow\"; # __TESTAI_ROBOTS_DEFAULT__|default \"${ROBOTS_DEFAULT_SED}\"; # __TESTAI_ROBOTS_DEFAULT__|g" \
    "$NGINX_TEMPLATE" > "${NGINX_OUT}.tmp"
  mv "${NGINX_OUT}.tmp" "$NGINX_OUT"
fi

mkdir -p "$WEB_ROOT_DIR"
rm -f "${WEB_ROOT_DIR}/sitemap.xml" "${WEB_ROOT_DIR}/og-cover.png"

if [ "$ROBOTS_ALLOW_INDEX_RAW" = "true" ]; then
  cat <<'EOF' > "${WEB_ROOT_DIR}/robots.txt"
User-agent: *
Allow: /
Disallow: /api/
Disallow: /metrics
EOF
else
  cat <<'EOF' > "${WEB_ROOT_DIR}/robots.txt"
User-agent: *
Disallow: /
EOF
fi

cat <<EOF > "${WEB_ROOT_DIR}/config.json"
{
  "ispName": "${ISP_NAME_ESC}",
  "serverLabel": "${SERVER_LABEL_ESC}",
  "measurementMode": "${MEASUREMENT_MODE_VAL}",
  "parallelStreams": {
    "download": ${DL_STREAMS_VAL},
    "upload": ${UL_STREAMS_VAL}
  },
  "endpoints": {
    "down": "/api/down",
    "up": "/api/up",
    "ping": "/api/ping",
    "meta": "/api/meta"
  }
}
EOF

if [ "$SKIP_EXEC" = "1" ]; then
  exit 0
fi

exec nginx -g "daemon off;"
