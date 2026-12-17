'use strict';

// 방탈출 예약 서버 — 외부 패키지 없이 Node.js(18 이상)만으로 실행됩니다.
//   node server.js

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
// config.local.js(GitHub에 올라가지 않는 파일)가 있으면 config.js 값을 덮어쓴다
const LOCAL_CONFIG = path.join(__dirname, 'config.local.js');
const config = { ...require('./config'), ...(fs.existsSync(LOCAL_CONFIG) ? require(LOCAL_CONFIG) : {}) };

const PORT = Number(process.env.PORT) || config.port || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY_BYTES = 20 * 1024;
const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000;
const PHONE_RE = /^01[016789]\d{7,8}$/;
const STUDENT_ID_RE = new RegExp(config.studentIdPattern);
const TZ_OFFSET_MIN = parseOffset(config.timezoneOffset || '+09:00');

const passwordFromSettings = process.env.ADMIN_PASSWORD || config.adminPassword;
const ADMIN_PASSWORD = passwordFromSettings || crypto.randomBytes(5).toString('hex');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ───────────────────────── 시간대(슬롯) ─────────────────────────

const SLOTS = buildSlots();
const SLOT_BY_ID = new Map(SLOTS.map((s) => [s.id, s]));

function buildSlots() {
  const dates = config.eventDates && config.eventDates.length ? config.eventDates : [null];
  const start = toMinutes(config.startTime);
  const end = toMinutes(config.endTime);
  const step = Number(config.slotMinutes);
  if (!(step > 0) || !(start < end)) {
    throw new Error('config.js의 startTime / endTime / slotMinutes 설정을 확인해 주세요.');
  }
  const slots = [];
  for (const date of dates) {
    if (date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error(`config.js의 eventDates 형식이 잘못되었습니다: ${date} (예: 2026-12-21)`);
    }
    for (let t = start; t + step <= end; t += step) {
      const time = toHHMM(t);
      const endTime = toHHMM(t + step);
      slots.push({
        id: date ? `${date}T${time}` : time,
        date,
        dateLabel: dateLabel(date),
        time,
        endTime,
        label: `${dateLabel(date)} ${time} ~ ${endTime}`.trim(),
        startsAt: date ? Date.parse(`${date}T${time}:00${config.timezoneOffset || '+09:00'}`) : null,
      });
    }
  }
  if (!slots.length) throw new Error('만들어진 예약 시간이 없습니다. config.js를 확인해 주세요.');
  return slots;
}

function toMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

function toHHMM(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function dateLabel(date) {
  if (!date) return '';
  const [y, m, d] = date.split('-').map(Number);
  const weekday = '일월화수목금토'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${m}월 ${d}일 (${weekday})`;
}

function parseOffset(offset) {
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(offset);
  if (!match) return 540;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === '-' ? -minutes : minutes;
}

function formatLocal(iso) {
  if (!iso) return '';
  const shifted = new Date(Date.parse(iso) + TZ_OFFSET_MIN * 60000);
  return shifted.toISOString().replace('T', ' ').slice(0, 19);
}

function isClosed(slot, now = Date.now()) {
  if (slot.startsAt === null) return false;
  return now >= slot.startsAt - (Number(config.closeBeforeMinutes) || 0) * 60000;
}

// ───────────────────────── 저장소 (data/db.json) ─────────────────────────

let db = loadDb();

function loadDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) return { reservations: [], logs: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    return { reservations: parsed.reservations || [], logs: parsed.logs || [] };
  } catch (err) {
    console.error(`\n[오류] ${DB_FILE} 파일을 읽을 수 없습니다. 파일이 손상되었을 수 있습니다.`);
    console.error('       파일을 백업한 뒤 지우거나 고친 다음 다시 실행해 주세요.\n');
    throw err;
  }
}

// 변경 내용을 디스크에 저장. 실패하면 마지막으로 저장된 상태로 되돌린다.
function persist() {
  const tmp = `${DB_FILE}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, DB_FILE);
  } catch (err) {
    console.error('[오류] 데이터 저장 실패:', err);
    db = loadDb();
    throw new HttpError(500, '저장 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
  }
}

