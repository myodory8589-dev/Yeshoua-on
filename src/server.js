'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const perm = require('./permissions');
const approval = require('./approval');
const legacy = require('./legacy');

const { HttpError } = approval;
const PUBLIC = path.join(__dirname, '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
};

const readBody = (req) => new Promise((resolve, reject) => {
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 1e6) { reject(new HttpError(413, '요청이 너무 큽니다.')); req.destroy(); } });
  req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new HttpError(400, '잘못된 JSON 입니다.')); } });
});

// 프로토타입 인증: x-user-id 헤더로 사용자 전환. (실제 도입 시 기관 SSO/세션으로 교체)
function authUser(req) {
  const id = req.headers['x-user-id'];
  const user = db.get().users.find((u) => u.id === id);
  if (!user) throw new HttpError(401, '사용자를 선택하세요.');
  return user;
}

function dashboard(user) {
  const docs = db.get().documents;
  const visible = docs.filter((d) => perm.canReadDoc(user, d));
  const waitingForMe = docs.filter((d) => { const s = approval.currentStep(d); return s && s.userId === user.id; });
  const mine = docs.filter((d) => d.authorId === user.id);
  const count = (arr, st) => arr.filter((d) => d.status === st).length;
  const apps = Object.entries(legacy.apps())
    .filter(([key]) => perm.canUseApp(user, key))
    .map(([key, meta]) => ({ key, ...meta, count: (db.get().legacy[key] || []).length }));
  return {
    waitingForMe: waitingForMe.map(approval.view),
    stats: {
      waitingForMe: waitingForMe.length,
      myDrafts: count(mine, 'draft'),
      myPending: count(mine, 'pending'),
      myApproved: count(mine, 'approved'),
      myRejected: count(mine, 'rejected'),
      visibleTotal: visible.length,
    },
    recent: visible.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5).map(approval.view),
    apps,
    legacyMode: legacy.mode(),
  };
}

// 기존 앱(연계 서버) 쪽 오류는 502 로 알린다. 메시지는 legacy.js 에서 주소·토큰을 뺀 것만 온다.
const upstream = (e) => { throw new HttpError(502, e.message); };

