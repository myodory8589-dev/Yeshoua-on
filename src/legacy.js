'use strict';
// 기존 기관 업무 앱 연동용 공통 API (어댑터 계층)
//
// 모든 기존 앱(개인별지원, 사업계획서, 공문관리, 인사관리, 차량관리, 시설관리)은
// 동일한 형태 { id, title, status, owner, date, fields } 로 정규화되어 조회된다.
//
//  - virtual : 가상 DB 데이터로 연결 테스트 (현재)
//  - http    : 기존 앱이 제공하는 REST 엔드포인트를 프록시 (추후 연결, 기존 앱은 변경하지 않음)
const db = require('./db');

const virtualAdapter = {
  async list(app, q) {
    const items = db.get().legacy[app] || [];
    if (!q) return items;
    const needle = q.toLowerCase();
    return items.filter((i) => `${i.id} ${i.title} ${i.status} ${i.owner}`.toLowerCase().includes(needle));
  },
  async get(app, id) {
    return (db.get().legacy[app] || []).find((i) => i.id === id) || null;
  },
};

// 추후 연결용: 기존 앱의 읽기 전용 엔드포인트를 호출하고 공통 형태로 변환한다.
// 각 앱의 응답 구조에 맞춰 mapRecord 만 수정하면 된다.
const httpAdapter = {
  mapRecord(r) {
    return { id: String(r.id), title: r.title || r.name || '', status: r.status || '', owner: r.owner || '', date: r.date || '', fields: r.fields || {} };
  },
  async list(app, q) {
    const base = db.get().config.legacyBaseUrl;
    if (!base) throw new Error('legacyBaseUrl 이 설정되지 않았습니다.');
    const res = await fetch(`${base}/${app}?q=${encodeURIComponent(q || '')}`);
    if (!res.ok) throw new Error(`기존 앱 응답 오류: ${res.status}`);
    return (await res.json()).map(this.mapRecord);
  },
  async get(app, id) {
    const base = db.get().config.legacyBaseUrl;
    if (!base) throw new Error('legacyBaseUrl 이 설정되지 않았습니다.');
    const res = await fetch(`${base}/${app}/${encodeURIComponent(id)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`기존 앱 응답 오류: ${res.status}`);
    return this.mapRecord(await res.json());
  },
};

// ---- 연결 테스트 (공공데이터포털 등 외부 REST API 확인용) ----
// 인증키는 화면에 입력하지 않고, 서버 환경변수 이름(keyEnv)으로만 지정한다.
const getPath = (obj, p) => (p ? p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj) : obj);
const maskKey = (s, key) => (key ? s.split(key).join('***').split(encodeURIComponent(key)).join('***') : s);

async function connectionTest(cfg) {
  const out = { ok: false, steps: [] };
  const step = (name, ok, detail) => out.steps.push({ name, ok, detail });

  let u;
  try {
    u = new URL(String(cfg.url || ''));
    if (!/^https?:$/.test(u.protocol)) throw new Error('http/https 만 허용됩니다.');
    step('주소 확인', true, `${u.origin}${u.pathname}`);
  } catch (e) {
    step('주소 확인', false, e.message === 'Invalid URL' ? '올바른 URL 이 아닙니다.' : e.message);
    return out;
  }

  // 추가 파라미터 (예: pageNo=1&numOfRows=5&_type=json)
  for (const [k, v] of new URLSearchParams(cfg.params || '')) u.searchParams.set(k, v);

  // 인증키: 환경변수에서 읽는다. 이미 인코딩된 키(%포함)는 다시 인코딩하지 않는다.
  let key = '';
  let rawKeyQuery = '';
  if (cfg.keyEnv) {
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(cfg.keyEnv)) { step('인증키', false, '환경변수 이름은 대문자/숫자/_ 만 사용할 수 있습니다.'); return out; }
    key = process.env[cfg.keyEnv] || '';
    if (!key) { step('인증키', false, `서버 환경변수 ${cfg.keyEnv} 가 설정되어 있지 않습니다.`); return out; }
    const param = cfg.keyParam || 'serviceKey';
    rawKeyQuery = `${encodeURIComponent(param)}=${key.includes('%') ? key : encodeURIComponent(key)}`;
    step('인증키', true, `환경변수 ${cfg.keyEnv} 사용 (값은 표시하지 않음)`);
  } else {
    step('인증키', true, '사용 안 함');
  }
  const target = u.toString() + (rawKeyQuery ? (u.search ? '&' : '?') + rawKeyQuery : '');

  const started = Date.now();
  let res, text;
  try {
    res = await fetch(target, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
    text = await res.text();
  } catch (e) {
    const timeout = e.name === 'TimeoutError' || e.name === 'AbortError';
    step('호출', false, timeout ? '8초 안에 응답이 없습니다.' : maskKey(`연결 실패: ${(e.cause && e.cause.code) || e.message}`, key));
    return out;
  }
  out.ms = Date.now() - started;
  out.status = res.status;
  step('호출', res.ok, `HTTP ${res.status} · ${out.ms}ms`);
  if (!res.ok) { out.preview = maskKey(text.slice(0, 200), key); return out; }

  let json;
  try { json = JSON.parse(text); }
  catch {
    step('JSON 해석', false, /^\s*</.test(text) ? 'XML 응답입니다. 추가 파라미터에 _type=json (또는 type=json) 을 넣어 보세요.' : 'JSON 이 아닌 응답입니다.');
    out.preview = maskKey(text.slice(0, 200), key);
    return out;
  }
  step('JSON 해석', true, '정상');

  // 공공데이터포털은 오류도 HTTP 200 으로 주는 경우가 많다. (resultCode 00/0000 = 정상)
  const h = getPath(json, 'response.header') || json.header;
  if (h && h.resultCode !== undefined) {
    const okCode = ['00', '0', '0000', 'INFO-000'].includes(String(h.resultCode));
    step('결과 코드', okCode, `${h.resultCode} ${h.resultMsg || ''}`.trim());
    if (!okCode) return out;
  }

  let items = getPath(json, cfg.itemsPath || 'response.body.items.item');
  if (items === undefined && cfg.itemsPath === undefined) items = getPath(json, 'response.body.items');
  if (items && !Array.isArray(items) && typeof items === 'object') items = [items]; // 1건이면 객체로 온다
  if (!Array.isArray(items)) {
    step('목록 찾기', false, `'${cfg.itemsPath || 'response.body.items.item'}' 경로에서 목록을 찾지 못했습니다. 최상위 키: ${Object.keys(json).join(', ')}`);
    return out;
  }
  step('목록 찾기', true, `${items.length}건`);

  const map = cfg.map || {};
  const pick = (r, f) => (map[f] ? r[map[f]] : undefined);
  const sample = items[0] && typeof items[0] === 'object' ? items[0] : null;
  out.fieldNames = sample ? Object.keys(sample) : [];
  out.sampleRaw = sample;
  out.sampleMapped = sample ? {
    id: String(pick(sample, 'id') ?? sample.id ?? ''),
    title: String(pick(sample, 'title') ?? sample.title ?? sample.name ?? ''),
    status: String(pick(sample, 'status') ?? sample.status ?? ''),
    owner: String(pick(sample, 'owner') ?? sample.owner ?? ''),
    date: String(pick(sample, 'date') ?? sample.date ?? ''),
  } : null;
  out.total = getPath(json, 'response.body.totalCount') ?? items.length;
  out.ok = true;
  return out;
}

const adapters = { virtual: virtualAdapter, http: httpAdapter };
const current = () => adapters[db.get().config.legacyMode] || virtualAdapter;

module.exports = {
  apps: () => db.get().legacyMeta,
  list: (app, q) => current().list(app, q),
  get: (app, id) => current().get(app, id),
  mode: () => db.get().config.legacyMode,
  connectionTest,
};
