'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createServer } = require('../src/server');
const db = require('../src/db');

let server, base;
test.before(async () => {
  db.reset();
  server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => { db.reset(); server.close(); });

const call = async (uid, method, path, body) => {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'x-user-id': uid }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
};

test('인증 없이 접근하면 401', async () => {
  assert.strictEqual((await call('', 'GET', '/dashboard')).status, 401);
});

test('기안 → 상신 → 순차 승인 → 완료 + 이력', async () => {
  const c = await call('u1', 'POST', '/documents', { title: '테스트 기안', body: '본문', line: ['u2', 'u3'], submit: true, linked: { app: 'support', id: 'SP-001' } });
  assert.strictEqual(c.status, 201);
  assert.strictEqual(c.data.status, 'pending');
  const id = c.data.id;

  // 순서가 아닌 결재자는 처리 불가
  assert.strictEqual((await call('u3', 'POST', `/documents/${id}/approve`, {})).status, 403);
  assert.strictEqual((await call('u2', 'POST', `/documents/${id}/approve`, { comment: 'ok' })).data.status, 'pending');
  const done = await call('u3', 'POST', `/documents/${id}/approve`, {});
  assert.strictEqual(done.data.status, 'approved');
  assert.deepStrictEqual(done.data.history.map((h) => h.action), ['create', 'submit', 'approve', 'approve']);
});

test('반려는 사유 필수, 반려 후 재상신 가능', async () => {
  const id = (await call('u1', 'POST', '/documents', { title: '반려 테스트', line: ['u2'], submit: true })).data.id;
  assert.strictEqual((await call('u2', 'POST', `/documents/${id}/reject`, {})).status, 400);
  assert.strictEqual((await call('u2', 'POST', `/documents/${id}/reject`, { comment: '보완 필요' })).data.status, 'rejected');
  assert.strictEqual((await call('u1', 'POST', `/documents/${id}/submit`)).data.status, 'pending');
});

test('이미 승인된 단계가 있으면 회수 불가, 없으면 회수 가능', async () => {
  const a = (await call('u1', 'POST', '/documents', { title: '회수1', line: ['u2', 'u3'], submit: true })).data.id;
  assert.strictEqual((await call('u1', 'POST', `/documents/${a}/withdraw`)).data.status, 'withdrawn');
  const b = (await call('u1', 'POST', '/documents', { title: '회수2', line: ['u2', 'u3'], submit: true })).data.id;
  await call('u2', 'POST', `/documents/${b}/approve`, {});
  assert.strictEqual((await call('u1', 'POST', `/documents/${b}/withdraw`)).status, 409);
});

test('결재선 검증: 본인/권한 없는 사용자/빈 결재선 거부', async () => {
  assert.strictEqual((await call('u1', 'POST', '/documents', { title: 'x', line: ['u1'] })).status, 400);
  assert.strictEqual((await call('u1', 'POST', '/documents', { title: 'x', line: ['u5'] })).status, 400);
  assert.strictEqual((await call('u1', 'POST', '/documents', { title: 'x', line: [] })).status, 400);
});

test('임시저장 문서는 다른 사람이 열람할 수 없다', async () => {
  const id = (await call('u1', 'POST', '/documents', { title: '비공개 초안', line: ['u2'] })).data.id;
  assert.strictEqual((await call('u3', 'GET', `/documents/${id}`)).status, 403);
  assert.strictEqual((await call('u1', 'GET', `/documents/${id}`)).status, 200);
});

test('권한: 직원은 인사관리 앱 접근 불가, 팀장은 가능', async () => {
  assert.strictEqual((await call('u1', 'GET', '/legacy/hr')).status, 403);
  const r = await call('u2', 'GET', '/legacy/hr');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.source, 'virtual');
});

test('공통 API: 검색과 단건 조회', async () => {
  const list = await call('u2', 'GET', '/legacy/facility?q=누수');
  assert.strictEqual(list.data.total, 1);
  assert.strictEqual((await call('u2', 'GET', '/legacy/facility/FC-77')).data.item.id, 'FC-77');
  assert.strictEqual((await call('u2', 'GET', '/legacy/facility/NOPE')).status, 404);
  assert.strictEqual((await call('u2', 'GET', '/legacy/unknown')).status, 404);
});

test('권한관리: 관리자만 변경 가능, 변경이 즉시 반영', async () => {
  assert.strictEqual((await call('u2', 'PUT', '/users/u1/role', { role: 'lead' })).status, 403);
  assert.strictEqual((await call('u4', 'PUT', '/users/u1/role', { role: 'lead' })).status, 200);
  assert.strictEqual((await call('u1', 'GET', '/legacy/hr')).status, 200);
  assert.strictEqual((await call('u4', 'PUT', '/users/u4/role', { role: 'staff' })).status, 400);
  // 관리자 역할에서 권한관리 권한 제거 방지
  assert.strictEqual((await call('u4', 'PUT', '/roles/admin', { perms: ['doc.read.all'] })).status, 400);
});

test('대시보드 집계', async () => {
  db.reset();
  const d = (await call('u2', 'GET', '/dashboard')).data;
  assert.strictEqual(d.stats.waitingForMe, 1); // DOC-0003
  assert.ok(d.apps.length === 6);
});

