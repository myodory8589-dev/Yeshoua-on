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
