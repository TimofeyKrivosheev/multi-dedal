const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

/**
 * Ищет бинарник cloudflared в порядке приоритета:
 *  1. process.resourcesPath (упакованное приложение, extraResources)
 *  2. рядом с модулем (dev-режим)
 *  3. PATH (системная установка)
 */
function findCloudflared() {
  const exe = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const candidates = [];

  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, exe));
    candidates.push(path.join(process.resourcesPath, 'cloudflared', exe));
  }
  candidates.push(path.join(__dirname, exe));
  candidates.push(path.join(__dirname, 'cloudflared', exe));

  for (const c of candidates) {
    try { fs.accessSync(c, fs.constants.X_OK); return c; } catch {}
    try { fs.accessSync(c); return c; } catch {}
  }
  // fallback — искать в PATH
  return exe;
}

function startQuickTunnel(port) {
  return new Promise((resolve, reject) => {
    const proc = spawn(findCloudflared(), ['tunnel', '--url', `http://localhost:${port}`, '--no-autoupdate'], {
      shell: process.platform === 'win32',
    });
    let done = false, buf = '';
    const timeout = setTimeout(() => {
      if (done) return;
      done = true;
      try { proc.kill(); } catch {}
      reject(new Error('cloudflared не выдал URL за 30 сек. Проверьте установку и доступ к *.trycloudflare.com'));
    }, 30000);
    const scan = (chunk) => {
      buf += chunk.toString();
      process.stdout.write('[cloudflared] ' + chunk);
      const m = buf.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m && !done) { done = true; clearTimeout(timeout); resolve({ url: m[0], proc }); }
    };
    proc.stdout.on('data', scan);
    proc.stderr.on('data', scan);
    proc.on('error', (e) => { if (!done) { done = true; clearTimeout(timeout); reject(e); } });
    proc.on('exit', (c) => { if (!done) { done = true; clearTimeout(timeout); reject(new Error('cloudflared exit ' + c)); } });
  });
}

async function startTunnel(port) {
  // Sprint 4.8: если задан CLOUDFLARE_TUNNEL_NAME + CLOUDFLARE_TUNNEL_URL — используем named tunnel
  const name = process.env.CLOUDFLARE_TUNNEL_NAME;
  const fixedUrl = process.env.CLOUDFLARE_TUNNEL_URL;
  if (name && fixedUrl) {
    console.log('[tunnel] using named tunnel:', name, '->', fixedUrl);
    const proc = spawn(findCloudflared(), ['tunnel', 'run', name, '--url', `http://localhost:${port}`], {
      shell: process.platform === 'win32',
    });
    proc.stdout.on('data', (c) => process.stdout.write('[cloudflared] ' + c));
    proc.stderr.on('data', (c) => process.stdout.write('[cloudflared] ' + c));
    return { url: fixedUrl, proc, named: true };
  }
  return { ...(await startQuickTunnel(port)), named: false };
}

module.exports = { startTunnel, startQuickTunnel, findCloudflared };