function addLog(type, fields = {}) {
  db.logs.push({
    id: db.logs.length + 1,
    at: new Date().toISOString(),
    type,
    slotLabel: fields.slotLabel || '',
    teamName: fields.teamName || '',
    detail: fields.detail || '',
    ip: fields.ip || '',
    reservationId: fields.reservationId || '',
  });
}

const findActiveBySlot = (slotId) =>
  db.reservations.find((r) => r.status === 'active' && r.slotId === slotId);

const findActiveByStudentId = (studentId) =>
  db.reservations.find((r) => r.status === 'active' && r.members.some((m) => m.studentId === studentId));

const findActiveByMember = (studentId, phone) =>
  db.reservations.find(
    (r) => r.status === 'active' && r.members.some((m) => m.studentId === studentId && m.phone === phone),
  );

// ───────────────────────── 실시간 갱신 (Server-Sent Events) ─────────────────────────

const sseClients = new Set();

function openEventStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 5000\n\n');
  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
}

function broadcastUpdate() {
  for (const res of sseClients) res.write(`event: update\ndata: ${Date.now()}\n\n`);
}

setInterval(() => {
  for (const res of sseClients) res.write(': ping\n\n');
}, 25000).unref();

// ───────────────────────── 입력값 검사 ─────────────────────────

function cleanText(value, maxLength) {
  const text = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text && text.length <= maxLength ? text : null;
}

