/**
 * 예수와주간보호센터 공공데이터 연계 서버 (Google Apps Script)
 *
 *   공공데이터포털(data.go.kr) → [이 스크립트: 호출·변환] → Google Sheets(가상 DB) → 웹앱(공통 API) → Yeshoua-on 시스템
 *
 * - 시트 탭 하나가 기존 앱 하나입니다. (support, bizplan, official, hr, vehicle, facility)
 * - 공공데이터에서 가져온 행은 id 가 "PD-" 로 시작하고, 동기화할 때만 갱신됩니다.
 *   직접 입력한 행(가상 데이터 등)은 동기화가 건드리지 않습니다.
 * - 인증키(DATA_GO_KR_KEY)와 웹앱 토큰(API_TOKEN)은 시트가 아니라 "스크립트 속성"에만 저장합니다.
 * - 웹앱은 읽기 전용입니다. (doGet 만 있음)
 *
 * 설치와 사용 방법은 README.md 를 보세요.
 */

const APPS = {
  support: '개인별지원',
  bizplan: '사업계획서',
  official: '공문관리',
  hr: '인사관리',
  vehicle: '차량관리',
  facility: '시설관리',
};
const HEADERS = ['id', 'title', 'status', 'owner', 'date', 'fields'];
const SOURCE_HEADERS = ['enabled', 'app', 'url', 'params', 'itemsPath', 'idField', 'titleField', 'statusField', 'ownerField', 'dateField'];
const LOG_HEADERS = ['time', 'kind', 'message'];
const SHEET_SOURCES = '_sources';
const SHEET_LOG = '_log';
const PUBLIC_PREFIX = 'PD-';
const MAX_ITEMS = 500;

// ============================================================
// 메뉴 / 초기 설정
// ============================================================

function onOpen() {
  SpreadsheetApp.getUi().createMenu('예수와 연계')
    .addItem('1. 초기 설정 (시트 + 가상 데이터)', 'setup')
    .addItem('2. 공공데이터 지금 동기화', 'syncFromMenu')
    .addItem('3. 매일 새벽 자동 동기화 켜기', 'enableDailySync')
    .addToUi();
}

/** 시트 6개 + _sources + _log 를 만들고 가상 데이터를 채웁니다. 여러 번 실행해도 안전합니다. */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(APPS).forEach(function (key) {
    const sh = ensureSheet_(ss, key, HEADERS);
    if (sh.getLastRow() <= 1) writeRows_(sh, 2, virtualRows_(key));
  });
  const src = ensureSheet_(ss, SHEET_SOURCES, SOURCE_HEADERS);
  if (src.getLastRow() <= 1) writeRows_(src, 2, defaultSources_());
  ensureSheet_(ss, SHEET_LOG, LOG_HEADERS);

  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('API_TOKEN')) {
    props.setProperty('API_TOKEN', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  }
  log_('setup', '초기 설정 완료');
  return '초기 설정 완료';
}

/** 스크립트 편집기에서 직접 실행해 실행 로그에서 토큰을 확인합니다. (메뉴에는 넣지 않음: 시트 편집자에게 노출되지 않게) */
function printToken() {
  Logger.log('API_TOKEN = ' + (PropertiesService.getScriptProperties().getProperty('API_TOKEN') || '(없음: 먼저 setup 실행)'));
}

function enableDailySync() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'syncAll') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('syncAll').timeBased().everyDays(1).atHour(5).create();
  log_('setup', '매일 05시 자동 동기화를 켰습니다.');
}

function syncFromMenu() {
  const results = syncAll();
  const lines = results.length
    ? results.map(function (r) {
      return (r.ok ? '✅ ' : '❌ ') + '[' + r.row + '행 ' + r.app + '] ' +
        (r.ok ? '가져옴 ' + r.fetched + ' · 추가 ' + r.added + ' · 갱신 ' + r.updated + (r.skipped ? ' · 건너뜀 ' + r.skipped : '') : r.error);
    })
    : ['동기화할 소스가 없습니다. _sources 시트에서 enabled 를 TRUE 로 바꾸세요.'];
  SpreadsheetApp.getUi().alert('동기화 결과', lines.join('\n'), SpreadsheetApp.getUi().ButtonSet.OK);
}

// ============================================================
// 공공데이터 동기화
// ============================================================

/** _sources 시트에서 enabled 인 소스를 모두 호출해 해당 앱 시트에 저장합니다. 시간 트리거가 이 함수를 부릅니다. */
function syncAll() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return syncAll_(); } finally { lock.releaseLock(); }
}

