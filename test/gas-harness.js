'use strict';
// Google Apps Script 환경(시트, 스크립트 속성, 외부 호출 등)을 흉내 내서
// apps-script/Code.gs 를 구글 계정 없이 로컬에서 그대로 실행해 보는 테스트 장치.
// 실제 구글 환경과 100% 같지는 않으므로, 배포 후에는 README 의 확인 절차를 한 번 더 거친다.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

function makeSheet(name) {
  const data = [];
  let maxRows = 1000;
  const sh = {
    name, data,
    getLastRow() {
      let n = data.length;
      while (n > 0 && (data[n - 1] || []).every((v) => v === '' || v === undefined)) n--;
      return n;
    },
    getMaxRows: () => maxRows,
    insertRowsAfter(_pos, n) { maxRows += n; },
    setFrozenRows() {},
    appendRow(row) { data.push(row.slice()); maxRows = Math.max(maxRows, data.length); },
    getRange(r, c, nr = 1, nc = 1) {
      return {
        getValues() {
          const out = [];
          for (let i = 0; i < nr; i++) {
            const row = data[r - 1 + i] || [];
            out.push(Array.from({ length: nc }, (_, j) => (row[c - 1 + j] === undefined ? '' : row[c - 1 + j])));
          }
          return out;
        },
        setValues(vals) {
          if (r - 1 + vals.length > maxRows) throw new Error('범위가 시트 크기를 벗어났습니다.');
          vals.forEach((rowv, i) => {
            while (data.length < r - 1 + i + 1) data.push([]);
            const row = data[r - 1 + i];
            rowv.forEach((v, j) => { row[c - 1 + j] = v; });
          });
          return this;
        },
        setNumberFormat() { return this; },
        setFontWeight() { return this; },
      };
    },
  };
  return sh;
}

function loadGas() {
  const sheets = {};
  const props = {};
  const state = { fetch: () => { throw new Error('UrlFetchApp 응답이 설정되지 않았습니다.'); }, fetchLog: [], triggers: [], alerts: [] };

  const ss = {
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => (sheets[n] = makeSheet(n)),
  };
  const textOutput = (text) => ({ text, mime: null, setMimeType(m) { this.mime = m; return this; } });

  const sandbox = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      getUi: () => ({ createMenu: () => ({ addItem() { return this; }, addToUi() {} }), alert: (...a) => state.alerts.push(a), ButtonSet: { OK: 'OK' } }),
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; } }) },
    UrlFetchApp: {
      fetch(url, opts) {
        state.fetchLog.push(url);
        const r = state.fetch(url, opts);
        return { getResponseCode: () => r.code, getContentText: () => r.text };
      },
    },
    ContentService: { createTextOutput: textOutput, MimeType: { JSON: 'application/json' } },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      formatDate: (d) => d.toISOString().slice(0, 10),
    },
    ScriptApp: {
      getProjectTriggers: () => state.triggers,
      deleteTrigger: (t) => { state.triggers.splice(state.triggers.indexOf(t), 1); },
      newTrigger: (fn) => {
        const t = { getHandlerFunction: () => fn };
        const chain = { timeBased: () => chain, everyDays: () => chain, atHour: () => chain, create: () => { state.triggers.push(t); return t; } };
        return chain;
      },
    },
    Logger: { log() {} },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8'), ctx, { filename: 'Code.gs' });

  const get = (params) => JSON.parse(ctx.doGet({ parameter: params }).text);
  return { ctx, sheets, props, state, get };
}

module.exports = { loadGas };
