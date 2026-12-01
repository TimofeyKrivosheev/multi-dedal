/* ============================================================
   Multi-Dedal v3.1 — Sprint 5 (CRDT / Yjs)
   + дедупликация клиентов по имени
   + стабильный groupId
   + host:kick (удаление игрока настоящим хостом)
   ============================================================ */
const { WebSocketServer } = require('ws');
const crypto = require('crypto');
const Y = require('yjs');
const persistence = require('./persistence');

// Стабильный gid: без случайного суффикса, чтобы переподключение
// попадало в ту же группу.
function gidFromName(name) {
  const slug = name.toLowerCase().replace(/[^a-z0-9а-яё]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return 'g-' + (slug || 'user');
}

/* ---------- Y.Doc helpers ---------- */
function getGroups(ydoc) {
  return ydoc.getMap('groups');
}

function yMapToPlain(ymap) {
  if (!ymap) return null;
  if (ymap instanceof Y.Map) {
    const o = {};
    for (const [k, v] of ymap.entries()) o[k] = yValueToPlain(v);
    return o;
  }
  return ymap;
}

function yValueToPlain(v) {
  if (v instanceof Y.Map) return yMapToPlain(v);
  if (v instanceof Y.Array) return v.toArray().map(yValueToPlain);
  if (v instanceof Y.Text) return v.toString();
  return v;
}

function createGroupY(ydoc, gid, name, owner) {
  const groups = getGroups(ydoc);
  const g = new Y.Map();
  g.set('id', gid);
  g.set('name', name);
  g.set('owner', owner);
  const pageOrder = new Y.Array();
  const pages = new Y.Map();
  g.set('pageOrder', pageOrder);
  g.set('pages', pages);
  groups.set(gid, g);
  return g;
}

function createPageY(ydoc, group, pageId, background) {
  const pages = group.get('pages');
  const pageOrder = group.get('pageOrder');
  const p = new Y.Map();
  p.set('id', pageId);
  p.set('background', background || '#ffffff');
  p.set('objects', new Y.Array());
  pages.set(pageId, p);
  pageOrder.push([pageId]);
  return p;
}

function objectToYMap(obj) {
  const m = new Y.Map();
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'cells' && Array.isArray(v)) {
      const outer = new Y.Array();
      for (const row of v) {
        const inner = new Y.Array();
        inner.push(Array.isArray(row) ? row.slice() : []);
        outer.push([inner]);
      }
      m.set('cells', outer);
    } else if (k === 'points' && Array.isArray(v)) {
      m.set('points', v.map((pt) => pt.slice()));
    } else {
      m.set(k, v);
    }
  }
  return m;
}

function yMapToObject(ymap) {
  const o = {};
  for (const [k, v] of ymap.entries()) {
    if (v instanceof Y.Array) {
      if (k === 'cells') {
        o.cells = v.toArray().map((row) => (row instanceof Y.Array ? row.toArray() : row));
      } else {
        o[k] = v.toArray();
      }
    } else if (v instanceof Y.Map) {
      o[k] = yMapToObject(v);
    } else {
      o[k] = v;
    }
  }
  return o;
}

function findObjectIndex(objectsY, objectId) {
  const arr = objectsY.toArray();
  for (let i = 0; i < arr.length; i++) {
    const m = arr[i];
    if (m instanceof Y.Map && m.get('id') === objectId) return i;
  }
  return -1;
}

/* ---------- Миграция legacy JSON -> Y.Doc ---------- */
function migrateLegacy(ydoc, legacy) {
  if (!legacy || !Array.isArray(legacy.groups)) return;
  for (const g of legacy.groups) {
    if (!g || !g.id) continue;
    const gy = createGroupY(ydoc, g.id, g.name || g.id, g.owner || '');
    const pageOrder = gy.get('pageOrder');
    const pages = gy.get('pages');
    const order = Array.isArray(g.pageOrder) ? g.pageOrder : Object.keys(g.pages || {});
    for (const pid of order) {
      const src = (g.pages || {})[pid];
      if (!src) continue;
      const py = new Y.Map();
      py.set('id', pid);
      py.set('background', src.background || '#ffffff');
      const objs = new Y.Array();
      for (const obj of (src.objects || [])) {
        objs.push([objectToYMap(obj)]);
      }
      py.set('objects', objs);
      pages.set(pid, py);
      pageOrder.push([pid]);
    }
  }
  console.log('[sessionServer] migrated legacy JSON -> Y.Doc, groups:', legacy.groups.length);
}