function syncAll_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const srcSheet = ss.getSheetByName(SHEET_SOURCES);
  if (!srcSheet) throw new Error('먼저 메뉴에서 "초기 설정"을 실행하세요.');
  const key = PropertiesService.getScriptProperties().getProperty('DATA_GO_KR_KEY') || '';
  const results = [];
  readSources_(srcSheet).forEach(function (src) {
    if (!src.enabled) return;
    try {
      if (!APPS[src.app]) throw new Error('알 수 없는 앱 이름: ' + src.app + ' (' + Object.keys(APPS).join(', ') + ')');
      const got = fetchSource_(src, key);
      const r = upsertPublic_(ss.getSheetByName(src.app), got.items);
      results.push({ row: src.row, app: src.app, ok: true, fetched: got.items.length, added: r.added, updated: r.updated, skipped: got.skipped });
      log_('sync', src.app + ' 가져옴 ' + got.items.length + ' / 추가 ' + r.added + ' / 갱신 ' + r.updated);
    } catch (e) {
      const msg = mask_(String(e && e.message || e), key);
      results.push({ row: src.row, app: src.app, ok: false, error: msg });
      log_('error', src.app + ' ' + msg);
    }
  });
  return results;
}

function readSources_(sh) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, SOURCE_HEADERS.length).getValues().map(function (r, i) {
    const o = { row: i + 2 };
    SOURCE_HEADERS.forEach(function (h, j) { o[h] = str_(r[j]).trim(); });
    o.enabled = ['true', 'y', 'yes', '예'].indexOf(o.enabled.toLowerCase()) >= 0;
    return o;
  }).filter(function (o) { return o.url; });
}

/** 한 소스를 호출해 공통 형태 레코드 배열로 바꿉니다. */
function fetchSource_(src, key) {
  const json = src.url.indexOf('virtual:') === 0 ? virtualPublicResponse_(src.url.slice(8)) : callPublicApi_(src, key);

  const h = pathGet_(json, 'response.header') || json.header;
  if (h && h.resultCode !== undefined && ['00', '0', '0000', 'INFO-000'].indexOf(String(h.resultCode)) < 0) {
    throw new Error('공공데이터 오류 ' + h.resultCode + ' ' + (h.resultMsg || ''));
  }
  let list = pathGet_(json, src.itemsPath || 'response.body.items.item');
  if (list && !Array.isArray(list) && typeof list === 'object') list = [list]; // 1건이면 객체로 온다
  if (!Array.isArray(list)) throw new Error("'" + (src.itemsPath || 'response.body.items.item') + "' 경로에서 목록을 찾지 못했습니다. 최상위 키: " + Object.keys(json).join(', '));

  const items = []; const seen = Object.create(null); let skipped = 0;
  list.slice(0, MAX_ITEMS).forEach(function (raw) {
    const it = mapItem_(raw, src);
    if (!it || seen[it.id]) { skipped++; return; }
    seen[it.id] = 1; items.push(it);
  });
  return { items: items, skipped: skipped };
}

function callPublicApi_(src, key) {
  if (!/^https:\/\//i.test(src.url)) throw new Error('https:// 로 시작하는 주소만 사용할 수 있습니다. (키가 평문으로 전송되는 것을 막기 위함)');
  const parts = [];
  if (src.params) parts.push(src.params.replace(/^[?&]+/, ''));
  if (key) {
    const param = PropertiesService.getScriptProperties().getProperty('KEY_PARAM') || 'serviceKey';
    parts.push(encodeURIComponent(param) + '=' + (key.indexOf('%') >= 0 ? key : encodeURIComponent(key)));
  }
  const url = src.url + (parts.length ? (src.url.indexOf('?') < 0 ? '?' : '&') + parts.join('&') : '');
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, headers: { accept: 'application/json' } });
  const code = res.getResponseCode();
  const text = res.getContentText();
  if (code !== 200) throw new Error('HTTP ' + code + ' ' + text.slice(0, 120).replace(/\s+/g, ' '));
  try { return JSON.parse(text); } catch (e) {
    throw new Error(/^\s*</.test(text) ? 'XML 응답입니다. params 에 _type=json (또는 type=json) 을 넣어 보세요.' : 'JSON 이 아닌 응답입니다.');
  }
}

function mapItem_(raw, src) {
  if (!raw || typeof raw !== 'object') return null;
  const used = {};
  const pick = function (col, def) {
    const f = src[col];
    if (!f) return def;
    used[f] = 1;
    return raw[f] === null || raw[f] === undefined ? '' : String(raw[f]);
  };
  const rawId = pick('idField', '').trim();
  if (!rawId) return null;
  const item = {
    id: PUBLIC_PREFIX + rawId,
    title: pick('titleField', '') || rawId,
    status: pick('statusField', '') || '공개',
    owner: pick('ownerField', '') || '공공데이터포털',
    date: normDate_(pick('dateField', '')),
    fields: {},
  };
  let n = 0;
  Object.keys(raw).forEach(function (k) {
    const v = raw[k];
    if (used[k] || n >= 15 || v === null || v === undefined || typeof v === 'object') return;
    item.fields[k] = String(v).slice(0, 200); n++;
  });
  item.fields['출처'] = '공공데이터포털';
  return item;
}

