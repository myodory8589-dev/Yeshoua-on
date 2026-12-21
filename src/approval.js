'use strict';
// 전자결재 엔진: 기안 → 상신 → 결재선 순차 승인/반려 → 완료. 모든 행위는 이력에 남긴다.
const db = require('./db');
const perm = require('./permissions');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const now = () => new Date().toISOString().slice(0, 19);

function find(id) {
  const doc = db.get().documents.find((d) => d.id === id);
  if (!doc) throw new HttpError(404, '문서를 찾을 수 없습니다.');
  return doc;
}

function log(doc, userId, action, comment) {
  doc.history.push({ at: now(), userId, action, comment: comment || '' });
}

function validateLine(line, authorId) {
  if (!Array.isArray(line) || line.length === 0) throw new HttpError(400, '결재선을 1명 이상 지정하세요.');
  const users = db.get().users;
  const seen = new Set();
  for (const uid of line) {
    const u = users.find((x) => x.id === uid);
    if (!u) throw new HttpError(400, '결재선에 존재하지 않는 사용자가 있습니다.');
    if (uid === authorId) throw new HttpError(400, '기안자 본인은 결재선에 넣을 수 없습니다.');
    if (!perm.has(u, 'doc.approve')) throw new HttpError(400, `${u.name}님은 결재 권한이 없습니다.`);
    if (seen.has(uid)) throw new HttpError(400, '결재선에 중복된 사용자가 있습니다.');
    seen.add(uid);
  }
  return line.map((userId) => ({ userId, status: 'waiting', at: null, comment: '' }));
}

function create(user, input) {
  if (!perm.has(user, 'doc.create')) throw new HttpError(403, '기안 권한이 없습니다.');
  const title = String(input.title || '').trim();
  if (!title) throw new HttpError(400, '제목을 입력하세요.');
  const d = db.get();
  d.seq.doc += 1;
  const doc = {
    id: `DOC-${new Date().getFullYear()}-${String(d.seq.doc).padStart(4, '0')}`,
    title,
    type: input.type || '기안문',
    body: String(input.body || ''),
    authorId: user.id,
    dept: user.dept,
    status: 'draft',
    line: validateLine(input.line, user.id),
    linked: input.linked && input.linked.app && input.linked.id ? { app: input.linked.app, id: input.linked.id } : null,
    createdAt: now(),
    history: [],
  };
  log(doc, user.id, 'create');
  d.documents.push(doc);
  if (input.submit) submit(user, doc.id);
  db.save();
  return doc;
}

function submit(user, id) {
  const doc = find(id);
  if (doc.authorId !== user.id) throw new HttpError(403, '기안자만 상신할 수 있습니다.');
  if (!['draft', 'rejected', 'withdrawn'].includes(doc.status)) throw new HttpError(409, '상신할 수 없는 상태입니다.');
  doc.line.forEach((s) => { s.status = 'waiting'; s.at = null; s.comment = ''; });
  doc.status = 'pending';
  log(doc, user.id, 'submit');
  db.save();
  return doc;
}

function currentStep(doc) {
  return doc.status === 'pending' ? doc.line.find((s) => s.status === 'waiting') : null;
}

function act(user, id, action, comment) {
  const doc = find(id);
  if (action === 'withdraw') {
    if (doc.authorId !== user.id) throw new HttpError(403, '기안자만 회수할 수 있습니다.');
    if (doc.status !== 'pending') throw new HttpError(409, '결재 진행 중인 문서만 회수할 수 있습니다.');
    if (doc.line.some((s) => s.status === 'approved')) throw new HttpError(409, '이미 승인한 결재자가 있어 회수할 수 없습니다.');
    doc.status = 'withdrawn';
    log(doc, user.id, 'withdraw', comment);
    db.save();
    return doc;
  }
  if (!['approve', 'reject'].includes(action)) throw new HttpError(400, '알 수 없는 처리입니다.');
  const step = currentStep(doc);
  if (!step) throw new HttpError(409, '결재 진행 중인 문서가 아닙니다.');
  if (step.userId !== user.id) throw new HttpError(403, '현재 결재 순서가 아닙니다.');
  if (!perm.has(user, 'doc.approve')) throw new HttpError(403, '결재 권한이 없습니다.');
  if (action === 'reject' && !String(comment || '').trim()) throw new HttpError(400, '반려 사유를 입력하세요.');

  step.status = action === 'approve' ? 'approved' : 'rejected';
  step.at = now();
  step.comment = comment || '';
  if (action === 'reject') doc.status = 'rejected';
  else if (doc.line.every((s) => s.status === 'approved')) doc.status = 'approved';
  log(doc, user.id, action, comment);
  db.save();
  return doc;
}

// 목록용 요약 (이름 포함)
function view(doc) {
  const users = db.get().users;
  const name = (id) => (users.find((u) => u.id === id) || {}).name || id;
  const cur = currentStep(doc);
  return {
    ...doc,
    authorName: name(doc.authorId),
    currentApproverId: cur ? cur.userId : null,
    currentApproverName: cur ? name(cur.userId) : null,
    line: doc.line.map((s) => ({ ...s, name: name(s.userId) })),
    history: doc.history.map((h) => ({ ...h, name: name(h.userId) })),
  };
}

module.exports = { HttpError, create, submit, act, find, view, currentStep };
