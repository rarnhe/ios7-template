#!/usr/bin/env bash
set -euo pipefail

project=$1
manifest_path="$project/app.manifest.json"
cache_dir="$project/.theos-cache"
export THEOS="${THEOS:-$HOME/theos}"
mkdir -p "$HOME/.local/bin" "$HOME/.local/lib"

# Read manifest metadata dynamically (zero hardcoded app identifiers in shell).
eval "$(python3 - "$manifest_path" << 'PYEOF'
import json, shlex, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    m = json.load(f)
fields = {
    'APP_NAME': m['displayName'],
    'APP_VERSION': m['version'],
    'APP_DESC': m['description'],
    'BUNDLE_ID': m['bundleId'],
    'DAEMON_NAME': m['daemonName'],
    'DAEMON_LABEL': m['daemonLabel'],
    'TWEAK_NAME': m['tweakName'],
    'RUNTIME_DIR': m['runtimeDir'],
    'JS_BUNDLE_NAME': m['jsBundleName'],
    'TCC_SERVICES': ' '.join(m.get('tccServices', []))
}
for k, v in fields.items():
    print(f"{k}={shlex.quote(str(v))}")
PYEOF
)"

# Avoid WSL2 NAT-mode inherited localhost proxy failures.
if grep -qiE "microsoft|wsl" /proc/sys/kernel/osrelease 2>/dev/null; then
  for pvar in http_proxy https_proxy all_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY; do
    pval="${!pvar:-}"
    if [[ "$pval" == *"127.0.0.1"* ]] || [[ "$pval" == *"localhost"* ]]; then
      unset "$pvar" || true
    fi
  done
fi

# Ubuntu 22.04 / 24.04 compatibility shim: prebuilt libLLVM-10.so requires libtinfo.so.5.
if ! ldconfig -p 2>/dev/null | grep -q "libtinfo\.so\.5" && [ ! -s "$HOME/.local/lib/libtinfo.so.5" ]; then
  tinfo_tmp=$(mktemp -d)
  cat > "$tinfo_tmp/tinfo5.c" << 'CEOF'
int setupterm(const char *term, int filedes, int *errret) { (void)term; (void)filedes; if (errret) *errret = 1; return 0; }
int tigetnum(const char *capname) { (void)capname; return 8; }
void *set_curterm(void *nterm) { return nterm; }
int del_curterm(void *oterm) { return 0; }
CEOF
  cat > "$tinfo_tmp/tinfo5.map" << 'MEOF'
NCURSES_TINFO_5.0.19991023 {
  global:
    setupterm;
    tigetnum;
    set_curterm;
    del_curterm;
  local:
    *;
};
MEOF
  sys_cc=""
  for cand in /usr/bin/gcc /usr/bin/cc /usr/bin/clang; do
    if [ -x "$cand" ]; then sys_cc="$cand"; break; fi
  done
  if [ -n "$sys_cc" ]; then
    PATH="/usr/bin:/bin" "$sys_cc" -B/usr/bin -shared -fPIC -O2 "$tinfo_tmp/tinfo5.c" \
      -Wl,--version-script="$tinfo_tmp/tinfo5.map" \
      -Wl,-soname,libtinfo.so.5 \
      -o "$HOME/.local/lib/libtinfo.so.5"
  fi
  rm -rf "$tinfo_tmp"
fi
export LD_LIBRARY_PATH="$HOME/.local/lib:${LD_LIBRARY_PATH:-}"
export PATH="$HOME/.local/bin:$THEOS/toolchain/linux/iphone/bin:$PATH"

extract_strip_top() {
  mkdir -p "$2"
  tar -xzf "$1" -C "$2" --strip-components=1
}

if [ ! -f "$THEOS/makefiles/common.mk" ] || [ ! -d "$THEOS/vendor/include" ] || [ ! -d "$THEOS/vendor/lib" ]; then
  echo "[theos] Bootstrapping Theos into $THEOS..."
  mkdir -p "$THEOS"
  extract_strip_top "$cache_dir/theos-master.tar.gz" "$THEOS"
  extract_strip_top "$cache_dir/theos-headers.tar.gz" "$THEOS/vendor/include"
  extract_strip_top "$cache_dir/theos-lib.tar.gz" "$THEOS/vendor/lib"
  extract_strip_top "$cache_dir/theos-logos.tar.gz" "$THEOS/vendor/logos"
  extract_strip_top "$cache_dir/theos-nic.tar.gz" "$THEOS/vendor/nic"
  extract_strip_top "$cache_dir/theos-dm.pl.tar.gz" "$THEOS/vendor/dm.pl"
fi
mkdir -p "$THEOS/vendor/include/.git" "$THEOS/vendor/lib/.git"

if [ ! -d "$THEOS/sdks/iPhoneOS11.4.sdk/System/Library/Frameworks/JavaScriptCore.framework" ]; then
  echo "[theos] Installing iPhoneOS11.4.sdk..."
  mkdir -p "$THEOS/sdks"
  tar -xJf "$cache_dir/iPhoneOS11.4.sdk.tar.xz" -C "$THEOS/sdks"
