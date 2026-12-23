// =====================================================================
//  런수학학원 동영상 강의실 — /video RPC 프록시
//  경로: /api/video/rpc
//
//  하는 일: 화면(video/index.html)이 부르던 google.script.run 함수를
//          같은 이름·같은 반환 모양으로 대신 실행합니다.
//
//  실행 경로 두 가지
//   ① Apps Script 경유(운영)  — VIDEO_APPS_URL·VIDEO_APPS_KEY 가 설정되면
//      운영 프로젝트 `동영상웹스크립트`의 doPost(JSON 입구)를 호출합니다.
//      읽기·쓰기 모두 원본 Code.gs 함수가 그대로 실행되므로
//      시청완료·문제지 인쇄·질문·완전해결이 실제로 저장됩니다.
//   ② 시트 직접 읽기(대체)     — 위 두 값이 없을 때의 예전 방식.
//      gviz CSV 로 같은 스프레드시트를 읽어 읽기만 흉내 냅니다(쓰기 저장 안 됨).
//      스프레드시트를 비공개로 바꾼 뒤에는 이 경로는 동작하지 않습니다.
// =====================================================================
'use strict';

const DB_ID = process.env.VIDEO_DB_ID || '12DaiejaRu03UV5amGV2CY-prOH8svb2r1hd1F_ibxzE';
const GVIZ = (sheet) =>
  `https://docs.google.com/spreadsheets/d/${DB_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheet)}`;

const APPS_URL = process.env.VIDEO_APPS_URL || '';
const APPS_KEY = process.env.VIDEO_APPS_KEY || '';
const USE_APPS = !!(APPS_URL && APPS_KEY);

// Apps Script 한 번 호출 상한.
// 플랫폼(버셀 함수 기본 상한 10초)이 먼저 끊으면 504 HTML이 내려와 화면이 JSON을 못 읽습니다.
// 그래서 우리가 먼저(9초) JSON 오류를 돌려주도록 25초 → 9초로 낮췄습니다.
//
// 쓰기 계열(requestPrintToFolder · requestQuestionToPC · markAsWatched · setReviewCompletelySolved)
// 주의: 우리가 응답을 포기해도 Apps Script 쪽 실행은 계속될 수 있습니다.
//   특히 requestPrintToFolder 는 인쇄 폴더에 사본을 만들면 학원 PC가 실제로 종이를 뽑습니다.
//   따라서 화면은 응답 시간 초과/오류를 '전송 확인 실패(인쇄는 시작됐을 수 있음)'로 안내하고
//   복습 행은 그대로 정리합니다. 같은 요청을 자동으로 다시 보내지는 않습니다(종이 중복 방지).
const APPS_TIMEOUT_MS = 9 * 1000;          // Apps Script 한 번 호출 상한
const RESULT_TTL_MS = 30 * 1000;           // 읽기 결과 캐시(같은 서버 인스턴스 안)
const SHEET_TTL_MS = 60 * 1000;            // ② 경로의 시트 캐시
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;  // 한국 시간 고정 (서버 TZ와 무관하게)

// ---------------------------------------------------------------------
// ① Apps Script doPost 호출
// ---------------------------------------------------------------------
async function callApps(fn, args) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), APPS_TIMEOUT_MS);
  try {
    const res = await fetch(APPS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: APPS_KEY, fn, args }),
      cache: 'no-store',
      redirect: 'follow',
      signal: ctl.signal
    });
    const text = await res.text();
    let out;
    try { out = JSON.parse(text); }
    catch (e) { throw new Error(`Apps Script 응답이 JSON이 아닙니다 (HTTP ${res.status})`); }
    if (!out || !out.ok) throw new Error((out && out.error) ? out.error : 'Apps Script 오류');
    return out.result === undefined ? null : out.result;
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('Apps Script 응답 시간 초과');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------
// CSV (따옴표·줄바꿈 처리) — ② 경로용
// ---------------------------------------------------------------------
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field); field = '';
    } else if (c === '\n') {
      row.push(field); field = '';
      rows.push(row); row = [];
    } else if (c === '\r') {
      // skip
    } else {
      field += c;
    }
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

// ---------------------------------------------------------------------
// 시트 읽기 (캐시) — ② 경로용
// ---------------------------------------------------------------------
const sheetCache = new Map();

async function getSheet(name) {
  const hit = sheetCache.get(name);
  const now = Date.now();
  if (hit && now - hit.at < SHEET_TTL_MS) return hit.rows;

  const res = await fetch(GVIZ(name), { cache: 'no-store' });
  if (!res.ok) throw new Error(`시트 읽기 실패(${name}): HTTP ${res.status}`);
  const rows = parseCsv(await res.text());
  sheetCache.set(name, { at: now, rows });
  return rows;
}

