'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadGas } = require('./gas-harness');

const okJson = (obj) => ({ code: 200, text: JSON.stringify(obj) });
const portalOk = (item) => okJson({ response: { header: { resultCode: '00', resultMsg: 'NORMAL SERVICE.' }, body: { totalCount: 1, items: { item } } } });

// _sources 시트의 2행 이후를 지정한 소스로 교체한다.
function setSources(g, rows) {
  const sh = g.sheets._sources;
  sh.data.length = 1;
  rows.forEach((r) => sh.data.push(r));
}
const realSource = (extra = {}) => {
  const s = { enabled: 'TRUE', app: 'facility', url: 'https://example.test/api', params: 'pageNo=1&_type=json', itemsPath: 'response.body.items.item', id: 'id', title: 'name', status: '', owner: 'org', date: 'd', ...extra };
  return [s.enabled, s.app, s.url, s.params, s.itemsPath, s.id, s.title, s.status, s.owner, s.date];
};

test('초기 설정: 시트 6개 + 가상 데이터 + 토큰 생성, 다시 실행해도 중복 없음', () => {
  const g = loadGas();
  g.ctx.setup();
  for (const k of ['support', 'bizplan', 'official', 'hr', 'vehicle', 'facility', '_sources', '_log']) assert.ok(g.sheets[k], k);
  assert.ok(g.props.API_TOKEN && g.props.API_TOKEN.length >= 32);
  const before = g.sheets.support.getLastRow();
  const token = g.props.API_TOKEN;
  g.ctx.setup();
  assert.strictEqual(g.sheets.support.getLastRow(), before);
  assert.strictEqual(g.props.API_TOKEN, token); // 토큰은 재설정에서 바뀌지 않는다
});

test('웹앱: 토큰 없음/틀림은 거부, 설정 전에는 열리지 않는다', () => {
  const g = loadGas();
  assert.strictEqual(g.get({ app: 'support', token: 'x' }).status, 500); // setup 전: 토큰 미설정이면 닫힌 상태
  g.ctx.setup();
  assert.strictEqual(g.get({ app: 'support' }).status, 401);
  assert.strictEqual(g.get({ app: 'support', token: 'wrong' }).status, 401);
  assert.strictEqual(g.get({ action: 'health', token: g.props.API_TOKEN }).ok, true);
});

test('웹앱: 목록·검색·단건 조회·없는 앱/레코드', () => {
  const g = loadGas();
  g.ctx.setup();
  const token = g.props.API_TOKEN;
  const list = g.get({ app: 'support', token });
  assert.strictEqual(list.ok, true);
  assert.strictEqual(list.total, 3 + 0); // 가상 3건 (동기화 전)
  assert.deepStrictEqual(Object.keys(list.items[0]), ['id', 'title', 'status', 'owner', 'date', 'fields']);
  assert.strictEqual(list.items[0].fields.서비스, '직업재활'); // fields 는 JSON 객체로 풀려서 나온다
  assert.strictEqual(g.get({ app: 'support', q: '재수립', token }).total, 1);
  assert.strictEqual(g.get({ app: 'support', id: 'V-SP-002', token }).item.status, '완료');
  assert.strictEqual(g.get({ app: 'support', id: 'NOPE', token }).status, 404);
  assert.strictEqual(g.get({ app: 'nope', token }).status, 404);
});

test('동기화(가상 소스): 인증키 없이 변환·저장, 반복 실행해도 중복 없고 직접 입력한 행은 유지', () => {
  const g = loadGas();
  g.ctx.setup();
  const token = g.props.API_TOKEN;
  const r1 = g.ctx.syncAll();
  assert.strictEqual(r1.length, 1); // 가상 소스 1개만 enabled
  assert.deepStrictEqual([r1[0].ok, r1[0].fetched, r1[0].added, r1[0].updated], [true, 3, 3, 0]);
  const r2 = g.ctx.syncAll();
  assert.deepStrictEqual([r2[0].added, r2[0].updated], [0, 3]);

  const all = g.get({ app: 'support', token });
  assert.strictEqual(all.total, 6); // 가상 3 + 공공데이터 3
  const pd = g.get({ app: 'support', id: 'PD-WLF00001', token }).item;
  assert.strictEqual(pd.date, '2026-12-01'); // 20261201 → 2026-12-01
  assert.strictEqual(pd.status, '공개'); // 상태 필드 미지정이면 기본값
  assert.strictEqual(pd.fields.출처, '공공데이터포털');
  assert.strictEqual(pd.fields.servDgst, '가상 요약 1'); // 매핑되지 않은 필드는 fields 로
  assert.ok(g.get({ app: 'support', id: 'V-SP-001', token }).ok); // 직접 입력한 행 유지
});

