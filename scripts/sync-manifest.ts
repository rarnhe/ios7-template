import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppManifest } from '../build.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cEscape(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function renderGeneratedFiles(manifest: AppManifest): Record<string, string> {
  const generatedHeader = `// AUTO-GENERATED from app.manifest.json by scripts/sync-manifest.ts. DO NOT EDIT MANUALLY.
#ifndef APP_GENERATED_CONFIG_H
#define APP_GENERATED_CONFIG_H

#define APP_DISPLAY_NAME "${cEscape(manifest.displayName)}"
#define APP_BUNDLE_ID "${cEscape(manifest.bundleId)}"
#define APP_DAEMON_NAME "${cEscape(manifest.daemonName)}"
#define APP_DAEMON_LABEL "${cEscape(manifest.daemonLabel)}"
#define APP_TWEAK_NAME "${cEscape(manifest.tweakName)}"
#define APP_RUNTIME_DIR "${cEscape(manifest.runtimeDir)}"
#define APP_STATE_FILE "${cEscape(manifest.runtimeDir)}/.state"
#define APP_PID_FILE "${cEscape(manifest.runtimeDir)}/daemon.pid"
#define APP_LOG_FILE "${cEscape(manifest.runtimeDir)}/daemon.log"
#define APP_MAIN_JS_FILE "${cEscape(manifest.runtimeDir)}/main.js"
#define APP_DATA_DIR "${cEscape(manifest.runtimeDir)}/data"
#define APP_TMP_DIR "${cEscape(manifest.runtimeDir)}/tmp"
#define APP_BUNDLE_PATH "/Applications/${cEscape(manifest.displayName)}.app"
#define APP_DAEMON_BIN_PATH "/usr/local/bin/${cEscape(manifest.daemonName)}"
#define APP_FALLBACK_DAEMON_BIN_PATH "/Applications/${cEscape(manifest.displayName)}.app/daemon/${cEscape(manifest.daemonName)}"

#define APP_NOTIFY_TOGGLE "${cEscape(manifest.notifyPrefix)}.toggle"
#define APP_NOTIFY_START "${cEscape(manifest.notifyPrefix)}.start"
#define APP_NOTIFY_STOP "${cEscape(manifest.notifyPrefix)}.stop"
#define APP_NOTIFY_STATE "${cEscape(manifest.notifyPrefix)}.state"
#define APP_NOTIFY_RELOAD "${cEscape(manifest.notifyPrefix)}.reload"
#define APP_NOTIFY_TWEAK "${cEscape(manifest.notifyPrefix)}.tweak"
#define APP_QUEUE_LABEL "${cEscape(manifest.notifyPrefix)}.queue"

#define APP_DEFAULT_PORT ${manifest.defaultPort}
#define APP_LOCALHOST_URL "http://127.0.0.1:${manifest.defaultPort}/"

#endif
`;

  const topMakefile = `# AUTO-GENERATED from app.manifest.json by scripts/sync-manifest.ts.
TARGET := iphone:clang:${manifest.sdkVersion}:${manifest.minIosVersion}
ARCHS := ${manifest.archs}

include $(THEOS)/makefiles/common.mk

SUBPROJECTS += app daemon tweak

include $(THEOS_MAKE_PATH)/aggregate.mk
`;

  const appMakefile = `# AUTO-GENERATED from app.manifest.json by scripts/sync-manifest.ts.
TARGET := iphone:clang:${manifest.sdkVersion}:${manifest.minIosVersion}
ARCHS := ${manifest.archs}

include $(THEOS)/makefiles/common.mk

APPLICATION_NAME = ${manifest.displayName}
${manifest.displayName}_FILES = main.m
${manifest.displayName}_FRAMEWORKS = UIKit Foundation AudioToolbox
${manifest.displayName}_CFLAGS = -fobjc-arc -fno-objc-exceptions -fno-exceptions -fno-threadsafe-statics -I../includes -Wno-expansion-to-defined -Wno-deprecated-declarations

include $(THEOS_MAKE_PATH)/application.mk
`;

  const appInfoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>CFBundleDevelopmentRegion</key>