const cell = (row, i) => (row && row[i] !== undefined && row[i] !== null ? String(row[i]) : '');
const stripWs = (s) => String(s === undefined || s === null ? '' : s).replace(/\s/g, '');
const toInt = (s) => parseInt(stripWs(s), 10);

// Code.gs와 같은 videoId 추출 규칙
function videoIdOf(url) {
  try {
    const u = String(url || '');
    if (u.split('v=')[1]) return u.split('v=')[1].split('&')[0];
    return u.split('/').pop().split('?')[0];
  } catch (e) { return ''; }
}

// 날짜 문자열 → 그 날의 KST 자정 timestamp
function kstDayStart(value) {
  const s = String(value || '').trim();
  if (!s) return NaN;
  let m = s.match(/^(\d{4})[.\-/]\s*(\d{1,2})[.\-/]\s*(\d{1,2})/);   // 2026-12-05 / 2026. 12. 5.
  if (!m) {
    const d = new Date(s);
    if (isNaN(d.getTime())) return NaN;
    const kst = new Date(d.getTime() + KST_OFFSET_MS);
    return Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate());
  }
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function todayKstStart() {
  const kst = new Date(Date.now() + KST_OFFSET_MS);
  return Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate());
}

// =====================================================================
// ② Code.gs 이식 (환경값이 없을 때만 사용 — 읽기 전용)
// =====================================================================

// [로그인] tryLogin(name, id)
async function tryLogin(name, id) {
  const data = await getSheet('학생명단');
  if (!data.length) return { success: false, message: '시트 없음' };

  const inputName = stripWs(name);
  const inputId = toInt(id);

  for (let i = 1; i < data.length; i++) {
    if (String(cell(data[i], 5)).trim() === '퇴원') continue;
    const sheetId = toInt(cell(data[i], 1));
    if (stripWs(cell(data[i], 0)) === inputName && sheetId === inputId) {
      return { success: true, name: cell(data[i], 0) };
    }
  }
  return { success: false };
}

// [강의목록] getGroupedVideoList(studentName)
async function getGroupedVideoList(studentName) {
  const targetName = stripWs(studentName);
  const targetNameLower = targetName.toLowerCase();

  const sData = await getSheet('학생명단');
  let watchedList = '';
  for (let i = 1; i < sData.length; i++) {
    if (stripWs(cell(sData[i], 0)) === targetName) { watchedList = String(cell(sData[i], 4)); break; }
  }

  const lData = await getSheet('강의목록');
  const groupedVideos = {};
  for (let i = 1; i < lData.length; i++) {
    const category = cell(lData[i], 0);
    const url = cell(lData[i], 1);
    const title = cell(lData[i], 2);
    const pdfUrl = cell(lData[i], 5);
    if (category && url && title) {
      const perm = stripWs(cell(lData[i], 3)).toLowerCase();
      let isLocked = true;
      if (perm === 'all' || perm.includes(targetNameLower)) isLocked = false;

      const videoId = videoIdOf(url);
      if (videoId) {
        if (!groupedVideos[category]) groupedVideos[category] = [];
        groupedVideos[category].push({
          title, videoId, locked: isLocked,
          watched: watchedList.includes(videoId),
          pdfUrl: pdfUrl ? String(pdfUrl) : ''
        });
      }
    }
  }
  return javaHashMapOrder(groupedVideos);
}

// ---------------------------------------------------------------------
// 단원(키) 순서 맞추기
//  Apps Script 는 함수 반환값을 자바 HashMap 을 거쳐 브라우저로 보내기 때문에
//  화면 카드 순서가 시트 순서가 아니라 해시 버킷 순서가 됩니다.
//  (Java String.hashCode → (h ^ h>>>16) & (cap-1), 같은 버킷은 삽입 순서)
//  운영 화면과 카드 순서가 같아야 하므로 doPost 응답도 같은 순서로 재배열합니다.
// ---------------------------------------------------------------------
function javaStringHash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

function javaHashMapOrder(obj) {
  const keys = Object.keys(obj);
  let cap = 16;
  while (keys.length > cap * 0.75) cap *= 2;
  const bucket = (k) => {
    const h = javaStringHash(k);
    return ((h ^ (h >>> 16)) & 0xFFFFFFFF) % cap;
  };
  const idx = new Map(keys.map((k, i) => [k, i]));
  const sorted = keys.slice().sort((a, b) => (bucket(a) - bucket(b)) || (idx.get(a) - idx.get(b)));
  const out = {};
  for (const k of sorted) out[k] = obj[k];
  return out;
}