/** 공공데이터 행만 추가/갱신합니다. (PD- 로 시작하는 id) 직접 입력한 행은 건드리지 않습니다. */
function upsertPublic_(sh, items) {
  const last = sh.getLastRow();
  const rowOf = Object.create(null);
  if (last >= 2) sh.getRange(2, 1, last - 1, 1).getValues().forEach(function (r, i) { rowOf[str_(r[0])] = i + 2; });
  let added = 0; let updated = 0; const fresh = [];
  items.forEach(function (it) {
    const row = [cell_(it.id), cell_(it.title), cell_(it.status), cell_(it.owner), cell_(it.date), JSON.stringify(it.fields)];
    if (rowOf[it.id]) { writeRows_(sh, rowOf[it.id], [row]); updated++; } else { fresh.push(row); added++; }
  });
  if (fresh.length) writeRows_(sh, sh.getLastRow() + 1, fresh);
  return { added: added, updated: updated };
}

// ============================================================
// 공통 API 웹앱 (읽기 전용)
//   GET ?action=health&token=...
//   GET ?app=support&q=검색어&token=...      → { ok, app, total, items }
//   GET ?app=support&id=SP-001&token=...     → { ok, app, item }
// ============================================================

function doGet(e) {
  const p = (e && e.parameter) || {};
  try {
    authorize_(p.token);
    if (p.action === 'health') return json_({ ok: true, apps: Object.keys(APPS), time: new Date().toISOString() });
    if (!p.app) return json_({ ok: true, apps: APPS });
    if (!APPS[p.app]) throw httpError_(404, '등록되지 않은 앱입니다.');
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(p.app);
    if (!sh) throw httpError_(500, '시트가 없습니다. 먼저 초기 설정을 실행하세요.');
    const all = readApp_(sh);
    if (p.id) {
      const item = all.filter(function (r) { return r.id === p.id; })[0];
      if (!item) throw httpError_(404, '레코드를 찾을 수 없습니다.');
      return json_({ ok: true, app: p.app, item: item });
    }
    const q = String(p.q || '').toLowerCase();
    const items = q ? all.filter(function (r) { return (r.id + ' ' + r.title + ' ' + r.status + ' ' + r.owner).toLowerCase().indexOf(q) >= 0; }) : all;
    return json_({ ok: true, app: p.app, total: items.length, items: items.slice(0, MAX_ITEMS) });
  } catch (err) {
    if (err && err.status) return json_({ ok: false, status: err.status, error: err.message });
    log_('error', 'doGet ' + String(err && err.message || err));
    return json_({ ok: false, status: 500, error: '서버 오류가 발생했습니다.' });
  }
}

function authorize_(token) {
  const expected = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
  if (!expected) throw httpError_(500, 'API_TOKEN 이 설정되지 않았습니다. 초기 설정을 실행하세요.');
  if (!token || !safeEqual_(String(token), expected)) throw httpError_(401, '인증에 실패했습니다.');
}

function readApp_(sh) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, HEADERS.length).getValues()
    .filter(function (r) { return str_(r[0]) !== ''; })
    .map(function (r) {
      let fields = {};
      try { fields = JSON.parse(str_(r[5]) || '{}'); } catch (e) { fields = {}; }
      return { id: str_(r[0]), title: str_(r[1]), status: str_(r[2]), owner: str_(r[3]), date: str_(r[4]), fields: fields };
    });
}

// ============================================================
// 도우미
// ============================================================

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function httpError_(status, message) { const e = new Error(message); e.status = status; return e; }

function safeEqual_(a, b) {
  let diff = a.length === b.length ? 0 : 1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function pathGet_(obj, path) {
  return String(path).split('.').reduce(function (o, k) { return o === null || o === undefined ? undefined : o[k]; }, obj);
}

function str_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd');
  return v === null || v === undefined ? '' : String(v);
}

/** 외부 값을 시트에 쓰기 전 정리: 수식으로 해석될 수 있는 시작 문자를 막고 길이를 제한합니다. */
function cell_(v) {
  let s = str_(v).slice(0, 500);
  if (/^[=+\-@\t\r]/.test(s)) s = ' ' + s;
  return s;
}

function normDate_(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{6})?$/.exec(String(s).trim());
  return m ? m[1] + '-' + m[2] + '-' + m[3] : String(s).trim();
}

function mask_(msg, key) {
  if (!key) return msg;
  return msg.split(key).join('***').split(encodeURIComponent(key)).join('***');
}