function normalizePhone(value) {
  const d = String(value ?? '').replace(/\D/g, '');
  if (!PHONE_RE.test(d)) return null;
  return d.length === 11
    ? `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`
    : `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
}

function maskPhone(phone) {
  const parts = phone.split('-');
  return `${parts[0]}-${'*'.repeat(parts[1].length)}-${parts[2]}`;
}

function validateReservation(body) {
  const errors = [];
  const slot = SLOT_BY_ID.get(String(body.slotId ?? ''));
  if (!slot) errors.push({ field: 'slotId', message: '예약할 시간을 선택해 주세요.' });

  const teamName = cleanText(body.teamName, 20);
  if (!teamName) errors.push({ field: 'teamName', message: '팀 이름을 1~20자로 입력해 주세요.' });

  const rawMembers = Array.isArray(body.members) ? body.members : [];
  if (rawMembers.length < config.minMembers || rawMembers.length > config.maxMembers) {
    errors.push({
      field: 'members',
      message: `팀원은 ${config.minMembers}~${config.maxMembers}명이어야 합니다.`,
    });
  }

  const members = rawMembers.slice(0, config.maxMembers).map((raw, i) => {
    const m = raw && typeof raw === 'object' ? raw : {};
    const name = cleanText(m.name, 20);
    const studentId = String(m.studentId ?? '').trim();
    const phone = normalizePhone(m.phone);
    if (!name) errors.push({ field: `members.${i}.name`, message: '이름을 입력해 주세요.' });
    if (!STUDENT_ID_RE.test(studentId)) {
      errors.push({ field: `members.${i}.studentId`, message: `학번 형식을 확인해 주세요. (${config.studentIdHint})` });
    }
    if (!phone) {
      errors.push({ field: `members.${i}.phone`, message: '전화번호를 확인해 주세요. (예: 010-1234-5678)' });
    }
    return { name, studentId, phone };
  });

  const seen = new Map();
  members.forEach((m, i) => {
    if (!STUDENT_ID_RE.test(m.studentId)) return;
    if (seen.has(m.studentId)) {
      errors.push({ field: `members.${i}.studentId`, message: `팀원 ${seen.get(m.studentId) + 1}과(와) 학번이 같습니다.` });
    } else {
      seen.set(m.studentId, i);
    }
  });

  if (body.agree !== true) {
    errors.push({ field: 'agree', message: '개인정보 수집·이용에 동의해야 예약할 수 있습니다.' });
  }

  return { errors, slot, teamName, members };
}

// ───────────────────────── 화면에 내보낼 형태 ─────────────────────────

function publicConfig() {
  return {
    eventName: config.eventName,
    tagline: config.tagline,
    notice: config.notice,
    dates: (config.eventDates || []).map((date) => ({ date, label: dateLabel(date) })),
    startTime: config.startTime,
    endTime: config.endTime,
    slotMinutes: config.slotMinutes,
    minMembers: config.minMembers,
    maxMembers: config.maxMembers,
    studentIdPattern: config.studentIdPattern,
    studentIdHint: config.studentIdHint,
  };
}

function publicSlots() {
  const now = Date.now();
  return SLOTS.map((s) => ({
    id: s.id,
    date: s.date,
    time: s.time,
    endTime: s.endTime,
    label: s.label,
    status: isClosed(s, now) ? 'closed' : findActiveBySlot(s.id) ? 'booked' : 'open',
  }));
}

function memberView(r) {
  const slot = SLOT_BY_ID.get(r.slotId);
  return {
    id: r.id,
    slotLabel: r.slotLabel,
    teamName: r.teamName,
    memberCount: r.members.length,
    members: r.members.map((m) => ({ name: m.name, phone: maskPhone(m.phone) })),
    createdAt: formatLocal(r.createdAt),
    canCancel: Boolean(slot) && !isClosed(slot),
  };
}

function adminView(r) {
  return {
    ...r,
    createdAtLabel: formatLocal(r.createdAt),
    cancelledAtLabel: formatLocal(r.cancelledAt),
  };
}

function slotOrder(slotId) {
  const index = SLOTS.findIndex((s) => s.id === slotId);
  return index === -1 ? Infinity : index;
}

// ───────────────────────── 예약 API ─────────────────────────

function createReservation(req, res, body) {
  const ip = clientIp(req);
  const { errors, slot, teamName, members } = validateReservation(body);
  if (errors.length) {
    return sendJson(res, 400, { error: '입력한 내용을 다시 확인해 주세요.', errors });
  }

  // 여기부터 저장까지는 동기 코드라 다른 요청이 끼어들 수 없다 → 같은 시간 동시 예약 방지
  const fail = (status, code, message, extra = {}) => {
    addLog('BOOK_FAIL', { slotLabel: slot.label, teamName, detail: message, ip });
    persist();
    return sendJson(res, status, { error: message, code, ...extra });
  };

  if (isClosed(slot)) {
    return fail(409, 'SLOT_CLOSED', '이미 시작했거나 지난 시간이라 예약할 수 없습니다. 다른 시간을 골라 주세요.');
  }
  if (findActiveBySlot(slot.id)) {
    return fail(409, 'SLOT_TAKEN', '이 시간은 방금 다른 팀이 예약했습니다. 다른 시간을 골라 주세요.');
  }
  const taken = members
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => findActiveByStudentId(m.studentId));
  if (taken.length) {
    const names = taken.map(({ m }) => `${m.name}(${m.studentId})`).join(', ');
    return fail(409, 'MEMBER_TAKEN', `${names} 학생은 이미 다른 팀 예약에 들어가 있습니다. 한 사람은 한 번만 예약할 수 있어요.`, {
      errors: taken.map(({ i }) => ({ field: `members.${i}.studentId`, message: '이미 다른 예약에 포함된 학번입니다.' })),
    });
  }

  const reservation = {
    id: crypto.randomUUID(),
    slotId: slot.id,
    slotLabel: slot.label,
    teamName,
    members,
    status: 'active',
    createdAt: new Date().toISOString(),
    ip,
    cancelledAt: null,
    cancelledBy: null,
  };
  db.reservations.push(reservation);
  addLog('BOOK', {
    slotLabel: slot.label,
    teamName,
    reservationId: reservation.id,
    detail: `${members.length}명: ${members.map((m) => `${m.name}(${m.studentId})`).join(', ')}`,
    ip,
  });
  persist();
  broadcastUpdate();
  return sendJson(res, 201, { reservation: memberView(reservation) });
}

function readCredentials(body) {
  const studentId = String(body.studentId ?? '').trim();
  const phone = normalizePhone(body.phone);
  if (!studentId || !phone) throw new HttpError(400, '학번과 전화번호를 정확히 입력해 주세요.');
  return { studentId, phone };
}

function lookupReservation(req, res, body) {
  const { studentId, phone } = readCredentials(body);
  const r = findActiveByMember(studentId, phone);
  if (!r) throw new HttpError(404, '일치하는 예약이 없습니다. 학번과 전화번호를 다시 확인해 주세요.');
  return sendJson(res, 200, { reservation: memberView(r) });
}

function cancelByMember(req, res, body) {
  const { studentId, phone } = readCredentials(body);
  const r = findActiveByMember(studentId, phone);
  if (!r || (body.reservationId && body.reservationId !== r.id)) {
    throw new HttpError(404, '취소할 예약을 찾지 못했습니다. 다시 조회해 주세요.');
  }
  const slot = SLOT_BY_ID.get(r.slotId);
  if (slot && isClosed(slot)) {
    throw new HttpError(409, '이미 시작했거나 지난 시간은 취소할 수 없습니다. 운영진에게 문의해 주세요.');
  }
  const member = r.members.find((m) => m.studentId === studentId);
  r.status = 'cancelled';
  r.cancelledAt = new Date().toISOString();
  r.cancelledBy = `팀원 ${member.name}(${member.studentId})`;
  addLog('CANCEL', {
    slotLabel: r.slotLabel,
    teamName: r.teamName,
    reservationId: r.id,
    detail: `${r.cancelledBy}이(가) 취소`,
    ip: clientIp(req),
  });
  persist();
  broadcastUpdate();
  return sendJson(res, 200, { ok: true });
}

// ───────────────────────── 운영진 API ─────────────────────────

const adminSessions = new Map(); // token → 만료 시각

function passwordMatches(input) {
  const a = crypto.createHash('sha256').update(String(input ?? '')).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

function isAdmin(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const expiresAt = adminSessions.get(token);
  if (!expiresAt) return false;
  if (expiresAt < Date.now()) {
    adminSessions.delete(token);
    return false;
  }
  return true;
}

async function adminLogin(req, res, body) {
  const ip = clientIp(req);
  if (!passwordMatches(body.password)) {
    await new Promise((resolve) => setTimeout(resolve, 800)); // 무작위 대입 속도 늦추기
    addLog('ADMIN_LOGIN_FAIL', { detail: '비밀번호 틀림', ip });
    persist();
    throw new HttpError(401, '비밀번호가 올바르지 않습니다.');
  }
  const token = crypto.randomBytes(24).toString('hex');
  adminSessions.set(token, Date.now() + ADMIN_SESSION_MS);
  addLog('ADMIN_LOGIN', { detail: '운영진 로그인', ip });
  persist();
  return sendJson(res, 200, { token });
}

function adminOverview(req, res) {
  const now = Date.now();
  const slots = SLOTS.map((s) => {
    const r = findActiveBySlot(s.id);
    const closed = isClosed(s, now);
    return {
      id: s.id,
      date: s.date,
      dateLabel: s.dateLabel,
      time: s.time,
      endTime: s.endTime,
      label: s.label,
      status: r ? 'booked' : closed ? 'closed' : 'open',
      closed,
      reservation: r ? adminView(r) : null,
    };
  });
  const active = db.reservations.filter((r) => r.status === 'active');
  const cancelled = db.reservations
    .filter((r) => r.status === 'cancelled')
    .sort((a, b) => b.cancelledAt.localeCompare(a.cancelledAt))
    .map(adminView);
  const logs = db.logs
    .slice()
    .reverse()
    .map((l) => ({ ...l, atLabel: formatLocal(l.at) }));
  return sendJson(res, 200, {
    serverTime: formatLocal(new Date().toISOString()),
    stats: {
      totalSlots: SLOTS.length,
      bookedSlots: active.length,
      openSlots: slots.filter((s) => s.status === 'open').length,
      people: active.reduce((sum, r) => sum + r.members.length, 0),
      cancelled: cancelled.length,
    },
    slots,
    cancelled,
    logs,
  });
}

function adminCancel(req, res, id) {
  const r = db.reservations.find((x) => x.id === id);
  if (!r) throw new HttpError(404, '예약을 찾을 수 없습니다.');
  if (r.status !== 'active') throw new HttpError(409, '이미 취소된 예약입니다.');
  r.status = 'cancelled';
  r.cancelledAt = new Date().toISOString();
  r.cancelledBy = '운영진';
  addLog('ADMIN_CANCEL', {
    slotLabel: r.slotLabel,
    teamName: r.teamName,
    reservationId: r.id,
    detail: '운영진이 예약 취소',
    ip: clientIp(req),
  });
  persist();
  broadcastUpdate();
  return sendJson(res, 200, { ok: true });
}

const LOG_TYPE_LABEL = {
  BOOK: '예약',
  BOOK_FAIL: '예약 실패',
  CANCEL: '취소(팀)',
  ADMIN_CANCEL: '취소(운영진)',
  ADMIN_LOGIN: '운영진 로그인',
  ADMIN_LOGIN_FAIL: '로그인 실패',
  SERVER_START: '서버 시작',
};

function csvCell(value) {
  let s = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // 엑셀 수식 실행 방지
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function sendCsv(res, filename, rows) {
  const body = `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function exportReservations(req, res) {
  const rows = [['시간대', '상태', '팀 이름', '순번', '이름', '학번', '전화번호', '예약 일시', '취소 일시', '취소한 사람']];
  const sorted = db.reservations
    .slice()
    .sort((a, b) => (a.status === b.status ? slotOrder(a.slotId) - slotOrder(b.slotId) : a.status === 'active' ? -1 : 1));
  for (const r of sorted) {
    r.members.forEach((m, i) => {
      rows.push([
        r.slotLabel,
        r.status === 'active' ? '예약' : '취소됨',
        r.teamName,
        i + 1,
        m.name,
        m.studentId,
        m.phone,
        formatLocal(r.createdAt),
        formatLocal(r.cancelledAt),
        r.cancelledBy || '',
      ]);
    });
  }
  sendCsv(res, 'reservations.csv', rows);
}

function exportLogs(req, res) {
  const rows = [['번호', '일시', '유형', '시간대', '팀 이름', '내용', 'IP']];
  for (const l of db.logs) {
    rows.push([l.id, formatLocal(l.at), LOG_TYPE_LABEL[l.type] || l.type, l.slotLabel, l.teamName, l.detail, l.ip]);
  }
  sendCsv(res, 'logs.csv', rows);
}

// ───────────────────────── HTTP ─────────────────────────

function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (forwarded || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, '요청 내용이 너무 큽니다.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const value = text ? JSON.parse(text) : {};
        resolve(value && typeof value === 'object' && !Array.isArray(value) ? value : {});
      } catch {
        reject(new HttpError(400, '요청 형식이 올바르지 않습니다.'));
      }
    });
    req.on('error', reject);
  });
}