\t<string>zh_CN</string>
\t<key>CFBundleDisplayName</key>
\t<string>${xmlEscape(manifest.displayName)}</string>
\t<key>CFBundleExecutable</key>
\t<string>${xmlEscape(manifest.displayName)}</string>
\t<key>CFBundleIconFiles</key>
\t<array>
\t\t<string>Icon-76.png</string>
\t\t<string>Icon-76@2x.png</string>
\t\t<string>Icon-60@2x.png</string>
\t\t<string>Icon-Small-40.png</string>
\t\t<string>Icon-Small-40@2x.png</string>
\t</array>
\t<key>CFBundleIcons</key>
\t<dict>
\t\t<key>CFBundlePrimaryIcon</key>
\t\t<dict>
\t\t\t<key>CFBundleIconFiles</key>
\t\t\t<array>
\t\t\t\t<string>Icon-60@2x.png</string>
\t\t\t\t<string>Icon-Small-40@2x.png</string>
\t\t\t</array>
\t\t\t<key>UIPrerenderedIcon</key>
\t\t\t<true/>
\t\t</dict>
\t</dict>
\t<key>CFBundleIcons~ipad</key>
\t<dict>
\t\t<key>CFBundlePrimaryIcon</key>
\t\t<dict>
\t\t\t<key>CFBundleIconFiles</key>
\t\t\t<array>
\t\t\t\t<string>Icon-76.png</string>
\t\t\t\t<string>Icon-76@2x.png</string>
\t\t\t\t<string>Icon-Small-40.png</string>
\t\t\t\t<string>Icon-Small-40@2x.png</string>
\t\t\t</array>
\t\t\t<key>UIPrerenderedIcon</key>
\t\t\t<true/>
\t\t</dict>
\t</dict>
\t<key>CFBundleIdentifier</key>
\t<string>${xmlEscape(manifest.bundleId)}</string>
\t<key>CFBundleInfoDictionaryVersion</key>
\t<string>6.0</string>
\t<key>CFBundleName</key>
\t<string>${xmlEscape(manifest.displayName)}</string>
\t<key>CFBundlePackageType</key>
\t<string>APPL</string>
\t<key>CFBundleShortVersionString</key>
\t<string>${xmlEscape(manifest.version)}</string>
\t<key>CFBundleVersion</key>
\t<string>1</string>
\t<key>LSRequiresIPhoneOS</key>
\t<true/>
\t<key>MinimumOSVersion</key>
\t<string>${xmlEscape(manifest.minIosVersion)}</string>
\t<key>UIDeviceFamily</key>
\t<array>
\t\t<integer>1</integer>
\t\t<integer>2</integer>
\t</array>
\t<key>UIApplicationExitsOnSuspend</key>
\t<true/>
\t<key>UIPrerenderedIcon</key>
\t<true/>
</dict>
</plist>
`;

  const daemonMakefile = `# AUTO-GENERATED from app.manifest.json by scripts/sync-manifest.ts.
# IMPORTANT: LaunchDaemon MUST NOT link UIKit.
TARGET := iphone:clang:${manifest.sdkVersion}:${manifest.minIosVersion}
ARCHS := ${manifest.archs}

include $(THEOS)/makefiles/common.mk

TOOL_NAME = ${manifest.daemonName}
${manifest.daemonName}_FILES = main.m
${manifest.daemonName}_FRAMEWORKS = Foundation JavaScriptCore
${manifest.daemonName}_CFLAGS = -fobjc-arc -fno-objc-exceptions -fno-exceptions -fno-threadsafe-statics -I../includes -Wno-expansion-to-defined -Wno-deprecated-declarations
${manifest.daemonName}_LDFLAGS = -Wl,-sectcreate,__TEXT,__info_plist,Info.plist
${manifest.daemonName}_CODESIGN_FLAGS = -Sentitlements.plist

include $(THEOS_MAKE_PATH)/tool.mk
`;

  const daemonInfoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>CFBundleIdentifier</key>
\t<string>${xmlEscape(manifest.daemonLabel)}</string>
\t<key>CFBundleName</key>
\t<string>${xmlEscape(manifest.daemonName)}</string>
\t<key>CFBundleVersion</key>
\t<string>${xmlEscape(manifest.version)}</string>
</dict>
</plist>
`;

  const tccBlock =
    manifest.tccServices.length > 0
      ? `\t<key>com.apple.private.tcc.allow</key>\n\t<array>\n${manifest.tccServices
          .map(s => `\t\t<string>${xmlEscape(s)}</string>`)
          .join('\n')}\n\t</array>\n`
      : '';

  const daemonEntitlements = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${tccBlock}\t<key>com.apple.springboard.openurlinbackground</key>
