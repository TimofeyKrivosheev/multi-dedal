const fs = require('fs');
const path = require('path');
const Y = require('yjs');

/**
 * Каталог данных.
 * В упакованном Electron-приложении (asar) писать рядом с кодом нельзя,
 * поэтому используем app.getPath('userData'). Вне Electron (тесты, CLI) —
 * папка data рядом с модулем.
 */
function resolveDataDir() {
  try {
    // eslint-disable-next-line global-require
    const electron = require('electron');
    if (electron && electron.app && typeof electron.app.getPath === 'function') {
      return path.join(electron.app.getPath('userData'), 'data');
    }
  } catch (_) { /* не Electron — ок */ }
  return path.join(__dirname, 'data');
}

const DATA_DIR = resolveDataDir();
const DATA_FILE = path.join(DATA_DIR, 'session.json');   // legacy JSON (Sprint 1-4)
const YDOC_FILE = path.join(DATA_DIR, 'ydoc.bin');       // Sprint 5: бинарный Y.Doc

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

/* ---------- Legacy JSON (Sprint 1-4) ---------- */
function load() {
  try {
    if (!fs.existsSync(DATA_FILE)) return null;
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'));
  } catch (e) {
    console.error('[persistence] load error:', e.message);
    return null;
  }
}

function save(data) {
  try {
    ensureDir();
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  } catch (e) {
    console.error('[persistence] save error:', e.message);
  }
}

function clear() {
  try { if (fs.existsSync(DATA_FILE)) fs.unlinkSync(DATA_FILE); } catch {}
}

/* ---------- Y.Doc binary (Sprint 5) ---------- */
function hasYDoc() {
  return fs.existsSync(YDOC_FILE);
}

function loadYDoc() {
  try {
    if (!fs.existsSync(YDOC_FILE)) return null;
    const buf = fs.readFileSync(YDOC_FILE);
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, new Uint8Array(buf));
    return ydoc;
  } catch (e) {
    console.error('[persistence] loadYDoc error:', e.message);
    return null;
  }
}

function saveYDoc(ydoc) {
  try {
    ensureDir();
    const update = Y.encodeStateAsUpdate(ydoc);
    fs.writeFileSync(YDOC_FILE, Buffer.from(update));
  } catch (e) {
    console.error('[persistence] saveYDoc error:', e.message);
  }
}

function clearYDoc() {
  try { if (fs.existsSync(YDOC_FILE)) fs.unlinkSync(YDOC_FILE); } catch {}
}

module.exports = {
  load, save, clear,
  hasYDoc, loadYDoc, saveYDoc, clearYDoc,
  DATA_DIR, DATA_FILE, YDOC_FILE,
};
