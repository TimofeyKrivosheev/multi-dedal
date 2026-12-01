/* ============================================================
   Multi-Dedal v3.1 — Sprint 5 (CRDT / Yjs)
   Собран из app1/app3/app4. Клиент шлёт action-сообщения;
   сервер применяет их через Y.Doc. Undo/Redo — локальный.
   ============================================================ */
(function () {
  'use strict';

  const noop = () => {};
  window.MultiDedal = {
    state: {}, connect: noop, resizeCanvas: noop, redraw: noop,
    refreshPages: noop, showInputModal: () => Promise.resolve(null),
    showSelectModal: () => Promise.resolve(null),
  };
  console.log('[MultiDedal] app.js loaded');

  const canvas = document.getElementById('canvas');
  if (!canvas) { console.error('[MultiDedal] canvas not found'); return; }
  const ctx = canvas.getContext('2d');

  const state = {
    ws: null, isHost: false, myName: null, myGroupId: null,
    currentGroupId: null, currentPageId: null,
    groups: [], clients: [], project: null,
    tool: 'brush', color: '#1a1a1a', width: 3, opacity: 1,
    dashed: false, filled: false, sketch: false,
    fontSize: 20, fontFamily: 'system-ui, sans-serif',
    bold: false, italic: false, underline: false,
    lineHead: 'none', lineTail: 'none',
    drawing: false, tempObject: null,
    drag: null, resize: null, selectedId: null,
    zoom: 1, panX: 0, panY: 0, panning: false, panStart: null,
    undoStack: [], redoStack: [],
    clipboard: null,
    _imgCache: new Map(),
  };

  const $ = (id) => document.getElementById(id);
  const uid = (p) => p + '-' + Math.random().toString(36).slice(2, 10);

  /* ---------- Modals ---------- */
  function showInputModal(title, defaultValue = '', placeholder = '') {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      const box = document.createElement('div');
      box.className = 'modal-content';
      const h = document.createElement('h3'); h.textContent = title;
      const input = document.createElement('input');
      input.type = 'text'; input.value = defaultValue; input.placeholder = placeholder;
      const actions = document.createElement('div'); actions.className = 'modal-actions';
      const ok = document.createElement('button'); ok.textContent = 'OK';
      const cancel = document.createElement('button'); cancel.className = 'secondary'; cancel.textContent = 'Отмена';
      actions.append(ok, cancel);
      box.append(h, input, actions);
      overlay.appendChild(box); document.body.appendChild(overlay);
      setTimeout(() => { input.focus(); input.select(); }, 30);
      const close = (v) => { overlay.remove(); resolve(v); };
      ok.onclick = () => close(input.value.trim() || null);
      cancel.onclick = () => close(null);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') close(input.value.trim() || null); if (e.key === 'Escape') close(null); });
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    });
  }

  function showTextareaModal(title, defaultValue = '') {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      const box = document.createElement('div'); box.className = 'modal-content';
      const h = document.createElement('h3'); h.textContent = title;
      const ta = document.createElement('textarea'); ta.value = defaultValue;
      const actions = document.createElement('div'); actions.className = 'modal-actions';
      const ok = document.createElement('button'); ok.textContent = 'OK';
      const cancel = document.createElement('button'); cancel.className = 'secondary'; cancel.textContent = 'Отмена';
      actions.append(ok, cancel); box.append(h, ta, actions);
      overlay.appendChild(box); document.body.appendChild(overlay);
      setTimeout(() => { ta.focus(); ta.select(); }, 30);
      const close = (v) => { overlay.remove(); resolve(v); };
      ok.onclick = () => close(ta.value);
      cancel.onclick = () => close(null);
      ta.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(null); });
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    });
  }

  function showSelectModal(title, options) {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      const box = document.createElement('div'); box.className = 'modal-content';
      const h = document.createElement('h3'); h.textContent = title;
      const sel = document.createElement('select');
      for (const o of options) { const opt = document.createElement('option'); opt.value = o; opt.textContent = o; sel.appendChild(opt); }
      const actions = document.createElement('div'); actions.className = 'modal-actions';
      const ok = document.createElement('button'); ok.textContent = 'OK';
      const cancel = document.createElement('button'); cancel.className = 'secondary'; cancel.textContent = 'Отмена';
      actions.append(ok, cancel); box.append(h, sel, actions);
      overlay.appendChild(box); document.body.appendChild(overlay);
      const close = (v) => { overlay.remove(); resolve(v); };
      ok.onclick = () => close(sel.value || null);
      cancel.onclick = () => close(null);
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    });
  }

  /* ---------- Canvas ---------- */
  function resizeCanvas() {
    const parent = canvas.parentElement;
    if (!parent) return;
    canvas.width = parent.clientWidth;
    canvas.height = parent.clientHeight;
    redraw();
  }

  function currentPage() {
    if (!state.project || !state.currentPageId) return null;
    return state.project.pages[state.currentPageId] || null;
  }

  function redraw() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#e5e7eb';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(state.zoom, 0, 0, state.zoom, state.panX, state.panY);
    const page = currentPage();
    if (page) {
      const bg = page.background || '#ffffff';
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      for (const obj of page.objects) drawObject(obj);
    }
    if (state.tempObject) drawObject(state.tempObject);
    if (state.selectedId && state.tool === 'select') drawHandles();
    updateZoomLabel();
  }

  function updateZoomLabel() {
    const el = $('zoomLevel');
    if (el) el.textContent = Math.round(state.zoom * 100) + '%';
  }

  function getImage(src) {
    if (state._imgCache.has(src)) return state._imgCache.get(src);
    const img = new Image();
    img.onload = () => redraw();
    img.src = src;
    state._imgCache.set(src, img);
    return img;
  }

  function applyStrokeStyle(obj) {
    ctx.strokeStyle = obj.color || '#1a1a1a';
    ctx.fillStyle = obj.color || '#1a1a1a';
    ctx.lineWidth = obj.width || 3;
    ctx.globalAlpha = obj.opacity ?? 1;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.setLineDash(obj.dashed ? [(obj.width || 3) * 2, (obj.width || 3) * 2] : []);
  }

  function drawLineEnd(x, y, fromX, fromY, style, color, width) {
    if (!style || style === 'none') return;
    const angle = Math.atan2(y - fromY, x - fromX);
    const size = Math.max((width || 3) * 3, 8);
    ctx.save();
    ctx.fillStyle = color || '#1a1a1a';
    ctx.strokeStyle = color || '#1a1a1a';
    ctx.lineWidth = width || 3;
    if (style === 'arrow') {
      const a1 = angle + Math.PI * 0.85, a2 = angle - Math.PI * 0.85;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + size * Math.cos(a1), y + size * Math.sin(a1));
      ctx.moveTo(x, y);
      ctx.lineTo(x + size * Math.cos(a2), y + size * Math.sin(a2));
      ctx.stroke();
    } else if (style === 'circle') {
      ctx.beginPath(); ctx.arc(x, y, size * 0.4, 0, Math.PI * 2); ctx.fill();
    } else if (style === 'square') {
      ctx.fillRect(x - size * 0.4, y - size * 0.4, size * 0.8, size * 0.8);
    }
    ctx.restore();
  }

  function drawObject(obj) {
    ctx.save();
    try {
      switch (obj.type) {
        case 'brush':
        case 'eraser': {
          applyStrokeStyle({ ...obj, color: obj.type === 'eraser' ? '#ffffff' : obj.color });
          const pts = obj.points || [];
          if (!pts.length) break;
          const drawPath = () => {
            if (pts.length === 1) {
              ctx.beginPath(); ctx.arc(pts[0][0], pts[0][1], ctx.lineWidth / 2, 0, Math.PI * 2); ctx.fill();
              return;
            }
            ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
            for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
            ctx.stroke();
          };
          if (obj.sketch) {
            ctx.globalAlpha *= 0.55;
            for (let k = 0; k < 3; k++) {
              const dx = (Math.random() - 0.5) * 3, dy = (Math.random() - 0.5) * 3;
              ctx.save(); ctx.translate(dx, dy); drawPath(); ctx.restore();
            }
          } else drawPath();
          break;
        }
        case 'line': {
          applyStrokeStyle(obj);
          ctx.beginPath(); ctx.moveTo(obj.x1, obj.y1); ctx.lineTo(obj.x2, obj.y2); ctx.stroke();
          ctx.setLineDash([]);
          drawLineEnd(obj.x2, obj.y2, obj.x1, obj.y1, obj.tail, obj.color, obj.width);
          drawLineEnd(obj.x1, obj.y1, obj.x2, obj.y2, obj.head, obj.color, obj.width);
          break;
        }
        case 'rect':
        case 'ellipse':
        case 'triangleIso':
        case 'triangleRight':
        case 'semicircle':
        case 'fill': {
          applyStrokeStyle(obj);
          const drawShape = () => {
            switch (obj.type) {
              case 'rect':
              case 'fill':
                ctx.rect(obj.x, obj.y, obj.w, obj.h); break;
              case 'ellipse':
                ctx.ellipse(obj.x + obj.w / 2, obj.y + obj.h / 2, Math.abs(obj.w / 2), Math.abs(obj.h / 2), 0, 0, Math.PI * 2);
                break;
              case 'triangleIso':
                ctx.moveTo(obj.x + obj.w / 2, obj.y);
                ctx.lineTo(obj.x + obj.w, obj.y + obj.h);
                ctx.lineTo(obj.x, obj.y + obj.h); ctx.closePath(); break;
              case 'triangleRight':
                ctx.moveTo(obj.x, obj.y);
                ctx.lineTo(obj.x, obj.y + obj.h);
                ctx.lineTo(obj.x + obj.w, obj.y + obj.h); ctx.closePath(); break;
              case 'semicircle':
                ctx.arc(obj.x + obj.w / 2, obj.y + obj.h, Math.abs(obj.w / 2), Math.PI, 0); ctx.closePath(); break;
            }
          };
          ctx.beginPath(); drawShape();
          if (obj.filled || obj.type === 'fill') {
            ctx.globalAlpha = obj.type === 'fill' ? (obj.opacity ?? 0.4) : (obj.opacity ?? 1);
            ctx.fill();
          } else ctx.stroke();
          break;
        }
        case 'text': {
          ctx.globalAlpha = obj.opacity ?? 1;
          ctx.fillStyle = obj.color || '#1a1a1a';
          const weight = obj.bold ? 'bold' : 'normal';
          const styl = obj.italic ? 'italic' : 'normal';
          ctx.font = `${styl} ${weight} ${obj.fontSize || 20}px ${obj.fontFamily || 'system-ui, sans-serif'}`;
          ctx.textBaseline = 'top'; ctx.textAlign = 'left';
          const lines = (obj.text || '').split('\n');
          const lineH = (obj.fontSize || 20) * 1.2;
          lines.forEach((line, i) => {
            ctx.fillText(line, obj.x, obj.y + i * lineH);
            if (obj.underline) {
              const m = ctx.measureText(line);
              ctx.beginPath();
              ctx.strokeStyle = obj.color || '#1a1a1a';
              ctx.lineWidth = 1;
              ctx.moveTo(obj.x, obj.y + i * lineH + (obj.fontSize || 20) - 2);
              ctx.lineTo(obj.x + m.width, obj.y + i * lineH + (obj.fontSize || 20) - 2);
              ctx.stroke();
            }
          });
          break;
        }
        case 'image': {
          const img = getImage(obj.src);
          if (img.complete && img.naturalWidth) ctx.drawImage(img, obj.x, obj.y, obj.w, obj.h);
          else { ctx.fillStyle = '#e5e7eb'; ctx.fillRect(obj.x, obj.y, obj.w, obj.h); }
          break;
        }
        case 'table': {
          const { x, y, w, h, rows, cols, cells } = obj;
          const cw = w / cols, ch = h / rows;
          ctx.strokeStyle = obj.color || '#1a1a1a';
          ctx.lineWidth = obj.width || 1;
          ctx.setLineDash([]);
          ctx.fillStyle = '#1a1a1a';
          ctx.font = '14px system-ui';
          ctx.textBaseline = 'top';
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
              ctx.strokeRect(x + c * cw, y + r * ch, cw, ch);
              const cell = (cells[r] && cells[r][c]) || '';
              if (cell) ctx.fillText(cell, x + c * cw + 4, y + r * ch + 4, cw - 8);
            }
          }
          break;
        }
      }
    } finally { ctx.restore(); }
  }

  /* ---------- Bounds / hit testing ---------- */
  function boundsOf(obj) {
    switch (obj.type) {
      case 'brush': case 'eraser': {
        const pts = obj.points || [];
        if (!pts.length) return { x: 0, y: 0, w: 0, h: 0 };
        let mnX = pts[0][0], mnY = pts[0][1], mxX = mnX, mxY = mnY;
        for (const [x, y] of pts) { mnX = Math.min(mnX, x); mnY = Math.min(mnY, y); mxX = Math.max(mxX, x); mxY = Math.max(mxY, y); }
        const p = (obj.width || 3) / 2;
        return { x: mnX - p, y: mnY - p, w: mxX - mnX + p * 2, h: mxY - mnY + p * 2 };
      }
      case 'line': return { x: Math.min(obj.x1, obj.x2), y: Math.min(obj.y1, obj.y2), w: Math.abs(obj.x2 - obj.x1), h: Math.abs(obj.y2 - obj.y1) };
      case 'text': {
        const lines = (obj.text || '').split('\n');
        const fs = obj.fontSize || 20;
        const w = Math.max(...lines.map((l) => l.length * fs * 0.55), 40);
        return { x: obj.x, y: obj.y, w, h: lines.length * fs * 1.2 };
      }
      default: return { x: obj.x, y: obj.y, w: obj.w, h: obj.h };
    }
  }

  function hitTest(obj, x, y) {
    const b = boundsOf(obj);
    const pad = 6;
    return x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad;
  }

  function findObjectAt(x, y) {
    const p = currentPage(); if (!p) return null;
    for (let i = p.objects.length - 1; i >= 0; i--) if (hitTest(p.objects[i], x, y)) return p.objects[i];
    return null;
  }

  /* ---------- History (локальный Undo/Redo) ---------- */
  function pushHistory() {
    if (!state.project) return;
    state.undoStack.push(JSON.stringify(state.project));
    if (state.undoStack.length > 50) state.undoStack.shift();
    state.redoStack = [];
  }
  function undo() {
    if (!state.undoStack.length) return;
    state.redoStack.push(JSON.stringify(state.project));
    state.project = JSON.parse(state.undoStack.pop());
    if (!state.project.pages[state.currentPageId]) state.currentPageId = state.project.pageOrder[0];
    const p = currentPage();
    if (p) sendAction({ op: 'replacePage', pageId: p.id, objects: p.objects, background: p.background });
    redraw(); refreshPages();
  }
  function redo() {
    if (!state.redoStack.length) return;
    state.undoStack.push(JSON.stringify(state.project));
    state.project = JSON.parse(state.redoStack.pop());
    if (!state.project.pages[state.currentPageId]) state.currentPageId = state.project.pageOrder[0];
    const p = currentPage();
    if (p) sendAction({ op: 'replacePage', pageId: p.id, objects: p.objects, background: p.background });
    redraw(); refreshPages();
  }

  /* ---------- localApply / sendAction ---------- */
  function localApply(action) {
    const g = state.project; if (!g) return;
    switch (action.op) {
      case 'addPage': g.pages[action.pageId] = { id: action.pageId, objects: [], background: action.background || '#ffffff' }; g.pageOrder.push(action.pageId); break;
      case 'deletePage': { const i = g.pageOrder.indexOf(action.pageId); if (i >= 0) { g.pageOrder.splice(i, 1); delete g.pages[action.pageId]; } break; }
      case 'reorderPage': { const i = g.pageOrder.indexOf(action.pageId); if (i >= 0) { const [pid] = g.pageOrder.splice(i, 1); g.pageOrder.splice(Math.max(0, Math.min(g.pageOrder.length, action.newIndex)), 0, pid); } break; }
      case 'addObject': { const p = g.pages[action.pageId]; if (p) p.objects.push(action.object); break; }
      case 'updateObject': { const p = g.pages[action.pageId]; if (!p) break; const i = p.objects.findIndex((o) => o.id === action.object.id); if (i >= 0) p.objects[i] = action.object; break; }
      case 'deleteObject': { const p = g.pages[action.pageId]; if (p) p.objects = p.objects.filter((o) => o.id !== action.objectId); break; }
      case 'reorderObject': { const p = g.pages[action.pageId]; if (!p) break; const i = p.objects.findIndex((o) => o.id === action.objectId); if (i < 0) break; const [obj] = p.objects.splice(i, 1); p.objects.splice(Math.max(0, Math.min(p.objects.length, action.newIndex)), 0, obj); break; }
      case 'replacePage': { const p = g.pages[action.pageId]; if (p) { p.objects = JSON.parse(JSON.stringify(action.objects || [])); if (action.background !== undefined) p.background = action.background; } break; }
      case 'setBackground': { const p = g.pages[action.pageId]; if (p) p.background = action.background; break; }
    }
  }

  function sendAction(action) {
    if (!state.ws || state.ws.readyState !== 1) return;
    const msg = { type: 'action', action };
    if (state.isHost && state.currentGroupId) msg.groupId = state.currentGroupId;
    state.ws.send(JSON.stringify(msg));
  }

  /* ---------- Pointer ---------- */
  function pointerPos(e) {
    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    return { x: (sx - state.panX) / state.zoom, y: (sy - state.panY) / state.zoom };
  }

  function getHandleAt(x, y) {
    if (!state.selectedId) return null;
    const p = currentPage(); if (!p) return null;
    const obj = p.objects.find((o) => o.id === state.selectedId);
    if (!obj) return null;
    const b = boundsOf(obj);
    const size = 8 / state.zoom;
    const handles = [
      { name: 'nw', x: b.x, y: b.y },
      { name: 'ne', x: b.x + b.w, y: b.y },
      { name: 'sw', x: b.x, y: b.y + b.h },
      { name: 'se', x: b.x + b.w, y: b.y + b.h },
    ];
    for (const h of handles) {
      if (Math.abs(x - h.x) <= size && Math.abs(y - h.y) <= size) return h.name;
    }
    return null;
  }

  function drawHandles() {
    const p = currentPage(); if (!p) return;
    const obj = p.objects.find((o) => o.id === state.selectedId);
    if (!obj) return;
    const b = boundsOf(obj);
    ctx.save();
    ctx.setTransform(state.zoom, 0, 0, state.zoom, state.panX, state.panY);
    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = 1 / state.zoom;
    ctx.setLineDash([5 / state.zoom, 3 / state.zoom]);
    ctx.strokeRect(b.x - 2, b.y - 2, b.w + 4, b.h + 4);
    ctx.setLineDash([]);
    const s = 8 / state.zoom;
    const handles = [
      [b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h],
    ];
    ctx.fillStyle = '#ffffff';
    for (const [hx, hy] of handles) {
      ctx.beginPath();
      ctx.rect(hx - s / 2, hy - s / 2, s, s);
      ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  }

  canvas.addEventListener('pointerdown', async (e) => {
    if (!state.ws || !state.project) return;
    if (state.panning) return;
    const { x, y } = pointerPos(e);

    if (state.tool === 'select') {
      const h = getHandleAt(x, y);
      if (h) {
        const p = currentPage();
        const obj = p.objects.find((o) => o.id === state.selectedId);
        if (obj) {
          state.resize = { handle: h, startX: x, startY: y, orig: JSON.parse(JSON.stringify(obj)) };
          return;
        }
      }
      const obj = findObjectAt(x, y);
      if (obj) {
        state.selectedId = obj.id;
        state.drag = { objectId: obj.id, startX: x, startY: y, orig: JSON.parse(JSON.stringify(obj)) };
        pushHistory();
        redraw();
        return;
      } else {
        state.selectedId = null;
        redraw();
        return;
      }
    }

    if (state.tool === 'text') {
      const text = await showInputModal('Введите текст:', '', 'Текст');
      if (!text) return;
      const obj = {
        id: uid('o'), type: 'text', x, y, text,
        color: state.color, fontSize: state.fontSize, fontFamily: state.fontFamily,
        bold: state.bold, italic: state.italic, underline: state.underline,
        opacity: state.opacity,
      };
      pushHistory();
      const action = { op: 'addObject', pageId: state.currentPageId, object: obj };
      localApply(action); sendAction(action); redraw();
      return;
    }

    state.drawing = true;
    const id = uid('o');
    const common = { id, color: state.color, width: state.width, opacity: state.opacity, dashed: state.dashed };
    const shift = e.shiftKey;

    switch (state.tool) {
      case 'brush':
      case 'eraser':
        state.tempObject = { ...common, type: state.tool, points: [[x, y]], sketch: state.sketch };
        break;
      case 'line':
        state.tempObject = { ...common, type: 'line', x1: x, y1: y, x2: x, y2: y, head: state.lineHead, tail: state.lineTail };
        break;
      case 'rect':
      case 'ellipse':
        state.tempObject = { ...common, type: state.tool, x, y, w: 0, h: 0, filled: state.filled, _shift: shift };
        break;
      case 'triangleIso':
      case 'triangleRight':
      case 'semicircle':
        state.tempObject = { ...common, type: state.tool, x, y, w: 0, h: 0, filled: state.filled, _shift: shift };
        break;
      case 'fill':
        state.tempObject = { ...common, type: 'fill', x, y, w: 0, h: 0, filled: true };
        break;
    }
    redraw();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (state.panning && state.panStart) {
      state.panX = state.panStart.panX + (e.clientX - state.panStart.x);
      state.panY = state.panStart.panY + (e.clientY - state.panStart.y);
      redraw();
      return;
    }
    const { x, y } = pointerPos(e);

    if (state.ws && state.ws.readyState === 1 && state.currentGroupId) {
      state.ws.send(JSON.stringify({ type: 'cursor', groupId: state.currentGroupId, x, y }));
    }

    if (state.resize) {
      const r = state.resize;
      const dx = x - r.startX, dy = y - r.startY;
      const obj = JSON.parse(JSON.stringify(r.orig));
      if (obj.type === 'brush' || obj.type === 'eraser') {
        const origB = boundsOf(r.orig);
        const sx = origB.w > 0 ? (origB.w + dx) / origB.w : 1;
        const sy = origB.h > 0 ? (origB.h + dy) / origB.h : 1;
        obj.points = r.orig.points.map(([px, py]) => [
          origB.x + (px - origB.x) * sx,
          origB.y + (py - origB.y) * sy,
        ]);
      } else if (obj.type === 'line') {
        if (r.handle === 'se' || r.handle === 'sw') { obj.x2 += dx; obj.y2 += dy; }
        else { obj.x1 += dx; obj.y1 += dy; }
      } else if (obj.type === 'text') {
        obj.fontSize = Math.max(8, (r.orig.fontSize || 20) + dy * 0.3);
      } else if (obj.x !== undefined) {
        if (r.handle === 'se') { obj.w = Math.max(5, r.orig.w + dx); obj.h = Math.max(5, r.orig.h + dy); }
        if (r.handle === 'nw') { obj.x = r.orig.x + dx; obj.y = r.orig.y + dy; obj.w = Math.max(5, r.orig.w - dx); obj.h = Math.max(5, r.orig.h - dy); }
        if (r.handle === 'ne') { obj.w = Math.max(5, r.orig.w + dx); obj.y = r.orig.y + dy; obj.h = Math.max(5, r.orig.h - dy); }
        if (r.handle === 'sw') { obj.x = r.orig.x + dx; obj.w = Math.max(5, r.orig.w - dx); obj.h = Math.max(5, r.orig.h + dy); }
        if (e.shiftKey && (obj.type === 'rect' || obj.type === 'ellipse')) {
          const s = Math.max(obj.w, obj.h); obj.w = s; obj.h = s;
        }
      }
      const p = currentPage();
      const idx = p.objects.findIndex((o) => o.id === obj.id);
      if (idx >= 0) p.objects[idx] = obj;
      redraw();
      return;
    }

    if (state.drag) {
      const dx = x - state.drag.startX, dy = y - state.drag.startY;
      const o = state.drag.orig;
      const obj = JSON.parse(JSON.stringify(o));
      if (o.type === 'brush' || o.type === 'eraser') obj.points = o.points.map(([px, py]) => [px + dx, py + dy]);
      else if (o.type === 'line') { obj.x1 += dx; obj.y1 += dy; obj.x2 += dx; obj.y2 += dy; }
      else { obj.x += dx; obj.y += dy; }
      const p = currentPage();
      const idx = p.objects.findIndex((oo) => oo.id === obj.id);
      if (idx >= 0) p.objects[idx] = obj;
      redraw(); return;
    }

    if (!state.drawing || !state.tempObject) return;
    const t = state.tempObject;
    switch (t.type) {
      case 'brush': case 'eraser': t.points.push([x, y]); break;
      case 'line': t.x2 = x; t.y2 = y; break;
      default: {
        let w = x - t.x, h = y - t.y;
        if (t._shift && (t.type === 'rect' || t.type === 'ellipse')) {
          const s = Math.max(Math.abs(w), Math.abs(h));
          w = Math.sign(w || 1) * s; h = Math.sign(h || 1) * s;
        }
        t.w = w; t.h = h;
      }
    }
    redraw();
  });

  canvas.addEventListener('pointerup', () => {
    if (state.panning) { state.panning = false; state.panStart = null; return; }
    if (state.resize) {
      const p = currentPage();
      const realObj = p.objects.find((o) => o.id === state.selectedId);
      if (realObj) sendAction({ op: 'updateObject', pageId: state.currentPageId, object: realObj });
      state.resize = null;
      return;
    }
    if (state.drag) {
      const p = currentPage();
      const obj = p.objects.find((o) => o.id === state.selectedId);
      if (obj) sendAction({ op: 'updateObject', pageId: state.currentPageId, object: obj });
      state.drag = null;
      return;
    }
    if (!state.drawing || !state.tempObject) return;
    state.drawing = false;
    const obj = state.tempObject;
    state.tempObject = null;
    if (obj._shift) delete obj._shift;

    if (['rect', 'ellipse', 'triangleIso', 'triangleRight', 'semicircle', 'fill'].includes(obj.type) &&
        Math.abs(obj.w) < 2 && Math.abs(obj.h) < 2) { redraw(); return; }
    if (obj.type === 'line' && Math.abs(obj.x2 - obj.x1) < 2 && Math.abs(obj.y2 - obj.y1) < 2) { redraw(); return; }

    pushHistory();
    const action = { op: 'addObject', pageId: state.currentPageId, object: obj };
    localApply(action); sendAction(action); redraw();
  });

  canvas.addEventListener('dblclick', async (e) => {
    const { x, y } = pointerPos(e);
    const obj = findObjectAt(x, y);
    if (!obj) return;
    if (obj.type === 'text') {
      const newText = await showTextareaModal('Редактировать текст', obj.text || '');
      if (newText === null) return;
      obj.text = newText;
      sendAction({ op: 'updateObject', pageId: state.currentPageId, object: obj });
      redraw();
    } else if (obj.type === 'table') {
      const cw = obj.w / obj.cols, ch = obj.h / obj.rows;
      const c = Math.floor((x - obj.x) / cw);
      const r = Math.floor((y - obj.y) / ch);
      if (r < 0 || r >= obj.rows || c < 0 || c >= obj.cols) return;
      const cur = (obj.cells[r] && obj.cells[r][c]) || '';
      const v = await showInputModal(`Ячейка [${r+1},${c+1}]`, cur, 'Значение');
      if (v === null) return;
      if (!obj.cells[r]) obj.cells[r] = [];
      obj.cells[r][c] = v;
      sendAction({ op: 'updateObject', pageId: state.currentPageId, object: obj });
      redraw();
    }
  });

  /* ---------- Wheel zoom / scroll ---------- */
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    if (e.ctrlKey) {
      const wx = (sx - state.panX) / state.zoom;
      const wy = (sy - state.panY) / state.zoom;
      const factor = e.deltaY > 0 ? 0.9 : 1.1;
      state.zoom = Math.max(0.2, Math.min(8, state.zoom * factor));
      state.panX = sx - wx * state.zoom;
      state.panY = sy - wy * state.zoom;
    } else {
      state.panX -= e.deltaX;
      state.panY -= e.deltaY;
    }
    redraw();
  }, { passive: false });

  /* ---------- Pages ---------- */
  function addPage() {
    const id = uid('p');
    pushHistory();
    const action = { op: 'addPage', pageId: id };
    localApply(action); sendAction(action);
    state.currentPageId = id;
    redraw(); refreshPages();
  }

  function deletePage(id) {
    if (!state.project || state.project.pageOrder.length <= 1) return;
    pushHistory();
    const action = { op: 'deletePage', pageId: id };
    localApply(action); sendAction(action);
    if (state.currentPageId === id) state.currentPageId = state.project.pageOrder[0];
    redraw(); refreshPages();
  }

  function movePage(id, dir) {
    const idx = state.project.pageOrder.indexOf(id);
    if (idx < 0) return;
    const ni = idx + dir;
    if (ni < 0 || ni >= state.project.pageOrder.length) return;
    pushHistory();
    const action = { op: 'reorderPage', pageId: id, newIndex: ni };
    localApply(action); sendAction(action);
    redraw(); refreshPages();
  }

  function switchPage(id) {
    state.currentPageId = id;
    state.selectedId = null;
    redraw(); refreshPages();
    const p = currentPage();
    if (p) { const bg = $('bgPicker'); if (bg) bg.value = p.background || '#ffffff'; }
  }

  function refreshPages() {
    const bar = $('pagesBar'); if (!bar) return;
    bar.innerHTML = ''; if (!state.project) return;
    state.project.pageOrder.forEach((pid, idx) => {
      const btn = document.createElement('div');
      btn.className = 'page-thumb' + (pid === state.currentPageId ? ' active' : '');
      const span = document.createElement('span'); span.textContent = String(idx + 1);
      btn.appendChild(span);
      btn.onclick = () => switchPage(pid);
      if (state.project.pageOrder.length > 1) {
        const del = document.createElement('button');
        del.className = 'page-del'; del.textContent = '×';
        del.onclick = (ev) => { ev.stopPropagation(); deletePage(pid); };
        btn.appendChild(del);
        if (idx > 0) {
          const up = document.createElement('button');
          up.className = 'page-move up'; up.textContent = '↑';
          up.onclick = (ev) => { ev.stopPropagation(); movePage(pid, -1); };
          btn.appendChild(up);
        }
        if (idx < state.project.pageOrder.length - 1) {
          const dn = document.createElement('button');
          dn.className = 'page-move down'; dn.textContent = '↓';
          dn.onclick = (ev) => { ev.stopPropagation(); movePage(pid, 1); };
          btn.appendChild(dn);
        }
      }
      bar.appendChild(btn);
    });
    const addBtn = document.createElement('button');
    addBtn.className = 'page-add'; addBtn.textContent = '+'; addBtn.title = 'Добавить страницу';
    addBtn.onclick = addPage;
    bar.appendChild(addBtn);
  }

  /* ---------- Object-level actions ---------- */
  function duplicateSelected() {
    const p = currentPage(); if (!p || !state.selectedId) return;
    const obj = p.objects.find((o) => o.id === state.selectedId);
    if (!obj) return;
    const copy = JSON.parse(JSON.stringify(obj));
    copy.id = uid('o');
    if (copy.type === 'brush' || copy.type === 'eraser') {
      copy.points = copy.points.map(([x, y]) => [x + 20, y + 20]);
    } else if (copy.type === 'line') {
      copy.x1 += 20; copy.y1 += 20; copy.x2 += 20; copy.y2 += 20;
    } else { copy.x += 20; copy.y += 20; }
    pushHistory();
    const action = { op: 'addObject', pageId: state.currentPageId, object: copy };
    localApply(action); sendAction(action);
    state.selectedId = copy.id;
    redraw();
  }

  function deleteSelected() {
    if (!state.selectedId) return;
    pushHistory();
    const action = { op: 'deleteObject', pageId: state.currentPageId, objectId: state.selectedId };
    localApply(action); sendAction(action);
    state.selectedId = null;
    redraw();
  }

  function reorderSelected(direction) {
    const p = currentPage(); if (!p || !state.selectedId) return;
    const idx = p.objects.findIndex((o) => o.id === state.selectedId);
    if (idx < 0) return;
    const newIdx = direction === 'front' ? p.objects.length - 1 : 0;
    if (newIdx === idx) return;
    pushHistory();
    const action = { op: 'reorderObject', pageId: state.currentPageId, objectId: state.selectedId, newIndex: newIdx };
    localApply(action); sendAction(action);
    redraw();
  }

  function copySelected() {
    const p = currentPage(); if (!p || !state.selectedId) return;
    const obj = p.objects.find((o) => o.id === state.selectedId);
    if (obj) state.clipboard = JSON.parse(JSON.stringify(obj));
  }

  function pasteClipboard() {
    if (!state.clipboard) return;
    const copy = JSON.parse(JSON.stringify(state.clipboard));
    copy.id = uid('o');
    if (copy.type === 'brush' || copy.type === 'eraser') copy.points = copy.points.map(([x, y]) => [x + 20, y + 20]);
    else if (copy.type === 'line') { copy.x1 += 20; copy.y1 += 20; copy.x2 += 20; copy.y2 += 20; }
    else { copy.x = (copy.x || 0) + 20; copy.y = (copy.y || 0) + 20; }
    pushHistory();
    const action = { op: 'addObject', pageId: state.currentPageId, object: copy };
    localApply(action); sendAction(action);
    state.selectedId = copy.id;
    redraw();
  }

  /* ---------- Insert image / table ---------- */
  function bindInsertButtons() {
    const imgBtn = $('insertImageBtn');
    const imgInput = $('imageInput');
    if (imgBtn && imgInput) {
      imgBtn.addEventListener('click', () => imgInput.click());
      imgInput.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        if (file.size > 1024 * 1024) { alert('Изображение больше 1 МБ — синхронизация может встать.'); }
        const reader = new FileReader();
        reader.onload = () => {
          const src = reader.result;
          const img = new Image();
          img.onload = () => {
            const maxW = 400;
            const scale = Math.min(1, maxW / img.width);
            const w = img.width * scale, h = img.height * scale;
            const obj = { id: uid('o'), type: 'image', x: 60, y: 60, w, h, src };
            pushHistory();
            const action = { op: 'addObject', pageId: state.currentPageId, object: obj };
            localApply(action); sendAction(action); redraw();
          };
          img.src = src;
        };
        reader.readAsDataURL(file);
        imgInput.value = '';
      });
    }

    const tableBtn = $('insertTableBtn');
    if (tableBtn) {
      tableBtn.addEventListener('click', async () => {
        const dims = await showInputModal('Размер таблицы (строки×столбцы):', '3x3', '3x3');
        if (!dims) return;
        const m = dims.match(/(\d+)\s*[x×*]\s*(\d+)/i);
        const rows = m ? Math.max(1, Math.min(20, +m[1])) : 3;
        const cols = m ? Math.max(1, Math.min(20, +m[2])) : 3;
        const cells = [];
        for (let r = 0; r < rows; r++) { cells.push(new Array(cols).fill('')); }
        const obj = { id: uid('o'), type: 'table', x: 60, y: 60, w: cols * 100, h: rows * 32, rows, cols, cells, color: state.color, width: 1 };
        pushHistory();
        const action = { op: 'addObject', pageId: state.currentPageId, object: obj };
        localApply(action); sendAction(action); redraw();
      });
    }
  }

  /* ---------- Toolbar ---------- */
  function bindToolbar() {
    document.querySelectorAll('.tool-btn[data-tool]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('.tool-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        state.tool = b.dataset.tool;
        state.selectedId = null;
        canvas.style.cursor = state.tool === 'select' ? 'default' : 'crosshair';
        redraw();
      });
    });

    const bindRange = (id, key, label, suffix = '') => {
      const el = $(id); if (!el) return;
      el.addEventListener('input', (e) => {
        state[key] = +e.target.value;
        const lbl = $(label); if (lbl) lbl.textContent = state[key] + suffix;
      });
    };
    $('colorPicker')?.addEventListener('input', (e) => { state.color = e.target.value; });
    $('bgPicker')?.addEventListener('input', (e) => {
      const p = currentPage(); if (!p) return;
      const action = { op: 'setBackground', pageId: state.currentPageId, background: e.target.value };
      localApply(action); sendAction(action); redraw();
    });
    bindRange('widthSlider', 'width', 'widthLabel', 'px');
    const op = $('opacitySlider');
    if (op) op.addEventListener('input', (e) => {
      state.opacity = +e.target.value / 100;
      const lbl = $('opacityLabel'); if (lbl) lbl.textContent = e.target.value + '%';
    });
    $('dashCheck')?.addEventListener('change', (e) => { state.dashed = e.target.checked; });
    $('fillCheck')?.addEventListener('change', (e) => { state.filled = e.target.checked; });
    $('sketchCheck')?.addEventListener('change', (e) => { state.sketch = e.target.checked; });
    $('fontFamily')?.addEventListener('change', (e) => { state.fontFamily = e.target.value; });
    $('fontSize')?.addEventListener('input', (e) => { state.fontSize = +e.target.value; });
    $('boldCheck')?.addEventListener('change', (e) => { state.bold = e.target.checked; });
    $('italicCheck')?.addEventListener('change', (e) => { state.italic = e.target.checked; });
    $('underlineCheck')?.addEventListener('change', (e) => { state.underline = e.target.checked; });
    $('lineHead')?.addEventListener('change', (e) => { state.lineHead = e.target.value; });
    $('lineTail')?.addEventListener('change', (e) => { state.lineTail = e.target.value; });

    $('undoBtn')?.addEventListener('click', undo);
    $('redoBtn')?.addEventListener('click', redo);
    $('dupBtn')?.addEventListener('click', duplicateSelected);
    $('delBtn')?.addEventListener('click', deleteSelected);
    $('frontBtn')?.addEventListener('click', () => reorderSelected('front'));
    $('backBtn')?.addEventListener('click', () => reorderSelected('back'));

    $('zoomIn')?.addEventListener('click', () => { state.zoom = Math.min(8, state.zoom * 1.2); redraw(); });
    $('zoomOut')?.addEventListener('click', () => { state.zoom = Math.max(0.2, state.zoom / 1.2); redraw(); });
    $('zoomReset')?.addEventListener('click', () => { state.zoom = 1; state.panX = 0; state.panY = 0; redraw(); });

    if (window.api) {
      $('saveBtn')?.addEventListener('click', async () => {
        if (!state.project) return;
        const r = await window.api.saveProject(state.project);
        if (r?.ok) alert('Сохранено: ' + r.path);
      });
      $('loadBtn')?.addEventListener('click', async () => {
        const r = await window.api.loadProject();
        if (!r?.ok) return;
        if (!confirm('Загрузить проект? Содержимое текущей страницы будет заменено.')) return;
        const p = currentPage();
        if (!p) return;
        pushHistory();
        const firstPid = r.data.pageOrder && r.data.pageOrder[0];
        const firstPage = firstPid && r.data.pages[firstPid];
        if (firstPage) {
          const newAction = { op: 'replacePage', pageId: p.id, objects: firstPage.objects, background: firstPage.background || '#ffffff' };
          localApply(newAction); sendAction(newAction);
        }
        redraw(); refreshPages();
      });
      $('exportBtn')?.addEventListener('click', async () => {
        const dataUrl = canvas.toDataURL('image/png');
        const r = await window.api.exportPng(dataUrl, 'page.png');
        if (r?.ok) alert('Экспортировано: ' + r.path);
      });
    } else {
      $('exportBtn')?.addEventListener('click', () => {
        const a = document.createElement('a');
        a.href = canvas.toDataURL('image/png');
        a.download = 'page.png';
        a.click();
      });
    }

    bindInsertButtons();
  }

  /* ---------- Hotkeys ---------- */
  function bindHotkeys() {
    document.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.ctrlKey || e.metaKey) {
        if (e.key === 'z' || e.key === 'Z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
        if (e.key === 'y' || e.key === 'Y') { e.preventDefault(); redo(); return; }
        if (e.key === 'd' || e.key === 'D') { e.preventDefault(); duplicateSelected(); return; }
        if (e.key === 'c' || e.key === 'C') { e.preventDefault(); copySelected(); return; }
        if (e.key === 'v' || e.key === 'V') { e.preventDefault(); pasteClipboard(); return; }
        if (e.key === '=' || e.key === '+') { e.preventDefault(); state.zoom = Math.min(8, state.zoom * 1.2); redraw(); return; }
        if (e.key === '-') { e.preventDefault(); state.zoom = Math.max(0.2, state.zoom / 1.2); redraw(); return; }
        if (e.key === '0') { e.preventDefault(); state.zoom = 1; state.panX = 0; state.panY = 0; redraw(); return; }
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (state.selectedId) { e.preventDefault(); deleteSelected(); return; }
      }

      const map = {
        b: 'brush', e: 'eraser', l: 'line', r: 'rect', o: 'ellipse',
        t: 'text', v: 'select', f: 'fill',
      };
      const tool = map[e.key.toLowerCase()];
      if (tool) {
        state.tool = tool;
        state.selectedId = null;
        document.querySelectorAll('.tool-btn').forEach((x) => x.classList.toggle('active', x.dataset.tool === tool));
        canvas.style.cursor = tool === 'select' ? 'default' : 'crosshair';
        redraw();
      }
    });

    let spaceDown = false;
    document.addEventListener('keydown', (e) => {
      if (e.code === 'Space') {
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (!spaceDown) { spaceDown = true; canvas.style.cursor = 'grab'; }
        e.preventDefault();
      }
    });
    document.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        spaceDown = false;
        canvas.style.cursor = state.tool === 'select' ? 'default' : 'crosshair';
      }
    });
    canvas.addEventListener('pointerdown', (e) => {
      if (spaceDown) {
        state.panning = true;
        state.panStart = { x: e.clientX, y: e.clientY, panX: state.panX, panY: state.panY };
        e.stopPropagation();
      }
    }, true);
  }

  /* ---------- Host panel ---------- */
  function updateHostUI() {
    const panel = $('hostPanel');
    if (panel) panel.style.display = state.isHost ? 'flex' : 'none';
    refreshGroupSelect();
  }
  function refreshGroupSelect() {
    const sel = $('groupSelect'); if (!sel) return;
    sel.innerHTML = '';
    for (const g of state.groups) {
      const o = document.createElement('option');
      o.value = g.id; o.textContent = `${g.name} (${g.objectCount})`;
      if (g.id === state.currentGroupId) o.selected = true;
      sel.appendChild(o);
    }
  }
  function refreshClients() {
    const list = $('clientsList'); if (!list) return;
    list.innerHTML = '';
    for (const c of state.clients) {
      const li = document.createElement('li');
      li.textContent = `${c.name}${c.role === 'host' ? ' 👑' : ''}`;
      // Кнопка кика — только настоящий хост и только для других участников
      if (state.isHost && c.name !== state.myName) {
        const kickBtn = document.createElement('button');
        kickBtn.textContent = '✕';
        kickBtn.title = 'Удалить участника';
        kickBtn.style.cssText = 'margin-left:8px;padding:0 6px;cursor:pointer;color:#b91c1c;background:transparent;border:1px solid #b91c1c;border-radius:4px;';
        kickBtn.onclick = () => {
          if (!confirm(`Удалить участника «${c.name}»?`)) return;
          if (state.ws && state.ws.readyState === 1) {
            state.ws.send(JSON.stringify({ type: 'host:kick', targetName: c.name }));
          }
        };
        li.appendChild(kickBtn);
      }
      list.appendChild(li);
    }
  }
  function refreshGroupsList() {
    const list = $('groupsList'); if (!list) return;
    list.innerHTML = '';
    for (const g of state.groups) {
      const li = document.createElement('li');
      li.textContent = `${g.name} — ${g.pageCount} стр. / ${g.objectCount} об.`;
      // Кнопка удаления группы — только настоящий хост
      if (state.isHost) {
        const delBtn = document.createElement('button');
        delBtn.textContent = '✕';
        delBtn.title = 'Удалить группу';
        delBtn.style.cssText = 'margin-left:8px;padding:0 6px;cursor:pointer;color:#b91c1c;background:transparent;border:1px solid #b91c1c;border-radius:4px;';
        delBtn.onclick = () => {
          if (!confirm(`Удалить группу «${g.name}» со всеми страницами?`)) return;
          if (state.ws && state.ws.readyState === 1) {
            state.ws.send(JSON.stringify({ type: 'host:deleteGroup', groupId: g.id }));
          }
        };
        li.appendChild(delBtn);
      }
      list.appendChild(li);
    }
  }
  function bindHostControls() {
    $('groupSelect')?.addEventListener('change', (e) => {
      if (!state.isHost || !state.ws) return;
      state.ws.send(JSON.stringify({ type: 'host:switchGroup', groupId: e.target.value }));
    });
    $('clearBtn')?.addEventListener('click', () => {
      if (!state.isHost || !state.ws) return;
      if (!confirm('Очистить все страницы этой группы?')) return;
      state.ws.send(JSON.stringify({ type: 'host:clearGroup', groupId: state.currentGroupId }));
    });
    $('transferBtn')?.addEventListener('click', async () => {
      if (!state.isHost || !state.ws) return;
      const others = state.clients.filter((c) => c.name !== state.myName);
      if (!others.length) return alert('Нет других участников');
      const name = await showSelectModal('Кому передать статус хоста?', others.map((c) => c.name));
      if (!name) return;
      state.ws.send(JSON.stringify({ type: 'host:transferHost', targetName: name }));
    });
  }

  /* ---------- Connection ---------- */
  function connect(url, name) {
    state.myName = name;
    state.ws = new WebSocket(url);
    state.ws.onopen = () => state.ws.send(JSON.stringify({ type: 'join', name }));
    state.ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } handle(m); };
    state.ws.onclose = () => { const s = $('sessionStatus'); if (s) s.textContent = 'Соединение закрыто'; };
    state.ws.onerror = () => { const s = $('sessionStatus'); if (s) s.textContent = 'Ошибка соединения'; };
  }

  function handle(m) {
    switch (m.type) {
      case 'joined': {
        state.isHost = m.you.role === 'host';
        state.myGroupId = m.you.groupId;
        state.currentGroupId = m.you.groupId;
        state.project = m.ownGroup;
        state.currentPageId = m.currentPageId;
        state.groups = m.groups;
        state.clients = m.clients;
        const overlay = $('joinOverlay'); if (overlay) overlay.style.display = 'none';
        const appEl = $('app'); if (appEl) appEl.style.display = 'grid';
        const who = $('whoAmI'); if (who) who.textContent = `${state.myName}${state.isHost ? ' 👑' : ''}`;
        const p = currentPage();
        if (p) { const bg = $('bgPicker'); if (bg) bg.value = p.background || '#ffffff'; }
        updateHostUI(); refreshClients(); refreshGroupsList(); refreshPages();
        setTimeout(resizeCanvas, 60);
        break;
      }
      case 'groups': state.groups = m.groups; refreshGroupSelect(); refreshGroupsList(); break;
      case 'clients': state.clients = m.list; refreshClients(); break;
      case 'action': {
        if (m.groupId === state.currentGroupId) {
          localApply(m.action);
          if (state.project && !state.project.pages[state.currentPageId]) state.currentPageId = state.project.pageOrder[0];
          redraw(); refreshPages();
        }
        break;
      }
      case 'host:viewGroup': {
        state.project = m.group;
        state.currentGroupId = m.group.id;
        state.currentPageId = m.group.pageOrder[0];
        state.selectedId = null;
        const p = currentPage();
        if (p) { const bg = $('bgPicker'); if (bg) bg.value = p.background || '#ffffff'; }
        redraw(); refreshPages(); refreshGroupSelect();
        break;
      }
case 'groupDeleted': {
        // Если удалили группу, которую мы смотрим — ждём host:viewGroup от сервера.
        if (m.groupId === state.currentGroupId) {
          state.project = null;
          state.currentPageId = null;
          state.selectedId = null;
          redraw(); refreshPages();
        }
        break;
      }
      case 'groupCleared': {
        if (m.groupId === state.currentGroupId && state.project) {
          for (const pid of state.project.pageOrder) state.project.pages[pid].objects.length = 0;
          redraw();
        }
        break;
      }
      case 'promoted': {
        state.isHost = true;
        const who = $('whoAmI'); if (who) who.textContent = `${state.myName} 👑`;
        updateHostUI();
        alert('Вы стали хостом сессии!');
        break;
      }
      case 'demoted': {
        state.isHost = false;
        const who = $('whoAmI'); if (who) who.textContent = state.myName;
        updateHostUI();
        break;
      }
case 'kicked': {
        alert(m.reason || 'Вас удалили из сессии');
        try { state.ws && state.ws.close(); } catch {}
        const overlay = $('joinOverlay'); if (overlay) overlay.style.display = 'flex';
        const appEl = $('app'); if (appEl) appEl.style.display = 'none';
        break;
      }
      case 'error': alert(m.message); break;
    }
  }

  /* ---------- Init ---------- */
  function initApp() {
    bindToolbar();
    bindHotkeys();
    bindHostControls();
    window.addEventListener('resize', resizeCanvas);
  }

  Object.assign(window.MultiDedal, {
    state, connect, resizeCanvas, redraw, refreshPages,
    showInputModal, showSelectModal,
  });
  console.log('[MultiDedal] API ready');

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { try { initApp(); } catch (e) { console.error(e); } });
  } else {
    try { initApp(); } catch (e) { console.error(e); }
  }
})();