async function routeApi(req, res, pathname) {
  const method = req.method;

  if (method === 'GET' && pathname === '/api/config') return sendJson(res, 200, publicConfig());
  if (method === 'GET' && pathname === '/api/slots') return sendJson(res, 200, { slots: publicSlots() });
  if (method === 'GET' && pathname === '/api/events') return openEventStream(req, res);
  if (method === 'POST' && pathname === '/api/reservations') return createReservation(req, res, await readJson(req));
  if (method === 'POST' && pathname === '/api/reservations/lookup') return lookupReservation(req, res, await readJson(req));
  if (method === 'POST' && pathname === '/api/reservations/cancel') return cancelByMember(req, res, await readJson(req));
  if (method === 'POST' && pathname === '/api/admin/login') return adminLogin(req, res, await readJson(req));

  if (pathname.startsWith('/api/admin/')) {
    if (!isAdmin(req)) throw new HttpError(401, '운영진 로그인이 필요합니다.');
    if (method === 'POST' && pathname === '/api/admin/logout') {
      adminSessions.delete((req.headers.authorization || '').slice(7));
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'GET' && pathname === '/api/admin/overview') return adminOverview(req, res);
    if (method === 'GET' && pathname === '/api/admin/export/reservations.csv') return exportReservations(req, res);
    if (method === 'GET' && pathname === '/api/admin/export/logs.csv') return exportLogs(req, res);
    const cancelMatch = /^\/api\/admin\/reservations\/([\w-]+)\/cancel$/.exec(pathname);
    if (method === 'POST' && cancelMatch) return adminCancel(req, res, cancelMatch[1]);
  }

  throw new HttpError(404, '없는 주소입니다.');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
};

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '허용되지 않는 요청입니다.');
  const aliases = { '/': '/index.html', '/admin': '/admin.html', '/admin/': '/admin.html' };
  const relative = aliases[pathname] || pathname;
  const filePath = path.normalize(path.join(PUBLIC_DIR, relative));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, '없는 주소입니다.');
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 — 이곳에는 아무것도 없다.');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : content);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (pathname.startsWith('/api/')) await routeApi(req, res, pathname);
    else serveStatic(req, res, pathname);
  } catch (err) {
    if (res.headersSent) return;
    if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
    if (err instanceof URIError) return sendJson(res, 400, { error: '잘못된 주소입니다.' });
    console.error(err);
    sendJson(res, 500, { error: '서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' });
  }
});