// [랭킹] getStatsData(studentId)
async function getStatsData(studentId) {
  const data = await getSheet('학생명단');
  const allStudents = [];
  let myCount = 0;
  const targetId = toInt(studentId);

  for (let i = 1; i < data.length; i++) {
    if (String(cell(data[i], 5)).trim() === '퇴원') continue;
    const count = String(cell(data[i], 4)).split(',').filter((x) => x.trim()).length;
    allStudents.push({ name: cell(data[i], 0), count });
    if (toInt(cell(data[i], 1)) === targetId) myCount = count;
  }
  allStudents.sort((a, b) => b.count - a.count);

  const passionRankers = [];
  const qData = await getSheet('질문게시판');
  if (qData.length > 1) {
    const counts = {};
    for (let i = 1; i < qData.length; i++) {
      const n = cell(qData[i], 1);
      if (n) counts[n] = (counts[n] || 0) + 1;
    }
    for (const n in counts) passionRankers.push({ name: n, count: counts[n] });
    passionRankers.sort((a, b) => b.count - a.count);
  }
  return { myCount, topRankers: allStudents.slice(0, 3), passionRankers: passionRankers.slice(0, 3) };
}

// [이어서 보기] getRecentWatched(studentId) — 학습기록에서 그 학생의 가장 최근 행(날짜 최댓값, 같은 날짜면 아래 행)
async function getRecentWatched(studentId) {
  const target = stripWs(studentId).replace(/^0+(?=\d)/, '');
  if (!target) return null;
  const data = await getSheet('학습기록');
  if (data.length < 2) return null;

  let best = null, fallback = null;
  for (let i = 1; i < data.length; i++) {
    const id = stripWs(cell(data[i], 2)).replace(/^0+(?=\d)/, '');
    if (id !== target) continue;
    const vId = String(cell(data[i], 4) || '').trim();
    if (!vId) continue;
    fallback = { row: i, videoId: vId, title: cell(data[i], 3) };   // 날짜를 못 읽을 때 쓰는 마지막 행
    const t = kstDayStart(cell(data[i], 0));
    if (isNaN(t)) continue;
    if (!best || t > best.t || (t === best.t && i > best.row)) {
      best = { t, row: i, videoId: vId, title: cell(data[i], 3) };
    }
  }
  const pick = best || fallback;
  if (!pick) return null;
  return { videoId: pick.videoId, title: pick.title };
}

// [망각 시스템] getReviewTargets(studentId)
async function getReviewTargets(studentId) {
  const lData = await getSheet('강의목록');
  const pdfMap = {};
  const titleMap = {};
  for (let i = 1; i < lData.length; i++) {
    const vId = videoIdOf(cell(lData[i], 1));
    if (vId) { pdfMap[vId] = cell(lData[i], 5); titleMap[vId] = cell(lData[i], 2); }
  }

  const data = await getSheet('학습기록');
  if (data.length < 2) return [];

  const today = todayKstStart();
  const DAY = 1000 * 3600 * 24;
  const myId = toInt(studentId);
  const studyHistory = {};

  for (let i = 1; i < data.length; i++) {
    if (toInt(cell(data[i], 2)) !== myId) continue;
    const vId = cell(data[i], 4);
    if (!vId) continue;

    if (String(cell(data[i], 5)) === '완전해결') { studyHistory[vId] = 'solved'; continue; }
    if (studyHistory[vId] === 'solved') continue;

    const dayStart = kstDayStart(cell(data[i], 0));
    if (isNaN(dayStart)) continue;

    if (!studyHistory[vId]) studyHistory[vId] = [];
    if (!studyHistory[vId].includes(dayStart)) studyHistory[vId].push(dayStart);
  }

  const targets = [];
  for (const vId in studyHistory) {
    if (studyHistory[vId] === 'solved') continue;
    const times = studyHistory[vId].sort((a, b) => a - b);
    const count = times.length;
    const lastTime = times[count - 1];
    const diffDays = Math.floor((today - lastTime) / DAY);
    const title = titleMap[vId] || '강의';
    const pdf = pdfMap[vId] || '';

    if (count === 1) {
      if (diffDays >= 5) targets.push({ title: `🚨 [5일차 복습] ${title}`, pdfUrl: pdf, videoId: vId });
    } else if (count === 2) {
      if (diffDays >= 12) targets.push({ title: `🔥 [12일차 복습] ${title}`, pdfUrl: pdf, videoId: vId });
    }
  }
  return targets;
}

