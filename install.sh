#!/bin/bash
# AutoQ 설치와 업데이트. 같은 명령을 다시 실행하면 새 버전으로 바뀐다.
#   curl -fsSL https://raw.githubusercontent.com/jeongtae-lee/AutoQ/main/install.sh | bash
# 전부 아래 ROOT 폴더와 ~/Applications/AutoQ.app 에만 들어간다. data 폴더(내 믹스)는 건드리지 않는다.
set -euo pipefail

main() {
  local ROOT="$HOME/Library/Application Support/AutoQ" APP="$HOME/Applications/AutoQ.app" UV_VERSION=0.14.0
  [ "$(uname)" = Darwin ] || { echo "Mac에서만 설치할 수 있어요." >&2; exit 1; }
  export UV_PYTHON_INSTALL_DIR="$ROOT/python" UV_CACHE_DIR="$ROOT/cache" UV_PROJECT_ENVIRONMENT="$ROOT/venv"
  mkdir -p "$ROOT/data" "$HOME/Applications"
  chmod 700 "$ROOT/data"
  local TMP; TMP="$(mktemp -d "$ROOT/new.XXXXXX")"
  trap "rm -rf '$TMP'" EXIT

  echo "1/3 AutoQ 받는 중"
  if [ -n "${AUTOQ_SRC:-}" ]; then cp -R "$AUTOQ_SRC/." "$TMP/"   # 자동 시험용
  else curl -fsSL https://github.com/jeongtae-lee/AutoQ/archive/refs/heads/main.tar.gz | tar xz -C "$TMP" --strip-components 1; fi

  echo "2/3 필요한 프로그램 준비 중"
  if [ "$("$ROOT/bin/uv" --version 2>/dev/null | cut -d' ' -f2)" != "$UV_VERSION" ]; then
    local ARCH; ARCH="$(uname -m)"; [ "$ARCH" = arm64 ] && ARCH=aarch64
    mkdir -p "$ROOT/bin"
    curl -fsSL "https://github.com/astral-sh/uv/releases/download/$UV_VERSION/uv-$ARCH-apple-darwin.tar.gz" | tar xz -C "$ROOT/bin" --strip-components 1
  fi
  "$ROOT/bin/uv" sync --project "$TMP" --frozen --no-dev --managed-python --quiet

  echo "3/3 앱 만드는 중"
  rm -rf "$ROOT/app.old"
  [ -d "$ROOT/app" ] && mv "$ROOT/app" "$ROOT/app.old"
  mv "$TMP" "$ROOT/app"
  rm -rf "$ROOT/app.old"
  mkdir -p "$APP/Contents/MacOS"
  cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>AutoQ</string>
<key>CFBundleIdentifier</key><string>local.autoq</string>
<key>CFBundleExecutable</key><string>AutoQ</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
  cat > "$APP/Contents/MacOS/AutoQ" <<'RUN'
#!/bin/bash
ROOT="$HOME/Library/Application Support/AutoQ"
cd "$ROOT/app" && exec "$ROOT/venv/bin/python" -m autoq "$@" 2>"$ROOT/log.txt"
RUN
  chmod +x "$APP/Contents/MacOS/AutoQ"
  echo "끝났어요. Finder의 홈 폴더 > 응용 프로그램(Applications) 안에 있는 AutoQ를 열어 주세요."
}

main "$@"