\t<true/>
</dict>
</plist>
`;

  const launchDaemonPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${xmlEscape(manifest.daemonLabel)}</string>
\t<key>UserName</key>
\t<string>mobile</string>
\t<key>ProgramArguments</key>
\t<array>
\t\t<string>/usr/local/bin/${xmlEscape(manifest.daemonName)}</string>
\t</array>
\t<key>RunAtLoad</key>
\t<true/>
\t<key>KeepAlive</key>
\t<true/>
</dict>
</plist>
`;

  const tweakMakefile = `# AUTO-GENERATED from app.manifest.json by scripts/sync-manifest.ts.
TARGET := iphone:clang:${manifest.sdkVersion}:${manifest.minIosVersion}
ARCHS := ${manifest.archs}

include $(THEOS)/makefiles/common.mk

TWEAK_NAME = ${manifest.tweakName}
${manifest.tweakName}_FILES = Tweak.m
${manifest.tweakName}_FRAMEWORKS = UIKit Foundation AudioToolbox CoreGraphics
${manifest.tweakName}_CFLAGS = -fobjc-arc -fno-objc-exceptions -fno-exceptions -fno-threadsafe-statics -I../includes -Wno-expansion-to-defined -Wno-deprecated-declarations

include $(THEOS_MAKE_PATH)/tweak.mk
`;

  const tweakFilterPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Filter</key>
\t<dict>
\t\t<key>Bundles</key>
\t\t<array>
\t\t\t<string>com.apple.springboard</string>
\t\t</array>
\t</dict>
</dict>
</plist>
`;

  return {
    'src/native/includes/AppGeneratedConfig.h': generatedHeader,
    'src/native/Makefile': topMakefile,
    'src/native/app/Makefile': appMakefile,
    'src/native/app/Resources/Info.plist': appInfoPlist,
    'src/native/daemon/Makefile': daemonMakefile,
    'src/native/daemon/Info.plist': daemonInfoPlist,
    'src/native/daemon/entitlements.plist': daemonEntitlements,
    'src/native/daemon/LaunchDaemon.plist': launchDaemonPlist,
    'src/native/tweak/Makefile': tweakMakefile,
    'src/native/tweak/TweakFilter.plist': tweakFilterPlist
  };
}

export function syncManifest(projectRoot: string = ROOT, checkOnly = false): string[] {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(projectRoot, 'app.manifest.json'), 'utf8')
  ) as AppManifest;

  const drifted: string[] = [];

  // 1. Check/sync package.json metadata fields
  const pkgPath = path.join(projectRoot, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
  if (
    pkg.name !== manifest.name ||
    pkg.version !== manifest.version ||
    pkg.description !== manifest.description
  ) {
    drifted.push('package.json');
    if (!checkOnly) {
      pkg.name = manifest.name;
      pkg.version = manifest.version;
      pkg.description = manifest.description;
      fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
    }
  }

  // 2. Check/sync generated native files
  const files = renderGeneratedFiles(manifest);
  for (const [relPath, expected] of Object.entries(files)) {
    const absPath = path.join(projectRoot, relPath);
    const current = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : null;
    if (current !== expected) {
      drifted.push(relPath);
      if (!checkOnly) {
        fs.mkdirSync(path.dirname(absPath), { recursive: true });
        fs.writeFileSync(absPath, expected, 'utf8');
      }
    }
  }

  return drifted;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const checkOnly = process.argv.includes('--check');
  const drifted = syncManifest(ROOT, checkOnly);
  if (checkOnly) {
    if (drifted.length > 0) {
      console.error('Manifest drift detected in:\n  - ' + drifted.join('\n  - '));
      console.error('Run `npm run sync:manifest` to regenerate.');
      process.exitCode = 1;
    } else {
      console.log('All generated native files and package.json match app.manifest.json.');
    }
  } else {
    console.log(
      drifted.length > 0
        ? 'Synced from app.manifest.json:\n  - ' + drifted.join('\n  - ')
        : 'Already in sync with app.manifest.json.'
    );
  }
}
