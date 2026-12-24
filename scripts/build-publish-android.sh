#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/android"
PUBLISH_DIR="$ROOT_DIR/data/android"
SIGNING_DIR="${JELLYFY_SIGNING_DIR:-$HOME/.config/jellyfy-android-signing}"
GRADLE_CACHE_DIR="${JELLYFY_GRADLE_CACHE_DIR:-$HOME/.cache/jellyfy-gradle}"
SDK_IMAGE="ghcr.io/cirruslabs/android-sdk:35"

RELEASE_NOTES=""
SERVER_URL="${JELLYFY_SERVER_URL:-}"
if [[ -z "$SERVER_URL" && -f "$SIGNING_DIR/server.env" ]]; then
  SERVER_URL="$(grep -E '^JELLYFY_SERVER_URL=' "$SIGNING_DIR/server.env" | head -n 1 | cut -d'=' -f2- | tr -d '\r')"
fi

while [[ $# -gt 0 ]]; do
  case "$1" in
    --notes|-n)
      RELEASE_NOTES="${2:-}"
      shift 2
      ;;
    --server-url|-s)
      SERVER_URL="${2:-}"
      shift 2
      ;;
    *)
      if [[ -z "$RELEASE_NOTES" ]]; then
        RELEASE_NOTES="$1"
        shift
      else
        echo "Unknown argument: $1" >&2
        exit 1
      fi
      ;;
  esac
done

KEYSTORE_PROPS="$SIGNING_DIR/keystore.properties"
KEYSTORE_FILE="$SIGNING_DIR/jellyfy-release.jks"

if [[ ! -f "$KEYSTORE_FILE" || ! -f "$KEYSTORE_PROPS" ]]; then
  echo "ERROR: Permanent release keystore not found in $SIGNING_DIR" >&2
  echo "Expected: $KEYSTORE_FILE and $KEYSTORE_PROPS" >&2
  exit 1
fi

read_prop() {
  local key="$1"
  grep -E "^${key}=" "$KEYSTORE_PROPS" | head -n 1 | cut -d'=' -f2- | tr -d '\r'
}

STORE_PASS="$(read_prop storePassword)"
KEY_ALIAS="$(read_prop keyAlias)"
KEY_PASS="$(read_prop keyPassword)"

if [[ -z "$STORE_PASS" || -z "$KEY_ALIAS" || -z "$KEY_PASS" ]]; then
  echo "ERROR: Incomplete keystore.properties in $SIGNING_DIR" >&2
  exit 1
fi

mkdir -p "$GRADLE_CACHE_DIR" "$PUBLISH_DIR"

echo "[1/3] Building signed release APK in Docker ($SDK_IMAGE)..."
docker run --rm \
  -u "$(id -u):$(id -g)" \
  -e HOME=/tmp \
  -e GRADLE_USER_HOME=/gradle-cache \
  -e JELLYFY_SERVER_URL="$SERVER_URL" \
  -e JELLYFY_KEYSTORE_PATH=/sign/jellyfy-release.jks \
  -e JELLYFY_KEYSTORE_PASSWORD="$STORE_PASS" \
  -e JELLYFY_KEY_ALIAS="$KEY_ALIAS" \
  -e JELLYFY_KEY_PASSWORD="$KEY_PASS" \
  -v "$ANDROID_DIR:/workspace" \
  -v "$SIGNING_DIR:/sign:ro" \
  -v "$GRADLE_CACHE_DIR:/gradle-cache" \
  -w /workspace \
  "$SDK_IMAGE" \
  ./gradlew assembleRelease --no-daemon

APK_SRC="$ANDROID_DIR/app/build/outputs/apk/release/app-release.apk"
META_SRC="$ANDROID_DIR/app/build/outputs/apk/release/output-metadata.json"

if [[ ! -f "$APK_SRC" || ! -f "$META_SRC" ]]; then
  echo "ERROR: Build finished but APK or output-metadata.json not found." >&2
  exit 1
fi

echo "[2/3] Verifying APK signature..."
SIGNER_INFO="$(docker run --rm \
  -u "$(id -u):$(id -g)" \
  -v "$ANDROID_DIR/app/build/outputs/apk/release:/apk:ro" \
  "$SDK_IMAGE" \
  /opt/android-sdk-linux/build-tools/35.0.0/apksigner verify --print-certs /apk/app-release.apk)"
echo "$SIGNER_INFO" | grep -E "Signer #1 certificate (DN|SHA-256)" || true
if echo "$SIGNER_INFO" | grep -qi "Android Debug"; then
  echo "ERROR: APK is signed with Android Debug certificate instead of release keystore!" >&2
  exit 1
fi

echo "[3/3] Publishing signed APK to $PUBLISH_DIR..."
SHA256="$(sha256sum "$APK_SRC" | awk '{print $1}')"
SIZE_BYTES="$(stat -c%s "$APK_SRC")"
PUBLISHED_AT="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"

TMP_APK="$PUBLISH_DIR/.jellyfy-latest.apk.tmp"
TMP_META="$PUBLISH_DIR/.latest.json.tmp"

cp "$APK_SRC" "$TMP_APK"
chmod 644 "$TMP_APK"

python3 - "$META_SRC" "$TMP_META" "$SHA256" "$SIZE_BYTES" "$PUBLISHED_AT" "$RELEASE_NOTES" <<'PYEOF'
import json, sys

meta_src, out_path, sha256, size_bytes, published_at, notes = sys.argv[1:7]
with open(meta_src, 'r', encoding='utf-8') as f:
    meta = json.load(f)

elem = (meta.get('elements') or [{}])[0]
version_code = int(elem['versionCode'])
version_name = str(elem['versionName']).strip()

payload = {
    'versionCode': version_code,
    'versionName': version_name,
    'sha256': sha256,
    'sizeBytes': int(size_bytes),
    'publishedAt': published_at,
    'releaseNotes': notes.strip(),
}

with open(out_path, 'w', encoding='utf-8') as f:
    json.dump(payload, f, ensure_ascii=False, indent=2)
    f.write('\n')

print(f"Published Jellyfy Android v{version_name} (versionCode={version_code}, {int(size_bytes)/1048576:.2f} MB)")
print(f"SHA-256: {sha256}")
PYEOF

chmod 644 "$TMP_META"
mv -f "$TMP_APK" "$PUBLISH_DIR/jellyfy-latest.apk"
mv -f "$TMP_META" "$PUBLISH_DIR/latest.json"
echo "Done! Android clients will automatically detect this update."