test('동기화(실제 주소): 키는 환경값에서 붙고 이미 인코딩된 키는 그대로, 1건 객체 응답도 처리', () => {
  const g = loadGas();
  g.ctx.setup();
  g.props.DATA_GO_KR_KEY = 'AbC%2Bkey%3D%3D';
  setSources(g, [realSource()]);
  g.state.fetch = () => portalOk({ id: 'F1', name: '소방시설 점검', org: '가상 소방서', d: '20261220' });
  const r = g.ctx.syncAll();
  assert.strictEqual(r[0].ok, true);
  assert.strictEqual(r[0].fetched, 1);
  assert.strictEqual(g.state.fetchLog[0], 'https://example.test/api?pageNo=1&_type=json&serviceKey=AbC%2Bkey%3D%3D');
  assert.strictEqual(g.get({ app: 'facility', id: 'PD-F1', token: g.props.API_TOKEN }).item.owner, '가상 소방서');
});

test('동기화: 오류 코드·HTTP 오류·XML·http 주소는 실패로 기록하고, 로그와 결과에 키가 새지 않는다', () => {
  const g = loadGas();
  g.ctx.setup();
  g.props.DATA_GO_KR_KEY = 'TOPSECRETKEY';
  const run = (src, resp) => { setSources(g, [src]); g.state.fetch = () => resp; return g.ctx.syncAll()[0]; };

  const a = run(realSource(), okJson({ response: { header: { resultCode: '30', resultMsg: 'SERVICE KEY IS NOT REGISTERED ERROR.' } } }));
  assert.strictEqual(a.ok, false); assert.match(a.error, /30/);

  const b = run(realSource(), { code: 401, text: 'bad key=TOPSECRETKEY' });
  assert.strictEqual(b.ok, false); assert.match(b.error, /HTTP 401/);
  assert.ok(!b.error.includes('TOPSECRETKEY'));

  const c = run(realSource(), { code: 200, text: '<response></response>' });
  assert.match(c.error, /_type=json/);

  g.state.fetchLog.length = 0;
  const d = run(realSource({ url: 'http://example.test/api' }), okJson({}));
  assert.match(d.error, /https/);
  assert.strictEqual(g.state.fetchLog.length, 0); // http 는 호출 자체를 하지 않는다

  const e = run(realSource({ app: 'nope' }), okJson({}));
  assert.match(e.error, /알 수 없는 앱/);

  const logs = JSON.stringify(g.sheets._log.data);
  assert.ok(!logs.includes('TOPSECRETKEY'));
  assert.ok(logs.includes('error'));
});

test('보안: 외부 값이 수식으로 해석되지 않도록 막고, 중복·id 없는 항목은 건너뜀', () => {
  const g = loadGas();
  g.ctx.setup();
  setSources(g, [realSource()]);
  g.state.fetch = () => portalOk([
    { id: 'X1', name: '=HYPERLINK("http://evil.test","클릭")', org: '+cmd', d: '20261201' },
    { id: 'X1', name: '중복 id', org: 'o', d: '20261201' }, // 같은 id 는 건너뜀
    { name: 'id 없음', org: 'o', d: '20261201' }, // id 없으면 건너뜀
  ]);
  const r = g.ctx.syncAll()[0];
  assert.deepStrictEqual([r.fetched, r.skipped], [1, 2]);
  const item = g.get({ app: 'facility', id: 'PD-X1', token: g.props.API_TOKEN }).item;
  assert.ok(!/^[=+\-@]/.test(item.title)); // 수식 시작 문자 앞에 공백이 붙는다
  assert.ok(item.title.includes('HYPERLINK')); // 내용은 보존
  assert.ok(!/^[=+\-@]/.test(item.owner));
});

test('자동 동기화 트리거: 여러 번 켜도 하나만 유지', () => {
  const g = loadGas();
  g.ctx.setup();
  g.ctx.enableDailySync(); g.ctx.enableDailySync();
  assert.strictEqual(g.state.triggers.length, 1);
  assert.strictEqual(g.state.triggers[0].getHandlerFunction(), 'syncAll');
});