server.listen(PORT, () => {
  addLog('SERVER_START', { detail: `서버 시작 (포트 ${PORT})` });
  persist();

  // 가상 네트워크(WSL, VirtualBox, VMware, Docker 등) 주소는 다른 기기에서 접속할 수 없으니 뺀다
  const VIRTUAL_ADAPTER = /vethernet|virtualbox|vmware|hyper-v|wsl|docker|vbox|loopback|tailscale|zerotier|bluetooth/i;
  const lan = Object.entries(os.networkInterfaces())
    .filter(([name]) => !VIRTUAL_ADAPTER.test(name))
    .flatMap(([, list]) => list || [])
    .filter((i) => i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.'))
    .map((i) => `http://${i.address}:${PORT}`);

  console.log('\n  ☠  방탈출 예약 서버가 켜졌습니다');
  console.log(`     예약 페이지   http://localhost:${PORT}`);
  console.log(`     운영진 페이지 http://localhost:${PORT}/admin`);
  if (lan.length) {
    console.log(`     다른 기기     ${lan.join('  ')}  (같은 와이파이에서 이 주소로 접속)`);
    console.log('                   안 열리면: Windows 방화벽 창에서 [허용]을 눌렀는지, 학교 와이파이가 기기 간 접속을 막는지 확인');
  }
  console.log(`     데이터 파일   ${DB_FILE}`);
  console.log(`     예약 시간     ${SLOTS.length}타임 (${SLOTS[0].time} ~ ${SLOTS[SLOTS.length - 1].endTime}, ${config.slotMinutes}분 간격)`);
  if (!passwordFromSettings) {
    console.log('\n  ⚠  운영진 비밀번호가 설정되지 않아 이번 실행용 임시 비밀번호를 만들었습니다:');
    console.log(`     ${ADMIN_PASSWORD}`);
    console.log('     config.js의 adminPassword 또는 환경변수 ADMIN_PASSWORD로 고정할 수 있습니다.');
  }
  console.log('');
});
