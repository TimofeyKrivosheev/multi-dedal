const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');

const state = {
  ws: null,
  isHost: false,
  myName: null,
  myGroupId: null,
  currentGroupId: null,
  strokes: new Map(), // groupId -> [stroke]
  groups: [],
  clients: [], // [{ name, groupId, role }] без самого себя
  drawing: false,
  currentStroke: null,
  tool: 'brush',
  color: '#1a1a1a',
  width: 3,
};

/* ---------- canvas ---------- */
function resizeCanvas() {
  const rect = canvas.parentElement.getBoundingClientRect();
  canvas.width = rect.width;
  canvas.height = rect.height;
  redraw();
}

function redraw() {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const strokes = state.strokes.get(state.currentGroupId) || [];
  for (const s of strokes) drawStroke(s);
  if (state.currentStroke) drawStroke(state.currentStroke);
}

function drawStroke(stroke) {
  const pts = stroke.points;
  if (!pts || pts.length === 0) return;

  const tool = stroke.tool || 'brush';
  const color = tool === 'eraser' ? '#ffffff' : stroke.color || '#1a1a1a';

  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = stroke.width || 3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  switch (tool) {
    case 'brush':
    case 'eraser': {
      if (pts.length === 1) {
        ctx.beginPath();
        ctx.arc(pts[0][0], pts[0][1], ctx.lineWidth / 2, 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.stroke();
      break;
    }
    case 'line': {
      const a = pts[0], b = pts[pts.length - 1];
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
      break;
    }
    case 'rect': {
      const a = pts[0], b = pts[pts.length - 1];
      ctx.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
      break;
    }
    case 'ellipse': {
      const a = pts[0], b = pts[pts.length - 1];
      const cx = (a[0] + b[0]) / 2;
      const cy = (a[1] + b[1]) / 2;
      const rx = Math.abs(b[0] - a[0]) / 2;
      const ry = Math.abs(b[1] - a[1]) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
  }
}

/* ---------- input ---------- */
canvas.addEventListener('pointerdown', (e) => {
  if (!state.ws || !state.currentGroupId) return;
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;

  state.drawing = true;
  const isShape = ['line', 'rect', 'ellipse'].includes(state.tool);
  state.currentStroke = {
    tool: state.tool,
    points: isShape ? [[x, y], [x, y]] : [[x, y]],
    color: state.tool === 'eraser' ? '#ffffff' : state.color,
    width: state.width,
  };
  redraw();
});

canvas.addEventListener('pointermove', (e) => {
  if (!state.drawing || !state.currentStroke) return;
  const rect = canvas.getBoundingClientRect();
  const pt = [e.clientX - rect.left, e.clientY - rect.top];
  const tool = state.currentStroke.tool;
  if (tool === 'brush' || tool === 'eraser') {
    state.currentStroke.points.push(pt);
  } else {
    state.currentStroke.points[1] = pt;
  }
  redraw();
});

canvas.addEventListener('pointerup', () => {
  if (!state.drawing || !state.currentStroke) return;
  state.drawing = false;
  const stroke = state.currentStroke;
  state.currentStroke = null;

  if (!state.strokes.has(state.currentGroupId)) state.strokes.set(state.currentGroupId, []);
  state.strokes.get(state.currentGroupId).push({ ...stroke, author: state.myName });
  redraw();

  state.ws.send(JSON.stringify({
    type: 'stroke',
    groupId: state.currentGroupId,
    tool: stroke.tool,
    points: stroke.points,
    color: stroke.color,
    width: stroke.width,
  }));
});

/* ---------- сессия ---------- */
document.getElementById('startSessionBtn').addEventListener('click', async () => {
  const status = document.getElementById('sessionStatus');
  status.textContent = 'Запуск туннеля (до 30 сек)...';
  try {
    const info = await window.api.startSession();
    if (info.error) {
      status.textContent = 'Ошибка: ' + info.error;
      return;
    }
    status.textContent = 'Сессия активна';
    document.getElementById('linkBar').style.display = 'flex';
    document.getElementById('linkInput').value = info.url;
    showNameModal(info.port);
  } catch (e) {
    status.textContent = 'Ошибка: ' + (e.message || e);
  }
});

function showNameModal(port) {
  const modal = document.getElementById('joinModal');
  modal.style.display = 'flex';
  document.getElementById('joinBtn').onclick = () => {
    const name = document.getElementById('nameInput').value.trim();
    if (!name) return;
    modal.style.display = 'none';
    connect(`ws://127.0.0.1:${port}`, name);
  };
}

function connect(url, name) {
  state.myName = name;
  state.ws = new WebSocket(url);
  state.ws.onopen = () => state.ws.send(JSON.stringify({ type: 'join', name }));
  state.ws.onmessage = (e) => handleMessage(JSON.parse(e.data));
  state.ws.onclose = () => {
    document.getElementById('sessionStatus').textContent = 'Соединение закрыто';
  };
}

/* ---------- сообщения ---------- */
function handleMessage(msg) {
  switch (msg.type) {
    case 'joined': {
      state.myGroupId = msg.you.groupId;
      state.isHost = msg.you.role === 'host';
      state.currentGroupId = msg.you.groupId;
      state.groups = msg.groups;
      state.strokes.set(msg.you.groupId, msg.strokes);
      updateHostUI();
      updateGroupsUI();
      setTimeout(resizeCanvas, 50);
      break;
    }
    case 'stroke': {
      if (!state.strokes.has(msg.groupId)) state.strokes.set(msg.groupId, []);
      state.strokes.get(msg.groupId).push(msg.stroke);
      if (msg.groupId === state.currentGroupId) redraw();
      break;
    }
    case 'host:viewGroup': {
      state.strokes.set(msg.groupId, msg.strokes);
      state.currentGroupId = msg.groupId;
      redraw();
      break;
    }
    case 'clearGroup': {
      state.strokes.set(msg.groupId, []);
      if (msg.groupId === state.currentGroupId) redraw();
      break;
    }
    case 'groups': {
      state.groups = msg.groups;
      updateGroupsUI();
      break;
    }
    case 'clients': {
      state.clients = msg.list.filter((c) => c.name !== state.myName);
      updateClientsUI();
      break;
    }
    case 'promoted': {
      state.isHost = true;
      updateHostUI();
      alert('Вы стали хостом сессии!');
      break;
    }
    case 'demoted': {
      state.isHost = false;
      updateHostUI();
      break;
    }
    case 'error': {
      alert(msg.message);
      break;
    }
  }
}

/* ---------- UI ---------- */
function updateHostUI() {
  document.getElementById('groupSelect').disabled = !state.isHost;
  document.getElementById('clearBtn').disabled = !state.isHost;
  document.getElementById('transferBtn').disabled = !state.isHost;
}

function updateGroupsUI() {
  const select = document.getElementById('groupSelect');
  select.innerHTML = '';
  for (const g of state.groups) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = `${g.name} (${g.strokeCount ?? 0})`;
    if (g.id === state.currentGroupId) opt.selected = true;
    select.appendChild(opt);
  }
  const list = document.getElementById('groupsList');
  list.innerHTML = '';
  for (const g of state.groups) {
    const li = document.createElement('li');
    li.textContent = `${g.name} — ${g.strokeCount ?? 0}`;
    list.appendChild(li);
  }
}

function updateClientsUI() {
  const list = document.getElementById('clientsList');
  list.innerHTML = '';
  for (const c of state.clients) {
    const li = document.createElement('li');
    li.textContent = `${c.name} → ${c.groupId}${c.role === 'host' ? ' (хост)' : ''}`;
    list.appendChild(li);
  }
}

/* ---------- инструменты ---------- */
document.querySelectorAll('.tool-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tool-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.tool = btn.dataset.tool;
  });
});

