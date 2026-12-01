const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const http = require('http');
const fs = require('fs');
const { createSessionServer } = require('./sessionServer');
const { startTunnel } = require('./tunnel');
const persistence = require('./persistence');

let mainWindow;
let httpServer;
let serverRef = null;
const session = { url: null, port: null, tunnelProc: null, error: null };

// Корень приложения: в dev — папка проекта, в упакованном — внутри asar.
const APP_ROOT = app.getAppPath();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1500, height: 950,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
    },
  });
  mainWindow.loadFile(path.join(APP_ROOT, 'index.html'));
}

function serveStatic(req, res) {
  const url = req.url.split('?')[0];
  let file = null;
  if (['/', '/client', '/client.html'].includes(url)) file = path.join(APP_ROOT, 'client', 'client.html');
  else if (url === '/client.js') file = path.join(APP_ROOT, 'client', 'client.js');
  else if (url === '/app.js') file = path.join(APP_ROOT, 'app.js');
  else if (url === '/style.css') file = path.join(APP_ROOT, 'style.css');

  if (!file || !fs.existsSync(file)) { res.writeHead(404); res.end('Not found'); return; }
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8' };
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

async function startSession() {
  if (session.url || session.error) return publicSession();
  httpServer = http.createServer(serveStatic);
  serverRef = createSessionServer(httpServer);
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  session.port = httpServer.address().port;
  try {
    const t = await startTunnel(session.port);
    session.url = t.url;
    session.tunnelProc = t.proc;
  } catch (e) {
    session.error = e.message;
  }
  return publicSession();
}

function publicSession() {
  return {
    url: session.url,
    port: session.port,
    error: session.error,
    hostToken: serverRef?.state.hostToken,
    guestToken: serverRef?.state.guestToken,
    sessionId: serverRef?.state.sessionId,
  };
}

ipcMain.handle('session:start', startSession);
ipcMain.handle('session:get', publicSession);

ipcMain.handle('project:save', async (_e, project) => {
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    defaultPath: 'project.DDproj',
    filters: [{ name: 'Multi-Dedal Project', extensions: ['DDproj'] }],
  });
  if (canceled || !filePath) return { ok: false };
  fs.writeFileSync(filePath, JSON.stringify(project, null, 2));
  return { ok: true, path: filePath };
});

ipcMain.handle('project:load', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    filters: [{ name: 'Multi-Dedal Project', extensions: ['DDproj', 'json'] }],
    properties: ['openFile'],
  });
  if (canceled || !filePaths[0]) return { ok: false };
  try { return { ok: true, data: JSON.parse(fs.readFileSync(filePaths[0], 'utf-8')) }; }
  catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('png:export', async (_e, dataUrl, suggested) => {
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    defaultPath: suggested || 'page.png',
    filters: [{ name: 'PNG', extensions: ['png'] }],
  });
  if (canceled || !filePath) return { ok: false };
  const b64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  fs.writeFileSync(filePath, Buffer.from(b64, 'base64'));
  return { ok: true, path: filePath };
});

/* ---------- Graceful shutdown (Sprint 6.9) ---------- */
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    if (serverRef && serverRef.ydoc) persistence.saveYDoc(serverRef.ydoc);
  } catch (e) { console.error('[shutdown] save error:', e.message); }
  try { if (session.tunnelProc) session.tunnelProc.kill('SIGINT'); } catch {}
  try { if (httpServer) httpServer.close(); } catch {}
}

app.whenReady().then(createWindow);

app.on('before-quit', shutdown);

app.on('window-all-closed', () => {
  shutdown();
  app.quit();
});