function ensureSheet_(ss, name, headers) {
  const sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

/** 값이 날짜 등으로 자동 변환되지 않도록 텍스트 서식으로 쓰고, 행이 모자라면 늘립니다. */
function writeRows_(sh, startRow, rows) {
  if (!rows.length) return;
  const need = startRow + rows.length - 1;
  if (sh.getMaxRows() < need) sh.insertRowsAfter(sh.getMaxRows(), need - sh.getMaxRows());
  const width = rows[0].length;
  const range = sh.getRange(startRow, 1, rows.length, width);
  range.setNumberFormat('@');
  range.setValues(rows);
}

function log_(kind, message) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_LOG);
  if (sh) sh.appendRow([new Date().toISOString(), kind, cell_(message)]);
}

// ============================================================
// 가상 데이터 (실제 이용자·직원 정보가 아닌 예시입니다)
// ============================================================

function virtualRows_(app) {
  const J = JSON.stringify;
  const rows = {
    support: [
      ['V-SP-001', '이용자 A 개인별지원계획(2026 하반기)', '진행중', '김직원', '2026-07-01', J({ 서비스: '직업재활', 목표: '주 3회 근로 참여' })],
      ['V-SP-002', '이용자 B 월간 서비스 제공기록', '완료', '김직원', '2026-11-30', J({ 서비스: '일상생활지원', 횟수: '22' })],
      ['V-SP-003', '이용자 C 지원계획 재수립', '검토대기', '정직원', '2026-12-10', J({ 사유: '상태 변화' })],
    ],
    bizplan: [
      ['V-BP-001', '2027년 사업계획서', '작성중', '박팀장', '2026-12-01', J({ 예산: '가상 1억원', 분기: '4개' })],
      ['V-BP-002', '2026년 사업결과 보고', '완료', '박팀장', '2026-02-15', J({ 달성률: '96%' })],
    ],
    official: [
      ['V-OF-001', '2026-0123 시설 점검 협조 요청', '접수', '행정팀', '2026-12-02', J({ 발신: '가상 구청' })],
      ['V-OF-002', '2026-0124 종사자 교육 안내', '시행', '행정팀', '2026-12-05', J({ 수신: '전 직원' })],
    ],
    hr: [
      ['V-HR-001', '종사자 연차 사용 현황', '집계', '이원장', '2026-12-01', J({ 대상: '가상 5명' })],
      ['V-HR-002', '직무교육 이수 현황', '집계', '이원장', '2026-11-20', J({ 이수율: '80%' })],
    ],
    vehicle: [
      ['V-VH-001', '송영 차량 1호 정기점검', '예정', '행정팀', '2026-12-18', J({ 차종: '승합', 주기: '6개월' })],
      ['V-VH-002', '송영 차량 2호 보험 갱신', '완료', '행정팀', '2026-10-30', J({ 보험: '종합' })],
    ],
    facility: [
      ['V-FC-001', '소방시설 자체점검', '예정', '행정팀', '2026-12-20', J({ 구역: '전체' })],
      ['V-FC-002', '프로그램실 냉난방기 수리', '진행중', '행정팀', '2026-12-11', J({ 위치: '2층' })],
    ],
  };
  return rows[app] || [];
}

function defaultSources_() {
  return [
    // 가상 소스: 인증키 없이 파이프라인(변환·저장)을 확인합니다. (data.go.kr 응답 형식을 흉내 낸 샘플)
    ['TRUE', 'support', 'virtual:welfare', '', 'response.body.items.item', 'servId', 'servNm', '', 'jurMnofNm', 'lastModYmd'],
    // 실제 소스 예시: 활용신청한 API 의 주소와 필드 이름으로 바꾸고 enabled 를 TRUE 로 바꾸세요.
    ['FALSE', 'support', 'https://apis.data.go.kr/기관코드/서비스명/오퍼레이션', 'pageNo=1&numOfRows=20&_type=json', 'response.body.items.item', 'ID필드', '제목필드', '', '기관필드', '일자필드'],
  ];
}

function virtualPublicResponse_(name) {
  if (name !== 'welfare') throw new Error('알 수 없는 가상 소스: ' + name);
  return {
    response: {
      header: { resultCode: '00', resultMsg: 'NORMAL SERVICE.' },
      body: {
        totalCount: 3,
        items: {
          item: [
            { servId: 'WLF00001', servNm: '(가상) 재가 돌봄 서비스 안내', jurMnofNm: '가상 부처', lastModYmd: '20261201', servDgst: '가상 요약 1' },
            { servId: 'WLF00002', servNm: '(가상) 활동지원 서비스 안내', jurMnofNm: '가상 부처', lastModYmd: '20261115', servDgst: '가상 요약 2' },
            { servId: 'WLF00003', servNm: '(가상) 주간보호 이용 지원', jurMnofNm: '가상 지자체', lastModYmd: '20261020', servDgst: '가상 요약 3' },
          ],
        },
      },
    },
  };
}
