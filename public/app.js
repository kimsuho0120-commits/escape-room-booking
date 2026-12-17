(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const PHONE_RE = /^01[016789]\d{7,8}$/;
  const STATUS_LABEL = { open: '입장 가능', booked: '예약 마감', closed: '종료' };
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const state = {
    config: null,
    studentIdRe: /^\d{4,10}$/,
    slots: [],
    selectedId: null,
    activeDate: null,
    submitting: false,
  };

  let uid = 0;
  let loadSeq = 0;

  // ───────── 공용 도구 ─────────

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

  async function api(path, { method = 'GET', body } = {}) {
    let res;
    try {
      res = await fetch(path, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
    } catch {
      throw Object.assign(new Error('서버에 연결할 수 없어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.'), { status: 0 });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(data.error || '알 수 없는 오류가 발생했어요. 잠시 후 다시 시도해 주세요.'), {
        status: res.status,
        data,
      });
    }
    return data;
  }

  const digits = (value) => String(value || '').replace(/\D/g, '');

  function formatPhone(value) {
    const d = digits(value).slice(0, 11);
    if (d.length < 4) return d;
    if (d.length < 8) return `${d.slice(0, 3)}-${d.slice(3)}`;
    if (d.length === 10 && !d.startsWith('010')) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
    return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  }

  function bindPhoneFormatting(input) {
    input.addEventListener('input', () => {
      if (input.selectionStart === input.value.length) input.value = formatPhone(input.value);
    });
    input.addEventListener('blur', () => {
      input.value = formatPhone(input.value);
    });
  }

  function debounce(fn, wait) {
    let timer;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), wait);
    };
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

  // ───────── 오류 표시 ─────────

  function errorTargetFor(input) {
    return document.getElementById(input.getAttribute('aria-describedby'));
  }

  function setFieldError(input, message) {
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
    const target = errorTargetFor(input);
    if (target) target.textContent = message;
  }

  function setBlockError(field, message) {
    const target = $(`[data-error-for="${field}"]`);
    if (target) target.textContent = message;
  }

  function clearAllErrors() {
    $$('#booking-form .field-error').forEach((p) => (p.textContent = ''));
    $$('#booking-form [aria-invalid]').forEach((input) => input.setAttribute('aria-invalid', 'false'));
    $('#form-error').textContent = '';
  }

  function focusFirstError() {
    const invalid = $('#booking-form [aria-invalid="true"]');
    if (invalid) {
      invalid.focus();
      return;
    }
    const message = $$('#booking-form .field-error').find((p) => p.textContent);
    if (message) message.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  }

  function validateInput(input) {
    const value = input.value.trim();
    const hint = state.config.studentIdHint;
    let message = '';
    switch (input.dataset.key) {
      case 'teamName':
        if (!value) message = '팀 이름을 입력해 주세요.';
        break;
      case 'name':
        if (!value) message = '이름을 입력해 주세요.';
        break;
      case 'studentId':
        if (!value) message = '학번을 입력해 주세요.';
        else if (!state.studentIdRe.test(value)) message = `학번 형식을 확인해 주세요. (${hint})`;
        break;
      case 'phone':
        if (!value) message = '전화번호를 입력해 주세요.';
        else if (!PHONE_RE.test(digits(value))) message = '전화번호를 확인해 주세요. (예: 010-1234-5678)';
        break;
      default:
        break;
    }
    setFieldError(input, message);
    return !message;
  }

  // 입력 중에는 오류를 지우고, 칸을 떠날 때(값이 있으면) 검사한다
  function bindValidation(input) {
    input.addEventListener('input', () => {
      if (input.getAttribute('aria-invalid') === 'true') setFieldError(input, '');
    });
    input.addEventListener('blur', () => {
      if (input.value.trim()) validateInput(input);
    });
  }

  // ───────── 시간 선택 ─────────

  function setSlotNotice(message) {
    $('#slot-notice').textContent = message;
  }

  async function loadSlots() {
    const seq = ++loadSeq;
    let slots;
    try {
      ({ slots } = await api('/api/slots'));
    } catch (err) {
      if (seq === loadSeq) setSlotNotice(err.message);
      return;
    }
    if (seq !== loadSeq) return;
    state.slots = slots;

    if (state.selectedId) {
      const selected = slots.find((s) => s.id === state.selectedId);
      if (!selected || selected.status !== 'open') {
        state.selectedId = null;
        updateTicket();
        setSlotNotice('선택했던 시간이 방금 마감됐어요. 다른 시간을 골라 주세요.');
      }
    }
    renderDateTabs();
    renderSlots();
  }

  function renderDateTabs() {
    const dates = state.config.dates;
    const wrap = $('#date-tabs');
    if (dates.length < 2) {
      wrap.hidden = true;
      return;
    }
    if (!state.activeDate) {
      const firstOpen = state.slots.find((s) => s.status === 'open');
      state.activeDate = firstOpen ? firstOpen.date : dates[0].date;
    }
    wrap.hidden = false;
    wrap.replaceChildren(
      ...dates.map((d) =>
        el('button', {
          type: 'button',
          class: 'date-tab',
          'aria-pressed': String(d.date === state.activeDate),
          text: d.label,
          onclick: () => {
            state.activeDate = d.date;
            renderDateTabs();
            renderSlots();
          },
        }),
      ),
    );
  }

  function renderSlots() {
    const wrap = $('#slots');
    const focusedId = document.activeElement && document.activeElement.dataset.slotId;
    const visible = state.slots.filter((s) => !state.activeDate || s.date === state.activeDate);
    if (!visible.length) {
      wrap.replaceChildren(el('p', { class: 'muted', text: '이 날은 예약할 수 있는 시간이 없습니다.' }));
      return;
    }
    wrap.replaceChildren(...visible.map(slotButton));
    if (focusedId) {
      const again = wrap.querySelector(`[data-slot-id="${CSS.escape(focusedId)}"]`);
      if (again && !again.disabled) again.focus();
    }
  }

  function slotButton(slot) {
    const selected = slot.id === state.selectedId;
    const statusText = selected ? '선택됨' : STATUS_LABEL[slot.status];
    return el(
      'button',
      {
        type: 'button',
        class: `slot slot--${slot.status}`,
        'data-slot-id': slot.id,
        'aria-pressed': String(selected),
        'aria-label': `${slot.label}, ${statusText}`,
        disabled: slot.status !== 'open',
        onclick: () => selectSlot(slot.id),
      },
      el('span', { class: 'slot__time', text: slot.time }),
      el('span', { class: 'slot__end', text: `~ ${slot.endTime}` }),
      el('span', { class: 'slot__status', text: statusText }),
      slot.status === 'booked' ? el('span', { class: 'slot__stamp', 'aria-hidden': 'true', text: '봉인' }) : null,
    );
  }

  function selectSlot(id) {
    state.selectedId = id;
    setSlotNotice('');
    setBlockError('slotId', '');
    renderSlots();
    updateTicket();
    $('#ticket').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  }

  function updateTicket() {
    const slot = state.slots.find((s) => s.id === state.selectedId);
    $('#ticket').dataset.empty = String(!slot);
    $('#ticket-value').textContent = slot ? slot.label : '위에서 시간을 먼저 골라 주세요';
  }

  // ───────── 팀원 입력 ─────────

  function memberField(key, label, attrs) {
    const id = `m${++uid}-${key}`;
    const input = el('input', {
      id,
      'data-key': key,
      autocomplete: 'off',
      'aria-describedby': `${id}-err`,
      ...attrs,
    });
    bindValidation(input);
    if (key === 'phone') bindPhoneFormatting(input);
    return el(
      'div',
      { class: 'field' },
      el('label', { for: id, text: label }),
      input,
      el('p', { class: 'field-error', id: `${id}-err` }),
    );
  }

  function addMember() {
    const row = el(
      'fieldset',
      { class: 'member' },
      el('legend', { class: 'member__title' }),
      el('button', {
        type: 'button',
        class: 'member__remove',
        text: '빼기',
        onclick: () => removeMember(row),
      }),
      el(
        'div',
        { class: 'member__grid' },
        memberField('name', '이름', { type: 'text', maxlength: '20', placeholder: '홍길동' }),
        memberField('studentId', '학번', {
          type: 'text',
          inputmode: 'numeric',
          maxlength: '10',
          placeholder: state.config.studentIdHint.replace(/^.*예:\s*/, ''),
        }),
        memberField('phone', '전화번호', { type: 'tel', inputmode: 'tel', maxlength: '13', placeholder: '010-0000-0000' }),
      ),
    );
    $('#members').append(row);
    renumberMembers();
    return row;
  }

  function removeMember(row) {
    row.remove();
    renumberMembers();
    $('#add-member').focus();
  }

  function renumberMembers() {
    const { minMembers, maxMembers } = state.config;
    const rows = $$('#members .member');
    rows.forEach((row, i) => {
      $('.member__title', row).textContent = i === 0 ? `팀원 ${i + 1} · 대표` : `팀원 ${i + 1}`;
      const remove = $('.member__remove', row);
      remove.hidden = rows.length <= minMembers;
      remove.setAttribute('aria-label', `팀원 ${i + 1} 빼기`);
    });
    const add = $('#add-member');
    add.disabled = rows.length >= maxMembers;
    add.textContent = rows.length >= maxMembers ? `최대 ${maxMembers}명까지 입력했어요` : `+ 팀원 추가 (${rows.length}/${maxMembers}명)`;
    setBlockError('members', '');
  }

  function resetMembers() {
    $('#members').replaceChildren();
    for (let i = 0; i < state.config.minMembers; i++) addMember();
  }

  // ───────── 예약 제출 ─────────

  function checkTeamDuplicates(rows) {
    const seen = new Map();
    let ok = true;
    rows.forEach((row, i) => {
      const input = $('[data-key="studentId"]', row);
      const value = input.value.trim();
      if (!value || input.getAttribute('aria-invalid') === 'true') return;
      if (seen.has(value)) {
        setFieldError(input, `팀원 ${seen.get(value) + 1}과(와) 학번이 같아요.`);
        ok = false;
      } else {
        seen.set(value, i);
      }
    });
    return ok;
  }

  function applyServerErrors(err) {
    $('#form-error').textContent = err.message;
    const errors = (err.data && err.data.errors) || [];
    const rows = $$('#members .member');
    for (const { field, message } of errors) {
      const match = /^members\.(\d+)\.(\w+)$/.exec(field);
      if (match) {
        const input = rows[Number(match[1])] && $(`[data-key="${match[2]}"]`, rows[Number(match[1])]);
        if (input) setFieldError(input, message);
      } else if (field === 'teamName') {
        setFieldError($('#team-name'), message);
      } else {
        setBlockError(field, message);
      }
    }
  }

  function setSubmitting(on) {
    state.submitting = on;
    const btn = $('#submit-btn');
    btn.disabled = on;
    btn.textContent = on ? '명단을 넘기는 중…' : '예약 확정하기';
  }

  async function onSubmit(event) {
    event.preventDefault();
    if (state.submitting) return;
    clearAllErrors();

    const rows = $$('#members .member');
    const inputs = [$('#team-name'), ...$$('#members input')];
    let ok = inputs.map(validateInput).every(Boolean);
    ok = checkTeamDuplicates(rows) && ok;
    if (!state.selectedId) {
      setBlockError('slotId', '예약할 시간을 먼저 골라 주세요.');
      ok = false;
    }
    if (!$('#agree').checked) {
      setBlockError('agree', '개인정보 수집·이용에 동의해야 예약할 수 있어요.');
      ok = false;
    }
    if (!ok) {
      $('#form-error').textContent = '빨간색으로 표시된 칸을 확인해 주세요.';
      focusFirstError();
      return;
    }

    const payload = {
      slotId: state.selectedId,
      teamName: $('#team-name').value.trim(),
      members: rows.map((row) => ({
        name: $('[data-key="name"]', row).value.trim(),
        studentId: $('[data-key="studentId"]', row).value.trim(),
        phone: formatPhone($('[data-key="phone"]', row).value),
      })),
      agree: true,
    };

    setSubmitting(true);
    try {
      const { reservation } = await api('/api/reservations', { method: 'POST', body: payload });
      $('#booking-form').reset();
      resetMembers();
      state.selectedId = null;
      updateTicket();
      await loadSlots();
      showDone(reservation);
    } catch (err) {
      applyServerErrors(err);
      const code = err.data && err.data.code;
      if (code === 'SLOT_TAKEN' || code === 'SLOT_CLOSED') {
        state.selectedId = null;
        updateTicket();
        setBlockError('slotId', '다른 시간을 다시 골라 주세요. 적은 명단은 그대로 남아 있어요.');
        await loadSlots();
      }
      focusFirstError();
    } finally {
      setSubmitting(false);
    }
  }

  function summaryList(target, rows) {
    target.replaceChildren(...rows.flatMap(([term, desc]) => [el('dt', { text: term }), el('dd', {}, desc)]));
  }

  function showDone(reservation) {
    summaryList($('#done-summary'), [
      ['시간', reservation.slotLabel],
      ['팀', reservation.teamName],
      ['인원', `${reservation.memberCount}명`],
    ]);
    const dialog = $('#done-dialog');
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else window.alert(`예약 완료: ${reservation.slotLabel} · ${reservation.teamName}`);
  }

  // ───────── 예약 조회 · 취소 ─────────

  async function onLookup(event) {
    event.preventDefault();
    const studentId = $('#lookup-sid').value.trim();
    const phone = formatPhone($('#lookup-phone').value);
    const errorBox = $('#lookup-error');
    errorBox.textContent = '';
    if (!studentId || !digits(phone)) {
      errorBox.textContent = '학번과 전화번호를 모두 입력해 주세요.';
      return;
    }
    const btn = $('#lookup-btn');
    btn.disabled = true;
    btn.textContent = '찾는 중…';
    try {
      const { reservation } = await api('/api/reservations/lookup', { method: 'POST', body: { studentId, phone } });
      renderLookup(reservation, { studentId, phone });
    } catch (err) {
      $('#lookup-result').replaceChildren();
      errorBox.textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = '예약 조회하기';
    }
  }

  function renderLookup(reservation, credentials) {
    const list = el('dl', { class: 'summary' });
    summaryList(list, [
      ['시간', reservation.slotLabel],
      ['팀원', el('ul', { class: 'roster' }, reservation.members.map((m) => el('li', {}, el('span', { text: m.name }), el('span', { class: 'muted', text: m.phone }))))],
      ['예약한 때', reservation.createdAt],
    ]);
    const action = reservation.canCancel
      ? el('button', {
          type: 'button',
          class: 'btn btn--danger btn--block',
          text: '예약 취소하기',
          onclick: () => cancelReservation(reservation, credentials),
        })
      : el('p', { class: 'muted', text: '이미 시작했거나 지난 시간은 취소할 수 없어요. 운영진에게 문의해 주세요.' });
    $('#lookup-result').replaceChildren(
      el('div', { class: 'panel result' }, el('p', { class: 'result__eyebrow', text: '예약 확인됨' }), el('h3', { class: 'result__title', text: reservation.teamName }), list, action),
    );
  }

  async function cancelReservation(reservation, credentials) {
    const ok = await confirmDialog({
      title: '정말 취소할까?',
      text: `${reservation.slotLabel} · ${reservation.teamName}\n취소하면 이 시간은 바로 다른 팀이 예약할 수 있게 됩니다.`,
      okLabel: '예약 취소하기',
    });
    if (!ok) return;
    try {
      await api('/api/reservations/cancel', {
        method: 'POST',
        body: { ...credentials, reservationId: reservation.id },
      });
      $('#lookup-result').replaceChildren(
        el(
          'div',
          { class: 'panel result result--gone' },
          el('p', { class: 'result__eyebrow', text: '취소 완료' }),
          el('p', { text: `${reservation.slotLabel} 예약이 취소되었습니다. 이 시간은 이제 다른 팀이 예약할 수 있어요.` }),
        ),
      );
      loadSlots();
    } catch (err) {
      $('#lookup-error').textContent = err.message;
    }
  }

  // ───────── 시작 ─────────

  function applyConfig() {
    const c = state.config;
    state.studentIdRe = new RegExp(c.studentIdPattern);
    document.title = `${c.eventName} 예약`;
    const title = $('#event-name');
    title.textContent = c.eventName;
    title.dataset.text = c.eventName;
    $('#tagline').textContent = c.tagline || '';
    $('#member-range').textContent = `${c.minMembers}~${c.maxMembers}`;

    const facts = [`${c.startTime} – ${c.endTime}`, `1회 ${c.slotMinutes}분`, `팀당 ${c.minMembers}–${c.maxMembers}명`];
    if (c.dates.length === 1) facts.unshift(c.dates[0].label);
    $('#facts').replaceChildren(...facts.map((text) => el('li', { text })));

    if (c.notice) {
      $('#notice').hidden = false;
      $('#notice').textContent = c.notice;
      $('#done-text').textContent = `${c.notice} 예약 확인과 취소는 ‘예약 확인 · 취소’에서 팀원의 학번과 전화번호로 할 수 있어요.`;
    }
    if (c.dates.length === 1) state.activeDate = c.dates[0].date;
  }

  function connectLiveUpdates() {
    if (!('EventSource' in window)) return;
    const source = new EventSource('/api/events');
    source.addEventListener('update', debounce(loadSlots, 250));
  }

  async function init() {
    try {
      state.config = await api('/api/config');
    } catch (err) {
      $('#slots').replaceChildren(el('p', { class: 'form-error', text: err.message }));
      return;
    }
    applyConfig();
    resetMembers();

    const teamName = $('#team-name');
    bindValidation(teamName);
    bindPhoneFormatting($('#lookup-phone'));
    $('#add-member').addEventListener('click', () => {
      const row = addMember();
      $('input', row).focus();
    });
    $('#agree').addEventListener('change', () => setBlockError('agree', ''));
    // 표시된 오류를 모두 고치면 맨 아래 안내 문구도 지운다
    $('#booking-form').addEventListener('input', () => {
      if (!$('#booking-form [aria-invalid="true"]')) $('#form-error').textContent = '';
    });
    $('#booking-form').addEventListener('submit', onSubmit);
    $('#lookup-form').addEventListener('submit', onLookup);

    await loadSlots();
    connectLiveUpdates();
    setInterval(loadSlots, 30000);
  }

  init();
})();