/* ---------- Сервер ---------- */
function createSessionServer(httpServer) {
  const wss = new WebSocketServer({ server: httpServer });

  let ydoc = persistence.loadYDoc();
  const legacy = persistence.load() || {};

  if (!ydoc) {
    ydoc = new Y.Doc();
    if (Array.isArray(legacy.groups) && legacy.groups.length) {
      migrateLegacy(ydoc, legacy);
      persistence.saveYDoc(ydoc);
    }
  }

  const state = {
    sessionId: legacy.sessionId || crypto.randomUUID(),
    hostToken: legacy.hostToken || crypto.randomBytes(16).toString('hex'),
    guestToken: legacy.guestToken || crypto.randomBytes(16).toString('hex'),
    clients: new Map(),
    hostWs: null,
    ydoc,
  };

  let saveTimer = null;
  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      persistence.saveYDoc(ydoc);
    }, 800);
  }

  const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
  const broadcast = (msg, filter) => {
    for (const ws of wss.clients) {
      if (ws.readyState !== 1) continue;
      if (filter && !filter(ws)) continue;
      send(ws, msg);
    }
  };

  const isHost = (ws) => ws === state.hostWs;
  const canSee = (ws, gid) => isHost(ws) || state.clients.get(ws)?.groupId === gid;
  const canEdit = (ws, gid) => isHost(ws) || state.clients.get(ws)?.groupId === gid;

  function groupList() {
    const groups = getGroups(ydoc);
    const out = [];
    for (const [gid, g] of groups.entries()) {
      const pageOrder = g.get('pageOrder');
      const pages = g.get('pages');
      let objectCount = 0;
      if (pageOrder && pages) {
        for (const pid of pageOrder.toArray()) {
          const p = pages.get(pid);
          const objs = p && p.get('objects');
          if (objs) objectCount += objs.length;
        }
      }
      out.push({
        id: gid,
        name: g.get('name'),
        owner: g.get('owner'),
        pageCount: pageOrder ? pageOrder.length : 0,
        objectCount,
      });
    }
    return out;
  }

  function clientList() {
    return [...state.clients.values()].map((c) => ({ name: c.name, groupId: c.groupId, role: c.role }));
  }

  function groupSnapshot(gid) {
    const groups = getGroups(ydoc);
    const g = groups.get(gid);
    if (!g) return null;
    const pageOrder = g.get('pageOrder');
    const pagesY = g.get('pages');
    const pages = {};
    for (const pid of pageOrder.toArray()) {
      const p = pagesY.get(pid);
      if (!p) continue;
      const objsY = p.get('objects');
      pages[pid] = {
        id: pid,
        background: p.get('background') || '#ffffff',
        objects: objsY ? objsY.toArray().map((m) => (m instanceof Y.Map ? yMapToObject(m) : m)) : [],
      };
    }
    return {
      id: gid,
      name: g.get('name'),
      owner: g.get('owner'),
      pageOrder: pageOrder.toArray(),
      pages,
    };
  }

  // Удалить из state.clients все записи с данным именем (кроме keepWs).
  // Возвращает список закрытых сокетов.
  function dropClientsByName(name, keepWs) {
    const dropped = [];
    for (const [w, info] of [...state.clients.entries()]) {
      if (info.name === name && w !== keepWs) {
        state.clients.delete(w);
        dropped.push(w);
      }
    }
    return dropped;
  }

  wss.on('connection', (ws, req) => {
    let token = null;
    try {
      const u = new URL(req.url, 'http://localhost');
      token = u.searchParams.get('t');
    } catch {}
    if (token !== state.hostToken && token !== state.guestToken) {
      try { ws.close(1008, 'Invalid token'); } catch {}
      return;
    }
    const hostFlag = token === state.hostToken;

    ws.once('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return ws.close(); }
      if (msg.type !== 'join') return ws.close();

      const name = (msg.name || '').trim().slice(0, 40);
      if (!name) return send(ws, { type: 'error', message: 'Имя обязательно' });

      // Дедупликация: если кто-то с таким именем уже сидит — выкинуть старые сокеты.
      const stale = dropClientsByName(name, ws);
      for (const w of stale) {
        try { send(w, { type: 'kicked', reason: 'Вы вошли заново под тем же именем' }); } catch {}
        try { w.close(1000, 'Replaced by rejoin'); } catch {}
      }

      const gid = gidFromName(name);
      const groups = getGroups(ydoc);
      if (!groups.has(gid)) {
        ydoc.transact(() => {
          const g = createGroupY(ydoc, gid, name, name);
          createPageY(ydoc, g, crypto.randomUUID(), '#ffffff');
        });
        scheduleSave();
      }

      const client = { name, groupId: gid, role: hostFlag ? 'host' : 'user' };
      state.clients.set(ws, client);

      if (hostFlag) {
        if (state.hostWs && state.hostWs !== ws) {
          try { state.hostWs.close(1000, 'Replaced by new host'); } catch {}
        }
        state.hostWs = ws;
      } else if (!state.hostWs) {
        client.role = 'host';
        state.hostWs = ws;
      }

      const myGroup = groupSnapshot(gid);
      send(ws, {
        type: 'joined',
        you: { name, groupId: gid, role: client.role },
        groups: groupList(),
        clients: clientList(),
        ownGroup: myGroup,
        currentPageId: myGroup ? myGroup.pageOrder[0] : null,
      });

      broadcast({ type: 'groups', groups: groupList() });
      broadcast({ type: 'clients', list: clientList() });

      ws.on('message', (raw2) => {
        let m; try { m = JSON.parse(raw2); } catch { return; }
        handle(ws, m);
      });

      ws.on('close', () => {
        const c = state.clients.get(ws);
        if (!c) return;
        state.clients.delete(ws);
        if (ws === state.hostWs) {
          state.hostWs = null;
          const first = state.clients.entries().next();
          if (!first.done) {
            const [w, info] = first.value;
            info.role = 'host';
            state.hostWs = w;
            send(w, { type: 'promoted' });
          }
        }
        broadcast({ type: 'clients', list: clientList() });
        broadcast({ type: 'groups', groups: groupList() });
      });
    });
  });

  function handle(ws, msg) {
    const client = state.clients.get(ws);
    if (!client) return;
    const host = isHost(ws);

    switch (msg.type) {
      case 'action': {
        const gid = host && msg.groupId ? msg.groupId : client.groupId;
        if (!canEdit(ws, gid)) return send(ws, { type: 'error', message: 'Нет прав' });
        const groups = getGroups(ydoc);
        const g = groups.get(gid);
        if (!g) return;
        let ok = false;
        ydoc.transact(() => {
          ok = applyAction(g, msg.action);
        }, 'remote');
        if (!ok) return;
        broadcast({ type: 'action', groupId: gid, action: msg.action, author: client.name },
          (w) => w !== ws && canSee(w, gid));
        broadcast({ type: 'groups', groups: groupList() });
        scheduleSave();
        break;
      }
      case 'host:switchGroup': {
        if (!host) return;
        const snap = groupSnapshot(msg.groupId);
        if (!snap) return send(ws, { type: 'error', message: 'Группа не найдена' });
        send(ws, { type: 'host:viewGroup', group: snap });
        break;
      }
      case 'host:clearGroup': {
        if (!host) return;
        const groups = getGroups(ydoc);
        const g = groups.get(msg.groupId);
        if (!g) return;
        ydoc.transact(() => {
          const pageOrder = g.get('pageOrder');
          const pages = g.get('pages');
          for (const pid of pageOrder.toArray()) {
            const p = pages.get(pid);
            const objs = p && p.get('objects');
            if (objs) objs.delete(0, objs.length);
          }
        }, 'remote');
        broadcast({ type: 'groupCleared', groupId: msg.groupId }, (w) => canSee(w, msg.groupId));
        broadcast({ type: 'groups', groups: groupList() });
        scheduleSave();
        break;
      }
      case 'host:transferHost': {
        if (!host) return;
        for (const [w, info] of state.clients) {
          if (info.name === msg.targetName && w !== ws) {
            info.role = 'host'; client.role = 'user';
            state.hostWs = w;
            send(w, { type: 'promoted' });
            send(ws, { type: 'demoted' });
            broadcast({ type: 'clients', list: clientList() });
            return;
          }
        }
        send(ws, { type: 'error', message: 'Пользователь не найден' });
        break;
      }
      case 'host:kick': {
        // Удаление игрока — только настоящий хост, нельзя кикнуть себя.
        if (!host) return send(ws, { type: 'error', message: 'Нет прав' });
        const target = (msg.targetName || '').trim();
        if (!target) return;
        if (target === client.name) return send(ws, { type: 'error', message: 'Нельзя удалить себя' });
        let kicked = false;
        for (const [w, info] of [...state.clients.entries()]) {
          if (info.name === target && w !== ws) {
            state.clients.delete(w);
            try { send(w, { type: 'kicked', reason: 'Вас удалил хост' }); } catch {}
            try { w.close(1008, 'Kicked by host'); } catch {}
            kicked = true;
          }
        }
        if (!kicked) return send(ws, { type: 'error', message: 'Пользователь не найден' });
        broadcast({ type: 'clients', list: clientList() });
        broadcast({ type: 'groups', groups: groupList() });
        break;
      }
case 'host:deleteGroup': {
        // Удаление группы — только настоящий хост.
        if (!host) return send(ws, { type: 'error', message: 'Нет прав' });
        const gid = msg.groupId;
        const groups = getGroups(ydoc);
        if (!groups.has(gid)) return send(ws, { type: 'error', message: 'Группа не найдена' });
        if (groups.size <= 1) return send(ws, { type: 'error', message: 'Нельзя удалить последнюю группу' });

        // Запомнить, кто сидел в удаляемой группе — их надо переключить.
        const affected = [];
        for (const [w, info] of state.clients) {
          if (info.groupId === gid) affected.push(w);
        }

        ydoc.transact(() => {
          groups.delete(gid);
        }, 'remote');

        // Переключить затронутых гостей на первую оставшуюся группу.
        const remaining = [...groups.keys()];
        const fallbackGid = remaining[0];
        for (const w of affected) {
          const info = state.clients.get(w);
          if (!info) continue;
          info.groupId = fallbackGid;
          const snap = groupSnapshot(fallbackGid);
          if (snap) send(w, { type: 'host:viewGroup', group: snap });
        }

        broadcast({ type: 'groupDeleted', groupId: gid });
        broadcast({ type: 'groups', groups: groupList() });
        broadcast({ type: 'clients', list: clientList() });
        scheduleSave();
        break;
      }
      case 'cursor': {
        const gid = host && msg.groupId ? msg.groupId : client.groupId;
        broadcast({ type: 'cursor', groupId: gid, name: client.name, x: msg.x, y: msg.y },
          (w) => w !== ws && canSee(w, gid));
        break;
      }
    }
  }

  /* ---------- applyAction поверх Y.Doc ---------- */
  function applyAction(g, a) {
    const pageOrder = g.get('pageOrder');
    const pages = g.get('pages');

    switch (a.op) {
      case 'addPage': {
        const p = new Y.Map();
        p.set('id', a.pageId);
        p.set('background', a.background || '#ffffff');
        p.set('objects', new Y.Array());
        pages.set(a.pageId, p);
        pageOrder.push([a.pageId]);
        return true;
      }
      case 'deletePage': {
        if (pageOrder.length <= 1) return false;
        const idx = pageOrder.toArray().indexOf(a.pageId);
        if (idx < 0) return false;
        pageOrder.delete(idx, 1);
        pages.delete(a.pageId);
        return true;
      }
      case 'reorderPage': {
        const arr = pageOrder.toArray();
        const i = arr.indexOf(a.pageId);
        if (i < 0) return false;
        pageOrder.delete(i, 1);
        const ni = Math.max(0, Math.min(pageOrder.length, a.newIndex));
        pageOrder.insert(ni, [a.pageId]);
        return true;
      }
      case 'addObject': {
        const p = pages.get(a.pageId);
        if (!p) return false;
        const objs = p.get('objects');
        objs.push([objectToYMap(a.object)]);
        return true;
      }
      case 'updateObject': {
        const p = pages.get(a.pageId);
        if (!p) return false;
        const objs = p.get('objects');
        const i = findObjectIndex(objs, a.object.id);
        if (i < 0) return false;
        const existing = objs.get(i);
        for (const [k, v] of Object.entries(a.object)) {
          if (k === 'cells' && Array.isArray(v)) {
            existing.set('cells', objectToYMap({ cells: v }).get('cells'));
          } else if (k === 'points' && Array.isArray(v)) {
            existing.set('points', v.map((pt) => pt.slice()));
          } else {
            existing.set(k, v);
          }
        }
        return true;
      }
      case 'deleteObject': {
        const p = pages.get(a.pageId);
        if (!p) return false;
        const objs = p.get('objects');
        const i = findObjectIndex(objs, a.objectId);
        if (i < 0) return false;
        objs.delete(i, 1);
        return true;
      }
      case 'reorderObject': {
        const p = pages.get(a.pageId);
        if (!p) return false;
        const objs = p.get('objects');
        const i = findObjectIndex(objs, a.objectId);
        if (i < 0) return false;
        const [obj] = objs.toArray().slice(i, i + 1);
        objs.delete(i, 1);
        const ni = Math.max(0, Math.min(objs.length, a.newIndex));
        objs.insert(ni, [obj]);
        return true;
      }
      case 'replacePage': {
        const p = pages.get(a.pageId);
        if (!p) return false;
        const objs = p.get('objects');
        objs.delete(0, objs.length);
        const list = (a.objects || []).map((o) => objectToYMap(o));
        if (list.length) objs.insert(0, list);
        if (a.background !== undefined) p.set('background', a.background);
        return true;
      }
      case 'setBackground': {
        const p = pages.get(a.pageId);
        if (!p) return false;
        p.set('background', a.background);
        return true;
      }
    }
    return false;
  }

  return { wss, state, ydoc };
}

module.exports = { createSessionServer };
