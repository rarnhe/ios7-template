import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRelease } from '../build.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

interface DownloadAsset {
  key: string;
  fileName: string;
  url: string;
}

const THEOS_ASSETS: DownloadAsset[] = [
  { key: 'NEEDS_THEOS', fileName: 'theos-master.tar.gz', url: 'https://github.com/theos/theos/archive/refs/heads/master.tar.gz' },
  { key: 'NEEDS_THEOS', fileName: 'theos-headers.tar.gz', url: 'https://github.com/theos/headers/archive/refs/heads/master.tar.gz' },
  { key: 'NEEDS_THEOS', fileName: 'theos-lib.tar.gz', url: 'https://github.com/theos/lib/archive/refs/heads/master.tar.gz' },
  { key: 'NEEDS_THEOS', fileName: 'theos-logos.tar.gz', url: 'https://github.com/theos/logos/archive/refs/heads/master.tar.gz' },
  { key: 'NEEDS_THEOS', fileName: 'theos-nic.tar.gz', url: 'https://github.com/theos/nic/archive/refs/heads/master.tar.gz' },
  { key: 'NEEDS_THEOS', fileName: 'theos-dm.pl.tar.gz', url: 'https://github.com/theos/dm.pl/archive/refs/heads/master.tar.gz' },
  {
    key: 'NEEDS_SDK',
    fileName: 'iPhoneOS11.4.sdk.tar.xz',
    url: 'https://github.com/theos/sdks/releases/download/master-146e41f/iPhoneOS11.4.sdk.tar.xz'
  },
  {
    key: 'NEEDS_TOOLCHAIN',
    fileName: 'linux-ios-arm64e-clang-toolchain.tar.lzma',
    url: 'https://github.com/sbingner/llvm-project/releases/download/v10.0.0-2/linux-ios-arm64e-clang-toolchain.tar.lzma'
  }
];

function toWslPath(winPath: string, env: NodeJS.ProcessEnv): string {
  const resolved = path.win32.resolve(winPath);
  const driveMatch = /^([a-zA-Z]):\\(.*)$/.exec(resolved);
  if (driveMatch) {
    const drive = driveMatch[1].toLowerCase();
    const rest = driveMatch[2].replace(/\\/g, '/');
    return rest ? `/mnt/${drive}/${rest}` : `/mnt/${drive}`;
  }
  const probe = spawnSync('wsl.exe', ['--exec', 'wslpath', '-a', '-u', resolved], { encoding: 'utf8', env });
  if (probe.status === 0 && probe.stdout.trim()) {
    return probe.stdout.trim();
  }
  throw new Error(`Cannot translate Windows path to WSL path: ${resolved}`);
}

function makeBashEnv(): NodeJS.ProcessEnv {
  return { ...process.env, WSL_UTF8: '1' };
}