async function route(req, res, url) {
  const p = url.pathname;
  const m = req.method;

  if (p === '/api/users' && m === 'GET') return send(res, 200, db.get().users);

  const user = authUser(req);

  if (p === '/api/me' && m === 'GET') {
    const role = db.get().roles[user.role];
    return send(res, 200, { user, role: { key: user.role, ...role } });
  }
  if (p === '/api/dashboard' && m === 'GET') return send(res, 200, dashboard(user));

  // ---- 문서 / 전자결재
  if (p === '/api/documents' && m === 'GET') {
    const box = url.searchParams.get('box'); // mine | todo | all
    let docs = db.get().documents.filter((d) => perm.canReadDoc(user, d));
    if (box === 'mine') docs = db.get().documents.filter((d) => d.authorId === user.id);
    if (box === 'todo') docs = docs.filter((d) => { const s = approval.currentStep(d); return s && s.userId === user.id; });
    docs = docs.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return send(res, 200, docs.map(approval.view));
  }
  if (p === '/api/documents' && m === 'POST') {
    const doc = approval.create(user, await readBody(req));
    return send(res, 201, approval.view(doc));
  }
  let mm = p.match(/^\/api\/documents\/([\w-]+)$/);
  if (mm && m === 'GET') {
    const doc = approval.find(mm[1]);
    if (!perm.canReadDoc(user, doc)) throw new HttpError(403, '열람 권한이 없습니다.');
    return send(res, 200, approval.view(doc));
  }
  mm = p.match(/^\/api\/documents\/([\w-]+)\/(submit|approve|reject|withdraw)$/);
  if (mm && m === 'POST') {
    const body = await readBody(req);
    const doc = mm[2] === 'submit' ? approval.submit(user, mm[1]) : approval.act(user, mm[1], mm[2], body.comment);
    return send(res, 200, approval.view(doc));
  }

  // ---- 기존 앱 연동용 공통 API
  if (p === '/api/legacy' && m === 'GET') {
    const apps = Object.entries(legacy.apps()).map(([key, meta]) => ({ key, ...meta, allowed: perm.canUseApp(user, key) }));
    return send(res, 200, { mode: legacy.mode(), apps });
  }
  if (p === '/api/legacy/test' && m === 'POST') {
    // 서버가 임의 주소를 호출하므로 관리자(가상 DB 관리 권한)만 허용
    if (!perm.has(user, 'db.manage')) throw new HttpError(403, '연결 테스트는 관리자만 실행할 수 있습니다.');
    return send(res, 200, await legacy.connectionTest(await readBody(req)));
  }
  mm = p.match(/^\/api\/legacy\/(\w+)(?:\/([\w-]+))?$/);
  if (mm && m === 'GET') {
    const [, app, id] = mm;
    if (!legacy.apps()[app]) throw new HttpError(404, '등록되지 않은 앱입니다.');
    if (!perm.canUseApp(user, app)) throw new HttpError(403, `${legacy.apps()[app].name} 앱 접근 권한이 없습니다.`);
    if (id) {
      const item = await legacy.get(app, id).catch(upstream);
      if (!item) throw new HttpError(404, '레코드를 찾을 수 없습니다.');
      return send(res, 200, { app, source: legacy.mode(), item });
    }
    const items = await legacy.list(app, url.searchParams.get('q') || '').catch(upstream);
    return send(res, 200, { app, source: legacy.mode(), total: items.length, items });
  }

  // ---- 사용자 권한관리
  if (p === '/api/roles' && m === 'GET') return send(res, 200, db.get().roles);
  mm = p.match(/^\/api\/roles\/(\w+)$/);
  if (mm && m === 'PUT') {
    if (!perm.has(user, 'users.manage')) throw new HttpError(403, '권한 관리 권한이 없습니다.');
    const role = db.get().roles[mm[1]];
    if (!role) throw new HttpError(404, '역할을 찾을 수 없습니다.');
    const body = await readBody(req);
    if (mm[1] === 'admin' && !(body.perms || []).includes('users.manage')) throw new HttpError(400, '관리자 역할의 권한 관리 권한은 제거할 수 없습니다.');
    if (Array.isArray(body.perms)) role.perms = body.perms;
    if (Array.isArray(body.apps)) role.apps = body.apps.filter((a) => legacy.apps()[a]);
    db.save();
    return send(res, 200, role);
  }
  mm = p.match(/^\/api\/users\/(\w+)\/role$/);
  if (mm && m === 'PUT') {
    if (!perm.has(user, 'users.manage')) throw new HttpError(403, '권한 관리 권한이 없습니다.');
    const target = db.get().users.find((u) => u.id === mm[1]);
    const body = await readBody(req);
    if (!target) throw new HttpError(404, '사용자를 찾을 수 없습니다.');
    if (!db.get().roles[body.role]) throw new HttpError(400, '존재하지 않는 역할입니다.');
    if (target.id === user.id) throw new HttpError(400, '본인의 역할은 변경할 수 없습니다.');
    target.role = body.role;
    db.save();
    return send(res, 200, target);
  }

  // ---- 가상 데이터베이스 관리
  if (p === '/api/db/summary' && m === 'GET') {
    if (!perm.has(user, 'db.manage')) throw new HttpError(403, '가상 DB 관리 권한이 없습니다.');
    const d = db.get();
    return send(res, 200, {
      users: d.users.length, documents: d.documents.length,
      legacy: Object.fromEntries(Object.entries(d.legacy).map(([k, v]) => [k, { name: d.legacyMeta[k].name, count: v.length }])),
      legacyMode: d.config.legacyMode,
    });
  }
  if (p === '/api/db/reset' && m === 'POST') {
    if (!perm.has(user, 'db.manage')) throw new HttpError(403, '가상 DB 관리 권한이 없습니다.');
    db.reset();
    return send(res, 200, { ok: true });
  }

  throw new HttpError(404, '존재하지 않는 API 입니다.');
}

function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); return res.end('Not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return serveStatic(res, url.pathname);
    try { await route(req, res, url); }
    catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      console.error(e);
      send(res, 500, { error: '서버 오류가 발생했습니다.' });
    }
  });
}

if (require.main === module) {
  const port = process.env.PORT || 3000;
  createServer().listen(port, () => console.log(`Yeshoua-on running → http://localhost:${port}`));
}

module.exports = { createServer };