document.getElementById('colorPicker').addEventListener('input', (e) => {
  state.color = e.target.value;
});

document.getElementById('widthSlider').addEventListener('input', (e) => {
  state.width = Number(e.target.value);
  document.getElementById('widthLabel').textContent = state.width + 'px';
});

/* ---------- действия хоста ---------- */
document.getElementById('groupSelect').addEventListener('change', (e) => {
  if (!state.isHost) return;
  state.ws.send(JSON.stringify({ type: 'host:switchGroup', groupId: e.target.value }));
});

document.getElementById('clearBtn').addEventListener('click', () => {
  if (!state.isHost) return;
  if (!confirm('Очистить текущую группу?')) return;
  state.ws.send(JSON.stringify({ type: 'host:clearGroup', groupId: state.currentGroupId }));
});

/* передача хоста — через модалку, а не prompt() */
document.getElementById('transferBtn').addEventListener('click', () => {
  if (!state.isHost) return;
  const others = state.clients.filter((c) => c.name !== state.myName);
  if (others.length === 0) {
    alert('Нет других участников для передачи');
    return;
  }
  const select = document.getElementById('transferSelect');
  select.innerHTML = '';
  for (const c of others) {
    const opt = document.createElement('option');
    opt.value = c.name;
    opt.textContent = `${c.name} (${c.groupId})`;
    select.appendChild(opt);
  }
  document.getElementById('transferModal').style.display = 'flex';
});

document.getElementById('transferCancelBtn').addEventListener('click', () => {
  document.getElementById('transferModal').style.display = 'none';
});

document.getElementById('transferConfirmBtn').addEventListener('click', () => {
  const name = document.getElementById('transferSelect').value;
  if (!name) return;
  state.ws.send(JSON.stringify({ type: 'host:transferHost', targetName: name }));
  document.getElementById('transferModal').style.display = 'none';
});

document.getElementById('copyLinkBtn').addEventListener('click', () => {
  const input = document.getElementById('linkInput');
  input.select();
  document.execCommand('copy');
});