function runBashViaStdin(
  scriptLf: string,
  args: string[],
  captureOutput: boolean
): { status: number; stdout: string; stderr: string } {
  const isWin = process.platform === 'win32';
  const cmd = isWin ? 'wsl.exe' : 'bash';
  const cmdArgs = isWin ? ['--exec', 'bash', '-s', '--', ...args] : ['-s', '--', ...args];
  const res = spawnSync(cmd, cmdArgs, {
    input: scriptLf,
    encoding: 'utf8',
    stdio: captureOutput ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'inherit', 'inherit'],
    env: makeBashEnv(),
    maxBuffer: 32 * 1024 * 1024
  });
  if (res.error) throw res.error;
  return { status: res.status ?? 1, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

async function downloadOnHost(url: string, destPath: string): Promise<void> {
  if (fs.existsSync(destPath) && fs.statSync(destPath).size > 1024) return;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.part`;
  if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });

  console.log(`[theos-bootstrap] Downloading ${path.basename(destPath)}...`);
  const curlBin = process.platform === 'win32' ? 'curl.exe' : 'curl';
  const curlRes = spawnSync(curlBin, ['-fL', '--retry', '3', '--connect-timeout', '20', '-o', tmpPath, url], {
    stdio: 'inherit'
  });
  if (curlRes.status === 0 && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 1024) {
    fs.renameSync(tmpPath, destPath);
    return;
  }
  if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });

  const resp = await fetch(url, { redirect: 'follow' });
  if (!resp.ok) throw new Error(`Download failed (${resp.status}): ${url}`);
  fs.writeFileSync(tmpPath, Buffer.from(await resp.arrayBuffer()));
  fs.renameSync(tmpPath, destPath);
}

async function prestageTheosArchives(projectRoot: string): Promise<void> {
  const probeScript = [
    'set -eu',
    'THEOS_DIR="${THEOS:-$HOME/theos}"',
    'export PATH="$HOME/.local/bin:$THEOS_DIR/toolchain/linux/iphone/bin:$PATH"',
    'echo "ARCH=$(uname -m)"',
    '[ -f "$THEOS_DIR/makefiles/common.mk" ] && [ -e "$THEOS_DIR/vendor/include/.git" ] && [ -e "$THEOS_DIR/vendor/lib/.git" ] || echo "NEEDS_THEOS=1"',
    '[ -d "$THEOS_DIR/sdks/iPhoneOS11.4.sdk/System/Library/Frameworks/JavaScriptCore.framework" ] || echo "NEEDS_SDK=1"',
    'if [ "$(uname -s)" = "Linux" ]; then',
    '  [ -x "$THEOS_DIR/toolchain/linux/iphone/bin/arm64-apple-darwin14-ld" ] || [ -x "$THEOS_DIR/toolchain/linux/iphone/bin/ld" ] || echo "NEEDS_TOOLCHAIN=1"',
    'fi',
    'command -v ldid >/dev/null 2>&1 || echo "NEEDS_LDID=1"'
  ].join('\n');

  const probe = runBashViaStdin(probeScript + '\n', [], true);
  if (probe.status !== 0) {
    throw new Error(
      process.platform === 'win32'
        ? 'Cannot invoke WSL bash. Please verify WSL Ubuntu is installed (`wsl --status`).'
        : 'Failed to probe bash/Theos environment.'
    );
  }

  const flags = new Set<string>();
  let arch = 'x86_64';
  for (const line of probe.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('ARCH=')) arch = trimmed.slice(5);
    else if (trimmed.endsWith('=1')) flags.add(trimmed.split('=')[0]);
  }
  if (flags.size === 0) return;

  const cacheDir = path.join(projectRoot, '.theos-cache');
  for (const asset of THEOS_ASSETS) {
    if (flags.has(asset.key)) {
      await downloadOnHost(asset.url, path.join(cacheDir, asset.fileName));
    }
  }
  if (flags.has('NEEDS_LDID')) {
    const isArm64 = arch === 'aarch64' || arch === 'arm64';
    const ldidFile = isArm64 ? 'ldid_linux_aarch64' : 'ldid_linux_x86_64';
    await downloadOnHost(
      `https://github.com/ProcursusTeam/ldid/releases/download/v2.1.5-procursus8/${ldidFile}`,
      path.join(cacheDir, ldidFile)
    );
  }
}

async function main(): Promise<void> {
  await buildRelease({ projectRoot: ROOT });
  await prestageTheosArchives(ROOT);

  const env = makeBashEnv();
  const targetProjectPath = process.platform === 'win32' ? toWslPath(ROOT, env) : ROOT;
  const rawScript = fs.readFileSync(path.join(ROOT, 'scripts/package-ios.sh'), 'utf8');
  const lfScript = rawScript.replace(/\r\n?/g, '\n');

  const res = runBashViaStdin(lfScript, [targetProjectPath], false);
  if (res.status !== 0) {
    process.exitCode = res.status;
  }
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
