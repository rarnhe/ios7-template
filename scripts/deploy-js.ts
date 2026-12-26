import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRelease, readManifest } from '../build.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

async function main(): Promise<void> {
  const host = process.env.IOS_HOST;
  const port = process.env.IOS_PORT || '22';
  const user = process.env.IOS_USER || 'mobile';

  if (!host) {
    console.error('Usage: IOS_HOST=<device-ip> [IOS_PORT=22] [IOS_USER=mobile] npm run deploy:js');
    process.exitCode = 1;
    return;
  }

  const manifest = await readManifest(ROOT);
  const bundlePath = await buildRelease({ projectRoot: ROOT });
  const remoteJsPath = `${manifest.runtimeDir}/main.js`;
  const reloadNotify = `${manifest.notifyPrefix}.reload`;

  console.log(`[deploy:js] Uploading ${path.basename(bundlePath)} -> ${user}@${host}:${remoteJsPath}`);
  const scp = spawnSync('scp', ['-P', port, bundlePath, `${user}@${host}:${remoteJsPath}`], {
    stdio: 'inherit'
  });
  if (scp.status !== 0) {
    process.exitCode = scp.status ?? 1;
    return;
  }

  console.log(`[deploy:js] Triggering Darwin hot-reload notification (${reloadNotify})...`);
  const ssh = spawnSync('ssh', ['-p', port, `${user}@${host}`, `notifyutil -p ${reloadNotify}`], {
    stdio: 'inherit'
  });
  if (ssh.status !== 0) {
    process.exitCode = ssh.status ?? 1;
  }
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
