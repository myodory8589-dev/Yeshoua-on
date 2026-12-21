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

const adapters = { virtual: virtualAdapter, http: httpAdapter };
const current = () => adapters[db.get().config.legacyMode] || virtualAdapter;

module.exports = {
  apps: () => db.get().legacyMeta,
  list: (app, q) => current().list(app, q),
  get: (app, id) => current().get(app, id),
  mode: () => db.get().config.legacyMode,
};
