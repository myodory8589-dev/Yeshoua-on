'use strict';
// 사용자 권한관리: 역할(role) → 권한(perms) + 접근 가능한 기존 앱(apps)
const db = require('./db');

function has(user, perm) {
  const role = db.get().roles[user.role];
  return !!role && role.perms.includes(perm);
}

function canUseApp(user, app) {
  const role = db.get().roles[user.role];
  return !!role && has(user, 'legacy.read') && role.apps.includes(app);
}

// 문서 열람 가능 여부: 본인 기안 / 결재선 포함 / 부서 열람 / 전체 열람
function canReadDoc(user, doc) {
  if (doc.authorId === user.id) return true;
  if (doc.line.some((s) => s.userId === user.id) && doc.status !== 'draft') return true;
  if (has(user, 'doc.read.all')) return doc.status !== 'draft';
  if (has(user, 'doc.read.team') && doc.dept === user.dept) return doc.status !== 'draft';
  return false;
}

module.exports = { has, canUseApp, canReadDoc };
