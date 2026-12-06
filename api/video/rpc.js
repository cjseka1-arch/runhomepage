// =====================================================================
//  런수학학원 동영상 강의실 — Vercel 프리뷰용 RPC 프록시
//  경로: /api/video/rpc
//
//  하는 일: 화면(video/index.html)이 부르던 google.script.run 함수를
//          같은 이름·같은 반환 모양으로 대신 실행합니다.
//
//  데이터 출처: Apps Script `동영상웹스크립트`가 쓰는 것과 **같은 스프레드시트**
//  (12DaiejaRu03UV5amGV2CY-prOH8svb2r1hd1F_ibxzE)의 gviz CSV 내보내기.
//  Apps Script 웹앱은 doGet만 있고 doPost가 없어서 서버사이드에서 함수를
//  호출할 수 없습니다(POST → "Script function not found: doPost").
//  그래서 읽기는 시트에서 직접 읽고, 로직은 Code.gs와 1:1로 옮겼습니다.
//  쓰기(시청완료/인쇄/질문/완전해결)는 프리뷰에서 저장되지 않습니다.
// =====================================================================
'use strict';

const DB_ID = process.env.VIDEO_DB_ID || '12DaiejaRu03UV5amGV2CY-prOH8svb2r1hd1F_ibxzE';
const GVIZ = (sheet) =>
  `https://docs.google.com/spreadsheets/d/${DB_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheet)}`;

const SHEET_TTL_MS = 60 * 1000;            // 시트 캐시 60초 (같은 인스턴스 안에서)
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;  // 한국 시간 고정 (서버 TZ와 무관하게)

// ---------------------------------------------------------------------
// CSV (따옴표·줄바꿈 처리)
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
// 시트 읽기 (캐시)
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
// Code.gs 이식 (함수 이름·인자·반환 모양 동일)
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
//  같은 순서로 보여야 화면이 글자 그대로 같아지므로 여기서 동일하게 정렬합니다.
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

// =====================================================================
// 쓰기 — 프리뷰에서는 저장하지 않습니다 (doPost 승인 후 연결)
// =====================================================================
const WRITE_FNS = {
  markAsWatched: async () => ({ success: true }),
  requestPrintToFolder: async () => ({ success: true }),
  requestQuestionToPC: async () => ({ success: true }),
  setReviewCompletelySolved: async () => ({ success: true })
};

const READ_FNS = { tryLogin, getGroupedVideoList, getStatsData, getReviewTargets };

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
  if (!READ_FNS[fn] && !WRITE_FNS[fn]) return send(400, { ok: false, error: `알 수 없는 함수: ${fn}` });

  try {
    if (WRITE_FNS[fn]) {
      const result = await WRITE_FNS[fn](...args);
      return send(200, { ok: true, preview: true, saved: false, result });
    }
    const result = await READ_FNS[fn](...args);
    return send(200, { ok: true, result });
  } catch (e) {
    return send(200, { ok: false, error: (e && e.message) ? e.message : String(e) });
  }
};

// 로컬 검증용 내부 노출
module.exports._internals = { parseCsv, kstDayStart, getSheet, videoIdOf };