fi

if [ "$(uname -s)" = "Linux" ]; then
  if [ ! -x "$THEOS/toolchain/linux/iphone/bin/arm64-apple-darwin14-ld" ] && [ ! -x "$THEOS/toolchain/linux/iphone/bin/ld" ]; then
    echo "[theos] Installing Linux iOS arm64 Clang toolchain..."
    mkdir -p "$THEOS/toolchain"
    tar --lzma -xf "$cache_dir/linux-ios-arm64e-clang-toolchain.tar.lzma" -C "$THEOS/toolchain"
    if [ -d "$THEOS/toolchain/ios-arm64e-clang-toolchain" ] && [ ! -d "$THEOS/toolchain/linux/iphone" ]; then
      mkdir -p "$THEOS/toolchain/linux"
      mv "$THEOS/toolchain/ios-arm64e-clang-toolchain" "$THEOS/toolchain/linux/iphone"
    fi
  fi
fi

if ! command -v ldid >/dev/null 2>&1; then
  arch=$(uname -m)
  ldid_file="ldid_linux_x86_64"
  if [ "$arch" = "aarch64" ] || [ "$arch" = "arm64" ]; then
    ldid_file="ldid_linux_aarch64"
  fi
  cp "$cache_dir/$ldid_file" "$HOME/.local/bin/ldid"
  chmod 0755 "$HOME/.local/bin/ldid"
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -R "$project/src/native/." "$work/"
cd "$work"

make clean >/dev/null 2>&1 || true
make FINALPACKAGE=1

app_bundle=$(find "$work/app/.theos/obj" -maxdepth 3 -name "${APP_NAME}.app" -type d | head -n 1)
daemon_bin=$(find "$work/daemon/.theos/obj" -maxdepth 3 -name "$DAEMON_NAME" -type f | head -n 1)
tweak_dylib=$(find "$work/tweak/.theos/obj" -maxdepth 3 -name "${TWEAK_NAME}.dylib" -type f | head -n 1)

ldid -S"$work/daemon/entitlements.plist" "$daemon_bin"
ldid -S "$tweak_dylib"

mkdir -p "$project/dist"
rm -f "$project/dist/${APP_NAME}.ipa" "$project/dist/${BUNDLE_ID}_${APP_VERSION}_iphoneos-arm.deb"

# 1. Self-contained .ipa (strips .dSYM before ldid to prevent signing crash).
mkdir -p "$work/Payload"
cp -R "$app_bundle" "$work/Payload/${APP_NAME}.app"
rm -rf "$work/Payload/${APP_NAME}.app/"*.dSYM
cp -R "$work/app/Resources/." "$work/Payload/${APP_NAME}.app/"
mkdir -p "$work/Payload/${APP_NAME}.app/daemon"
cp "$daemon_bin" "$work/Payload/${APP_NAME}.app/daemon/$DAEMON_NAME"
cp "$tweak_dylib" "$work/Payload/${APP_NAME}.app/daemon/${TWEAK_NAME}.dylib"
cp "$work/tweak/TweakFilter.plist" "$work/Payload/${APP_NAME}.app/daemon/${TWEAK_NAME}.plist"
cp "$work/daemon/LaunchDaemon.plist" "$work/Payload/${APP_NAME}.app/daemon/${DAEMON_LABEL}.plist"
cp "$project/dist/$JS_BUNDLE_NAME" "$work/Payload/${APP_NAME}.app/daemon/main.js"
chmod 0755 "$work/Payload/${APP_NAME}.app/${APP_NAME}" "$work/Payload/${APP_NAME}.app/daemon/$DAEMON_NAME" "$work/Payload/${APP_NAME}.app/daemon/${TWEAK_NAME}.dylib"
ldid -S "$work/Payload/${APP_NAME}.app/${APP_NAME}"

(cd "$work" && if command -v zip >/dev/null 2>&1; then zip -qry "${APP_NAME}.ipa" Payload; else python3 -m zipfile -c "${APP_NAME}.ipa" Payload; fi)
cp "$work/${APP_NAME}.ipa" "$project/dist/${APP_NAME}.ipa"

