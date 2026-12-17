(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const TOKEN_KEY = 'escapeAdminToken';
  const LOG_LIMIT = 300;
  const STATUS_LABEL = { open: '비어 있음', booked: '예약됨', closed: '지난 시간' };
  const LOG_LABEL = {
    BOOK: '예약',
    BOOK_FAIL: '예약 실패',
    CANCEL: '취소(팀)',
    ADMIN_CANCEL: '취소(운영진)',
    ADMIN_LOGIN: '로그인',
    ADMIN_LOGIN_FAIL: '로그인 실패',
    SERVER_START: '서버 시작',
  };

  let token = sessionStorage.getItem(TOKEN_KEY) || '';
  let overview = null;
  let eventSource = null;

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child != null) node.append(child);
    return node;
  }

  class Unauthorized extends Error {}

  async function api(path, { method = 'GET', body, raw = false } = {}) {
    let res;
    try {
      res = await fetch(path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
    } catch {
      throw new Error('서버에 연결할 수 없습니다. 서버가 켜져 있는지 확인해 주세요.');
    }
    if (res.status === 401 && path !== '/api/admin/login') {
      showLogin('로그인이 만료되었습니다. 다시 로그인해 주세요.');
      throw new Unauthorized();
    }
    if (raw) {
      if (!res.ok) throw new Error('파일을 받지 못했습니다. 다시 시도해 주세요.');
      return res;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '오류가 발생했습니다. 다시 시도해 주세요.');
    return data;
  }

  function confirmDialog({ title, text, okLabel }) {
    const dialog = $('#confirm-dialog');
    if (typeof dialog.showModal !== 'function') return Promise.resolve(window.confirm(`${title}\n\n${text}`));
    $('#confirm-title').textContent = title;
    $('#confirm-text').textContent = text;
    $('#confirm-ok').textContent = okLabel;
    dialog.returnValue = '';
    dialog.showModal();
    return new Promise((resolve) => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
    });
  }

  function debounce(fn, wait) {
    let timer;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), wait);
    };
  }

  // ───────── 화면 전환 ─────────

  function showLogin(message = '') {
    token = '';
    sessionStorage.removeItem(TOKEN_KEY);
    if (eventSource) eventSource.close();
    eventSource = null;
    $('#dash-view').hidden = true;
    $('#head-actions').hidden = true;
    $('#server-time').textContent = '';
    $('#login-view').hidden = false;
    $('#login-error').textContent = message;
    $('#password').value = '';
    $('#password').focus();
  }

  async function showDashboard() {
    $('#login-view').hidden = true;
    $('#dash-view').hidden = false;
    $('#head-actions').hidden = false;
    await refresh();
    if (token) connectLiveUpdates();
  }

  async function onLogin(event) {
    event.preventDefault();
    const password = $('#password').value;
    const errorBox = $('#login-error');
    if (!password) {
      errorBox.textContent = '비밀번호를 입력해 주세요.';
      return;
    }
    const btn = $('#login-btn');
    btn.disabled = true;
    btn.textContent = '확인 중…';
    try {
      const data = await api('/api/admin/login', { method: 'POST', body: { password } });
      token = data.token;
      sessionStorage.setItem(TOKEN_KEY, token);
      await showDashboard();
    } catch (err) {
      errorBox.textContent = err.message;
      $('#password').select();
    } finally {
      btn.disabled = false;
      btn.textContent = '통제실 들어가기';
    }
  }

  async function onLogout() {
    try {
      await api('/api/admin/logout', { method: 'POST' });
    } catch {
      /* 이미 만료된 경우도 그냥 나간다 */
    }
    showLogin('로그아웃했습니다.');
  }

  // ───────── 데이터 그리기 ─────────

  async function refresh() {
    try {
      overview = await api('/api/admin/overview');
    } catch (err) {
      if (!(err instanceof Unauthorized)) $('#log-hint').textContent = err.message;
      return;
    }
    $('#server-time').textContent = `서버 시각 ${overview.serverTime.slice(11, 16)}`;
    renderStats();
    renderSlots();
    renderCancelled();
    renderLogs();
  }

  function renderStats() {
    const s = overview.stats;
    const stat = (label, value, unit) =>
      el('div', { class: 'stat' }, el('p', { class: 'stat__label', text: label }), el('p', { class: 'stat__value' }, String(value), unit ? el('small', { text: unit }) : null));
    $('#stats').replaceChildren(
      stat('예약된 타임', s.bookedSlots, ` / ${s.totalSlots}`),
      stat('남은 타임', s.openSlots),
      stat('참가 인원', s.people, '명'),
      stat('취소', s.cancelled, '건'),
    );
  }

  function memberList(members) {
    return el(
      'ol',
      {},
      members.map((m) =>
        el(
          'li',
          {},
          `${m.name} · ${m.studentId} · `,
          el('a', { href: `tel:${m.phone.replace(/-/g, '')}`, class: 'mono', text: m.phone }),
        ),
      ),
    );
  }

  function renderSlots() {
    const multiDay = new Set(overview.slots.map((s) => s.date)).size > 1;
    const rows = overview.slots.map((slot) => {
      const r = slot.reservation;
      const timeText = multiDay ? `${slot.dateLabel} ${slot.time}` : slot.time;
      return el(
        'tr',
        { 'data-status': slot.status },
        el('td', { class: 'mono', text: `${timeText} ~ ${slot.endTime}` }),
        el('td', {}, el('span', { class: `tag tag--${slot.status}`, text: STATUS_LABEL[slot.status] })),
        el('td', { class: 'nowrap', text: r ? r.teamName : '—' }),
        el('td', { class: 'members-cell' }, r ? memberList(r.members) : '—'),
        el('td', { class: 'mono', text: r ? r.createdAtLabel.slice(5, 16) : '' }),
        el(
          'td',
          {},
          r
            ? el('button', {
                type: 'button',
                class: 'btn btn--ghost btn--sm',
                text: '예약 취소',
                onclick: () => cancelReservation(r),
              })
            : null,
        ),
      );
    });
    $('#slot-rows').replaceChildren(...rows);
  }

  function renderCancelled() {
    const list = overview.cancelled;
    $('#cancelled-count').textContent = String(list.length);
    if (!list.length) {
      $('#cancelled-rows').replaceChildren(el('tr', {}, el('td', { class: 'empty', colspan: '6', text: '취소된 예약이 없습니다.' })));
      return;
    }
    $('#cancelled-rows').replaceChildren(
      ...list.map((r) =>
        el(
          'tr',
          {},
          el('td', { class: 'mono', text: r.slotLabel }),
          el('td', { class: 'nowrap', text: r.teamName }),
          el('td', { class: 'members-cell' }, memberList(r.members)),
          el('td', { class: 'mono', text: r.createdAtLabel.slice(5, 16) }),
          el('td', { class: 'mono', text: r.cancelledAtLabel.slice(5, 16) }),
          el('td', { text: r.cancelledBy || '' }),
        ),
      ),
    );
  }

  function renderLogs() {
    const types = $('#log-type').value ? $('#log-type').value.split(',') : null;
    const query = $('#log-search').value.trim().toLowerCase();
    const matches = overview.logs.filter((log) => {
      if (types && !types.includes(log.type)) return false;
      if (!query) return true;
      return [log.teamName, log.detail, log.slotLabel, log.ip].join(' ').toLowerCase().includes(query);
    });
    const shown = matches.slice(0, LOG_LIMIT);
    if (!shown.length) {
      $('#log-rows').replaceChildren(el('tr', {}, el('td', { class: 'empty', colspan: '6', text: '조건에 맞는 기록이 없습니다.' })));
    } else {
      $('#log-rows').replaceChildren(
        ...shown.map((log) =>
          el(
            'tr',
            {},
            el('td', { class: 'mono', text: log.atLabel.slice(5) }),
            el('td', {}, el('span', { class: `tag tag--${log.type}`, text: LOG_LABEL[log.type] || log.type })),
            el('td', { class: 'mono', text: log.slotLabel }),
            el('td', { class: 'nowrap', text: log.teamName }),
            el('td', { text: log.detail }),
            el('td', { class: 'mono', text: log.ip }),
          ),
        ),
      );
    }
    $('#log-hint').textContent =
      matches.length > LOG_LIMIT
        ? `최근 ${LOG_LIMIT}건만 보여 줍니다 (전체 ${matches.length}건). 전부 보려면 ‘로그 CSV 받기’를 누르세요.`
        : `${matches.length}건`;
  }

  // ───────── 동작 ─────────

  async function cancelReservation(r) {
    const ok = await confirmDialog({
      title: '예약을 취소할까요?',
      text: `${r.slotLabel} · ${r.teamName} (${r.members.length}명)\n취소하면 이 시간은 바로 다른 팀이 예약할 수 있게 됩니다.`,
      okLabel: '예약 취소',
    });
    if (!ok) return;
    try {
      await api(`/api/admin/reservations/${encodeURIComponent(r.id)}/cancel`, { method: 'POST' });
      await refresh();
    } catch (err) {
      if (!(err instanceof Unauthorized)) window.alert(err.message);
    }
  }

  async function download(path, prefix) {
    try {
      const res = await api(path, { raw: true });
      const blob = await res.blob();
      const stamp = (overview ? overview.serverTime : new Date().toISOString()).replace(/[^0-9]/g, '').slice(0, 12);
      const url = URL.createObjectURL(blob);
      const link = el('a', { href: url, download: `${prefix}_${stamp}.csv` });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      if (!(err instanceof Unauthorized)) window.alert(err.message);
    }
  }

  function connectLiveUpdates() {
    if (!('EventSource' in window) || eventSource) return;
    const live = $('#live');
    eventSource = new EventSource('/api/events');
    eventSource.addEventListener('open', () => {
      live.dataset.on = 'true';
      live.textContent = '실시간';
    });
    eventSource.addEventListener('error', () => {
      live.dataset.on = 'false';
      live.textContent = '다시 연결 중';
    });
    eventSource.addEventListener('update', debounce(refresh, 250));
  }

  function init() {
    $('#login-form').addEventListener('submit', onLogin);
    $('#logout').addEventListener('click', onLogout);
    $('#export-reservations').addEventListener('click', () => download('/api/admin/export/reservations.csv', 'reservations'));
    $('#export-logs').addEventListener('click', () => download('/api/admin/export/logs.csv', 'logs'));
    $('#log-type').addEventListener('change', () => overview && renderLogs());
    $('#log-search').addEventListener('input', debounce(() => overview && renderLogs(), 150));
    setInterval(() => token && refresh(), 30000);

    if (token) showDashboard();
    else showLogin();
  }

  init();
})();
