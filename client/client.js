(function () {
  'use strict';
  const btn = document.getElementById('joinBtn');
  const input = document.getElementById('nameInput');
  const err = document.getElementById('joinError');
  if (!btn || !input) return;

  let busy = false;

  function doJoin() {
    if (busy) return;
    const name = input.value.trim();
    if (!name) { err.textContent = 'Введите имя'; return; }
    const token = new URLSearchParams(location.search).get('t');
    if (!token) { err.textContent = 'Ссылка недействительна: нет токена'; return; }

    busy = true;
    btn.disabled = true;
    err.textContent = 'Подключение...';

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}?t=${encodeURIComponent(token)}`;
    try { window.MultiDedal.connect(url, name); }
    catch (e) { busy = false; btn.disabled = false; err.textContent = 'Ошибка: ' + e.message; return; }

    setTimeout(() => {
      busy = false; btn.disabled = false;
      if (!window.MultiDedal.state.project && !err.textContent.startsWith('Не')) {
        err.textContent = 'Сервер не ответил за 10 сек. Проверьте, что хост-сессия активна.';
      }
    }, 10000);
  }

  btn.addEventListener('click', doJoin);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });
})();