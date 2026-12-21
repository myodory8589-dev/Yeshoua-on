'use strict';
// 가상 데이터베이스: JSON 파일 기반. 나중에 실제 DB로 교체할 때 이 모듈만 바꾸면 된다.
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'db.json');
let db = null;

function save() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(db, null, 2));
  fs.renameSync(FILE + '.tmp', FILE);
}

function get() {
  if (!db) {
    if (fs.existsSync(FILE)) db = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    else { db = require('./seed')(); save(); }
  }
  return db;
}

function reset() {
  db = require('./seed')();
  save();
  return db;
}

module.exports = { get, save, reset };