// ---- 외부 API 연결 테스트 (공공데이터포털 응답 형식을 흉내 낸 가짜 서버)
test('연결 테스트: 공공데이터포털 형식 성공/오류/권한/키 보호', async () => {
  const seen = [];
  const fake = require('node:http').createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    seen.push(u.search);
    res.setHeader('Content-Type', 'application/json');
    if (u.pathname === '/ok') {
      return res.end(JSON.stringify({ response: { header: { resultCode: '00', resultMsg: 'NORMAL SERVICE.' }, body: { totalCount: 1, items: { item: { servId: 'W1', servNm: '복지서비스', lastModYmd: '20261201' } } } } }));
    }
    if (u.pathname === '/bad') {
      return res.end(JSON.stringify({ response: { header: { resultCode: '30', resultMsg: 'SERVICE KEY IS NOT REGISTERED ERROR.' } } }));
    }
    if (u.pathname === '/xml') { res.setHeader('Content-Type', 'text/xml'); return res.end('<response></response>'); }
    res.statusCode = 500; res.end('{}');
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const b = `http://127.0.0.1:${fake.address().port}`;
  process.env.TEST_FAKE_KEY = 'SECRET%2Bkey';
  try {
    const ok = (await call('u4', 'POST', '/legacy/test', { url: `${b}/ok`, params: 'pageNo=1&_type=json', keyEnv: 'TEST_FAKE_KEY', map: { id: 'servId', title: 'servNm', date: 'lastModYmd' } })).data;
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.sampleMapped.title, '복지서비스'); // 1건이 객체로 와도 배열로 처리
    assert.strictEqual(ok.sampleMapped.id, 'W1');
    assert.ok(seen[0].includes('serviceKey=SECRET%2Bkey')); // 이미 인코딩된 키는 이중 인코딩하지 않음
    assert.ok(!JSON.stringify(ok).includes('SECRET')); // 응답에 키가 노출되지 않음

    const bad = (await call('u4', 'POST', '/legacy/test', { url: `${b}/bad` })).data;
    assert.strictEqual(bad.ok, false); // HTTP 200 이어도 resultCode 오류면 실패
    assert.ok(bad.steps.some((s) => s.name === '결과 코드' && !s.ok));

    const xml = (await call('u4', 'POST', '/legacy/test', { url: `${b}/xml` })).data;
    assert.strictEqual(xml.ok, false);
    assert.ok(xml.steps.some((s) => /_type=json/.test(s.detail)));

    assert.strictEqual((await call('u4', 'POST', '/legacy/test', { url: `${b}/ok`, keyEnv: 'NOT_SET_VAR' })).data.ok, false);
    assert.strictEqual((await call('u4', 'POST', '/legacy/test', { url: 'ftp://x' })).data.ok, false);
    assert.strictEqual((await call('u1', 'POST', '/legacy/test', { url: `${b}/ok` })).status, 403); // 관리자만
  } finally { delete process.env.TEST_FAKE_KEY; fake.close(); }
});

// ---- 전체 경로: Node 앱 → http 어댑터(query 방식) → Apps Script 웹앱(Code.gs, 로컬 모의 실행) → 시트(가상 데이터)
test('Apps Script 연계 서버 연동: 가상 데이터와 공공데이터 가상 소스가 공통 API로 조회된다', async () => {
  const { loadGas } = require('./gas-harness');
  const g = loadGas();
  g.ctx.setup();
  g.ctx.syncAll(); // 가상 공공데이터 소스 → support 시트

  // 웹앱 흉내: 쿼리스트링을 doGet 의 e.parameter 로 넘긴다
  const bridge = require('node:http').createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const out = g.ctx.doGet({ parameter: Object.fromEntries(u.searchParams) });
    res.setHeader('Content-Type', 'application/json'); res.end(out.text);
  });
  await new Promise((r) => bridge.listen(0, '127.0.0.1', r));
  const saved = { m: process.env.LEGACY_MODE, b: process.env.LEGACY_BASE_URL, s: process.env.LEGACY_STYLE, t: process.env.LEGACY_TOKEN };
  try {
    process.env.LEGACY_MODE = 'http';
    process.env.LEGACY_BASE_URL = `http://127.0.0.1:${bridge.address().port}/exec`;
    process.env.LEGACY_STYLE = 'query';
    process.env.LEGACY_TOKEN = g.props.API_TOKEN;

    const meta = (await call('u1', 'GET', '/legacy')).data;
    assert.strictEqual(meta.mode, 'http');

    const list = (await call('u1', 'GET', '/legacy/support')).data;
    assert.strictEqual(list.source, 'http');
    assert.strictEqual(list.total, 6); // 가상 3 + 공공데이터(가상 소스) 3
    assert.ok(list.items.some((i) => i.id === 'PD-WLF00001' && i.date === '2026-12-01'));

    assert.strictEqual((await call('u1', 'GET', '/legacy/support?q=재수립')).data.total, 1);
    assert.strictEqual((await call('u1', 'GET', '/legacy/support/V-SP-002')).data.item.status, '완료');
    assert.strictEqual((await call('u1', 'GET', '/legacy/support/NOPE')).status, 404);
    assert.strictEqual((await call('u1', 'GET', '/legacy/hr')).status, 403); // 이쪽 권한 검사는 그대로 적용

    // 토큰이 틀리면 오류로 처리되고, 오류 메시지에 토큰이 담기지 않는다
    process.env.LEGACY_TOKEN = 'wrong-token';
    const bad = await call('u1', 'GET', '/legacy/support');
    assert.strictEqual(bad.status, 502);
    assert.ok(!JSON.stringify(bad.data).includes('wrong-token'));
  } finally {
    for (const [k, v] of [['LEGACY_MODE', saved.m], ['LEGACY_BASE_URL', saved.b], ['LEGACY_STYLE', saved.s], ['LEGACY_TOKEN', saved.t]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    bridge.close();
  }
});