# 2. Cydia-compatible .deb saved flat in dist/.
if command -v dpkg-deb >/dev/null 2>&1; then
  debroot="$work/debroot"
  mkdir -p \
    "$debroot/DEBIAN" \
    "$debroot/Applications" \
    "$debroot/usr/local/bin" \
    "$debroot/Library/LaunchDaemons" \
    "$debroot/Library/MobileSubstrate/DynamicLibraries" \
    "$debroot${RUNTIME_DIR}"

  cp -R "$work/Payload/${APP_NAME}.app" "$debroot/Applications/${APP_NAME}.app"
  rm -rf "$debroot/Applications/${APP_NAME}.app/daemon"
  cp "$daemon_bin" "$debroot/usr/local/bin/$DAEMON_NAME"
  cp "$tweak_dylib" "$debroot/Library/MobileSubstrate/DynamicLibraries/${TWEAK_NAME}.dylib"
  cp "$work/tweak/TweakFilter.plist" "$debroot/Library/MobileSubstrate/DynamicLibraries/${TWEAK_NAME}.plist"
  cp "$work/daemon/LaunchDaemon.plist" "$debroot/Library/LaunchDaemons/${DAEMON_LABEL}.plist"
  cp "$project/dist/$JS_BUNDLE_NAME" "$debroot${RUNTIME_DIR}/main.js"

  chmod 0755 \
    "$debroot/DEBIAN" \
    "$debroot/usr/local/bin/$DAEMON_NAME" \
    "$debroot/Applications/${APP_NAME}.app/${APP_NAME}" \
    "$debroot/Library/MobileSubstrate/DynamicLibraries/${TWEAK_NAME}.dylib"
  chmod 0644 \
    "$debroot/Library/LaunchDaemons/${DAEMON_LABEL}.plist" \
    "$debroot/Library/MobileSubstrate/DynamicLibraries/${TWEAK_NAME}.plist" \
    "$debroot${RUNTIME_DIR}/main.js"

  cat > "$debroot/DEBIAN/control" << EOF
Package: ${BUNDLE_ID}
Name: ${APP_NAME}
Version: ${APP_VERSION}
Architecture: iphoneos-arm
Description: ${APP_DESC}
Maintainer: ${APP_NAME}
Author: ${APP_NAME}
Section: Utilities
Depends: firmware (>= 7.0), mobilesubstrate
EOF

  tcc_postinst=""
  for svc in $TCC_SERVICES; do
    tcc_postinst="${tcc_postinst}
if command -v sqlite3 >/dev/null 2>&1 && [ -f /var/mobile/Library/TCC/TCC.db ]; then
  sqlite3 /var/mobile/Library/TCC/TCC.db \"INSERT OR REPLACE INTO access (service, client, client_type, allowed, prompt_count) VALUES ('${svc}', '${DAEMON_LABEL}', 0, 1, 1);\" 2>/dev/null || true
fi"
  done

  cat > "$debroot/DEBIAN/postinst" << EOF
#!/bin/sh
set -e
mkdir -p "${RUNTIME_DIR}" "${RUNTIME_DIR}/data" "${RUNTIME_DIR}/tmp"
if [ ! -f "${RUNTIME_DIR}/.state" ]; then
  printf "0" > "${RUNTIME_DIR}/.state"
fi
chown -R mobile:mobile "${RUNTIME_DIR}" 2>/dev/null || true
chmod 0755 "${RUNTIME_DIR}" "${RUNTIME_DIR}/data" "${RUNTIME_DIR}/tmp"
${tcc_postinst}
chown root:wheel \
  "/Library/LaunchDaemons/${DAEMON_LABEL}.plist" \
  "/usr/local/bin/${DAEMON_NAME}" \
  "/Library/MobileSubstrate/DynamicLibraries/${TWEAK_NAME}.dylib" \
  "/Library/MobileSubstrate/DynamicLibraries/${TWEAK_NAME}.plist" 2>/dev/null || true
chown -R root:wheel "/Applications/${APP_NAME}.app" 2>/dev/null || true
launchctl unload "/Library/LaunchDaemons/${DAEMON_LABEL}.plist" 2>/dev/null || true
launchctl load -w "/Library/LaunchDaemons/${DAEMON_LABEL}.plist" 2>/dev/null || true
su mobile -c uicache 2>/dev/null || uicache 2>/dev/null || true
if [ -z "\${CYDIA:-}" ]; then
  killall -9 SpringBoard 2>/dev/null || true
fi
exit 0
EOF

  cat > "$debroot/DEBIAN/prerm" << EOF
#!/bin/sh
set -e
launchctl unload "/Library/LaunchDaemons/${DAEMON_LABEL}.plist" 2>/dev/null || true
exit 0
EOF

  chmod 0755 "$debroot/DEBIAN/postinst" "$debroot/DEBIAN/prerm"
  chmod 0644 "$debroot/DEBIAN/control"

  deb_name="${BUNDLE_ID}_${APP_VERSION}_iphoneos-arm.deb"
  if dpkg-deb --help 2>&1 | grep -q -- "--root-owner-group"; then
    dpkg-deb --root-owner-group -Zgzip -b "$debroot" "$project/dist/$deb_name" >/dev/null
  elif command -v fakeroot >/dev/null 2>&1; then
    fakeroot dpkg-deb -Zgzip -b "$debroot" "$project/dist/$deb_name" >/dev/null
  else
    dpkg-deb -Zgzip -b "$debroot" "$project/dist/$deb_name" >/dev/null
  fi
fi

echo "Built flat iOS 7 deliverables in $project/dist:"
ls -lh "$project/dist/${APP_NAME}.ipa"