// [최근 일반 인쇄] 인쇄기록 시트에서 그 학생(이름+등원번호)의 '일반' 인쇄만 최신순
//  (Apps Script 경로가 없을 때의 읽기 전용 대체. 운영은 doPost의 getRecentNormalPrints를 씁니다.)
async function getRecentNormalPrints(userName, studentId) {
  let data;
  try { data = await getSheet('인쇄기록'); } catch (e) { return { latest: null, items: [] }; }
  if (!data || data.length < 2) return { latest: null, items: [] };
  const wantName = stripWs(userName);
  const wantId = stripWs(studentId).replace(/^0+(?=\d)/, '');
  if (!wantName && !wantId) return { latest: null, items: [] };
  const out = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (String(cell(r, 5)).trim() !== '일반') continue;
    if (wantName && stripWs(cell(r, 1)) !== wantName) continue;
    const sid = stripWs(cell(r, 2)).replace(/^0+(?=\d)/, '');
    if (wantId && sid !== wantId) continue;
    const rawDate = String(cell(r, 0)).trim();
    let ts = 0;
    const m = rawDate.match(/^(\d{4})[.\-\/]\s*(\d{1,2})[.\-\/]\s*(\d{1,2})(?:[ T]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
    if (m) ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0));
    out.push({ ts, row: i + 1, date: rawDate, title: cell(r, 3), videoId: cell(r, 4) });
  }
  out.sort((a, b) => (b.ts - a.ts) || (b.row - a.row));
  const items = out.slice(0, 10).map((x) => ({ date: x.date, title: x.title, videoId: x.videoId }));
  return { latest: items.length ? items[0] : null, items };
}

// =====================================================================
// 함수 표
// =====================================================================
const READ_FNS = ['tryLogin', 'getGroupedVideoList', 'getStatsData', 'getReviewTargets', 'getRecentWatched', 'getRecentNormalPrints'];
const WRITE_FNS = ['markAsWatched', 'requestPrintToFolder', 'requestQuestionToPC', 'setReviewCompletelySolved'];

const LEGACY_READ = { tryLogin, getGroupedVideoList, getStatsData, getReviewTargets, getRecentWatched, getRecentNormalPrints };

// 같은 인자로 짧은 시간 안에 다시 부르면 Apps Script 를 다시 부르지 않습니다.
const resultCache = new Map();

async function runRead(fn, args) {
  const key = fn + '\u0000' + JSON.stringify(args);
  const hit = resultCache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < RESULT_TTL_MS) return hit.value;

  let value;
  if (USE_APPS) {
    value = await callApps(fn, args);
    // 운영 화면과 같은 카드 순서로 보여주기 위해 단원 키를 해시 버킷 순서로 재배열
    if (fn === 'getGroupedVideoList' && value && typeof value === 'object' && !Array.isArray(value)) {
      value = javaHashMapOrder(value);
    }
  } else {
    value = await LEGACY_READ[fn](...args);
  }
  resultCache.set(key, { at: now, value });
  return value;
}

async function runWrite(fn, args) {
  if (!USE_APPS) {
    // 예전 프리뷰처럼 '저장된 척' 하지 않습니다. 설정이 없으면 실패로 알립니다.
    throw new Error('쓰기 입구가 설정되지 않았습니다(VIDEO_APPS_URL·VIDEO_APPS_KEY).');
  }
  // 응답이 늦어도 화면이 막히지 않도록 짧은 상한으로 먼저 JSON을 돌려줍니다(위 주석 참고).
  // 실패해도 화면은 행을 정리하고 안내만 남기므로, 사용자가 같은 버튼을 다시 누를 수 있습니다.
  return callApps(fn, args);
}

// =====================================================================
// HTTP 핸들러
// =====================================================================
function readBody(req) {
  return new Promise((resolve, reject) => {
    if (req.body !== undefined && req.body !== null) {
      if (typeof req.body === 'object') return resolve(req.body);
      try { return resolve(JSON.parse(req.body)); } catch (e) { return reject(new Error('JSON 본문 아님')); }
    }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(new Error('JSON 본문 아님')); } });
    req.on('error', reject);
  });
}

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');

  const send = (code, obj) => { res.statusCode = code; res.end(JSON.stringify(obj)); };

  if (req.method !== 'POST') return send(405, { ok: false, error: 'POST 만 허용됩니다.' });

  let body;
  try { body = await readBody(req); }
  catch (e) { return send(400, { ok: false, error: '요청 본문을 읽을 수 없습니다.' }); }

  const fn = body && body.fn;
  const args = Array.isArray(body && body.args) ? body.args : [];

  if (typeof fn !== 'string' || !fn) return send(400, { ok: false, error: 'fn 이 없습니다.' });
  const isRead = READ_FNS.indexOf(fn) >= 0;
  const isWrite = WRITE_FNS.indexOf(fn) >= 0;
  if (!isRead && !isWrite) return send(400, { ok: false, error: `알 수 없는 함수: ${fn}` });

  try {
    if (isWrite) {
      const result = await runWrite(fn, args);
      return send(200, { ok: true, saved: true, result });
    }
    const result = await runRead(fn, args);
    return send(200, { ok: true, result });
  } catch (e) {
    return send(200, { ok: false, error: (e && e.message) ? e.message : String(e) });
  }
};

// 로컬 검증용 내부 노출
module.exports._internals = { parseCsv, kstDayStart, getSheet, videoIdOf, javaHashMapOrder, USE_APPS };
