'use strict';
// ---------- 유틸 ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS = { draft: '임시저장', pending: '결재중', approved: '승인', rejected: '반려', withdrawn: '회수' };
const ACTION = { create: '기안', submit: '상신', approve: '승인', reject: '반려', withdraw: '회수' };
const PERM = { 'doc.create': '기안 작성', 'doc.approve': '결재(승인/반려)', 'doc.read.own': '본인 문서 열람', 'doc.read.team': '부서 문서 열람', 'doc.read.all': '전체 문서 열람', 'legacy.read': '기존 앱 조회', 'users.manage': '권한 관리', 'db.manage': '가상 DB 관리' };
const fmt = (t) => (t ? t.replace('T', ' ').slice(0, 16) : '');
const badge = (st) => `<span class="badge ${esc(st)}">${esc(STATUS[st] || st)}</span>`;

let me = null; // { user, role }
let tab = 'dashboard';

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', 'x-user-id': localStorage.getItem('uid') || '' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '요청 실패');
  return data;
}

function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.className = ''), 2600);
}
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

// ---------- 탭 ----------
function tabsFor() {
  const p = me.role.perms;
  const t = [['dashboard', '통합 대시보드']];
  if (p.includes('doc.create')) t.push(['compose', '기안 및 문서 작성']);
  t.push(['inbox', '전자결재함'], ['history', '문서 및 결재 이력']);
  if (p.includes('legacy.read')) t.push(['legacy', '기존 앱 연동(공통 API)']);
  if (p.includes('users.manage')) t.push(['perms', '사용자 권한관리']);
  if (p.includes('db.manage')) t.push(['db', '가상 데이터베이스']);
  return t;
}
function renderTabs() {
  const list = tabsFor();
  if (!list.some(([k]) => k === tab)) tab = 'dashboard';
  $('#tabs').innerHTML = list.map(([k, l]) => `<button data-k="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('');
  $('#tabs').onclick = (e) => { const k = e.target.dataset.k; if (k) { tab = k; show(); } };
}
async function show() {
  renderTabs();
  $('#view').innerHTML = '<p class="muted">불러오는 중…</p>';
  try { await ({ dashboard, compose, inbox, history: histView, legacy, perms, db: dbview })[tab](); }
  catch (e) { $('#view').innerHTML = `<p class="empty">${esc(e.message)}</p>`; }
}

// ---------- 공통 렌더 ----------
function docTable(docs, empty = '문서가 없습니다.', compact = false) {
  if (!docs.length) return `<p class="empty">${empty}</p>`;
  if (compact) {
    return `<table class="compact"><thead><tr><th>제목</th><th>기안자</th><th>상태</th><th>현재 결재자</th></tr></thead><tbody>${docs.map((d) =>
      `<tr class="click" data-doc="${esc(d.id)}"><td>${esc(d.title)}<div class="muted">${esc(d.id)} · ${fmt(d.createdAt)}</div></td><td>${esc(d.authorName)}</td><td>${badge(d.status)}</td><td>${esc(d.currentApproverName || '-')}</td></tr>`).join('')}</tbody></table>`;
  }
  return `<table><thead><tr><th>문서번호</th><th>제목</th><th>기안자</th><th>상태</th><th>현재 결재자</th><th>기안일</th></tr></thead><tbody>${docs.map((d) =>
    `<tr class="click" data-doc="${esc(d.id)}"><td>${esc(d.id)}</td><td>${esc(d.title)}</td><td>${esc(d.authorName)}</td><td>${badge(d.status)}</td><td>${esc(d.currentApproverName || '-')}</td><td>${fmt(d.createdAt)}</td></tr>`).join('')}</tbody></table>`;
}
function bindDocRows(root = $('#view')) {
  root.querySelectorAll('[data-doc]').forEach((tr) => (tr.onclick = guard(() => openDoc(tr.dataset.doc))));
}

async function openDoc(id) {
  const d = await api('/documents/' + encodeURIComponent(id));
  const mineTurn = d.currentApproverId === me.user.id;
  const isAuthor = d.authorId === me.user.id;
  const canWithdraw = isAuthor && d.status === 'pending' && !d.line.some((s) => s.status === 'approved');
  const canSubmit = isAuthor && ['draft', 'rejected', 'withdrawn'].includes(d.status);
  const linked = d.linked ? `<p class="muted">연결된 기존 앱 레코드: <a href="#" id="lnk">${esc(d.linked.app)} / ${esc(d.linked.id)}</a></p>` : '';
  const el = document.createElement('div');
  el.className = 'modal';
  el.innerHTML = `<div>
    <div class="row"><h2 style="margin:0">${esc(d.title)}</h2>${badge(d.status)}</div>
    <p class="muted">${esc(d.id)} · ${esc(d.type)} · 기안자 ${esc(d.authorName)} (${esc(d.dept)}) · ${fmt(d.createdAt)}</p>
    <p style="white-space:pre-wrap">${esc(d.body) || '<span class="muted">(본문 없음)</span>'}</p>${linked}
    <h2>결재선</h2><div class="steps">${d.line.map((s, i) => `<div class="step ${s.status} ${s.userId === d.currentApproverId ? 'cur' : ''}"><b>${i + 1}. ${esc(s.name)}</b><br>${s.status === 'approved' ? '승인' : s.status === 'rejected' ? '반려' : '대기'}${s.at ? `<br><span class="muted">${fmt(s.at)}</span>` : ''}${s.comment ? `<br>${esc(s.comment)}` : ''}</div>`).join('')}</div>
    <h2>이력</h2><ul class="timeline">${d.history.map((h) => `<li><time>${fmt(h.at)}</time><b>${esc(h.name)}</b> ${esc(ACTION[h.action] || h.action)}${h.comment ? ` — ${esc(h.comment)}` : ''}</li>`).join('')}</ul>
    ${mineTurn ? '<label class="f">의견 (반려 시 필수)</label><input id="cmt">' : ''}
    <div class="row end" style="margin-top:16px">
      ${mineTurn ? '<button class="btn danger" data-a="reject">반려</button><button class="btn primary" data-a="approve">승인</button>' : ''}
      ${canSubmit ? '<button class="btn primary" data-a="submit">상신</button>' : ''}
      ${canWithdraw ? '<button class="btn" data-a="withdraw">회수</button>' : ''}
      <button class="btn" data-a="close">닫기</button>
    </div></div>`;
  document.body.appendChild(el);
  const close = () => el.remove();
  el.onclick = (e) => { if (e.target === el) close(); };
  const lnk = $('#lnk', el);
  if (lnk) lnk.onclick = (e) => { e.preventDefault(); close(); legacyFocus = d.linked; tab = 'legacy'; show(); };
  el.querySelectorAll('[data-a]').forEach((b) => (b.onclick = guard(async () => {
    const a = b.dataset.a;
    if (a === 'close') return close();
    await api(`/documents/${encodeURIComponent(d.id)}/${a}`, { method: 'POST', body: { comment: ($('#cmt', el) || {}).value || '' } });
    toast(`${ACTION[a]} 처리되었습니다.`); close(); show();
  })));
}

// ---------- 통합 대시보드 ----------
async function dashboard() {
  const d = await api('/dashboard');
  const s = d.stats;
  const stat = (n, l) => `<div class="card stat"><b>${n}</b><span>${l}</span></div>`;
  const mode = d.legacyMode === 'virtual' ? '가상 데이터' : esc(d.legacyMode);
  $('#view').innerHTML = `<div class="dash">
    <aside class="card sidebar">
      <div class="sb-title">기존 기관 업무 앱<small>연결 방식: ${mode}</small></div>
      ${d.apps.length ? `<div class="applist" role="tablist" aria-label="기존 기관 업무 앱">${d.apps.map((a) => `<button type="button" role="tab" class="appitem" data-app="${esc(a.key)}"><span><b>${esc(a.name)}</b><small>${esc(a.desc)}</small></span><em>${a.count}</em></button>`).join('')}</div>` : '<p class="empty">접근 가능한 앱이 없습니다.</p>'}
    </aside>
    <div class="dashmain">
      <div class="grid g4 compact">${stat(s.waitingForMe, '내가 결재할 문서')}${stat(s.myPending, '내 결재 진행중')}${stat(s.myDrafts, '임시저장')}${stat(s.myApproved, '내 승인 완료')}</div>
      <div class="grid g2 docs">
        <div class="card"><h3>내가 결재할 문서</h3>${docTable(d.waitingForMe, '결재 대기 문서가 없습니다.', true)}</div>
        <div class="card"><h3>최근 문서</h3>${docTable(d.recent, undefined, true)}</div>
      </div>
      ${d.apps.length ? '<div class="card appdetail" id="app-detail"></div>' : ''}
    </div></div>`;
  bindDocRows();
  if (!d.apps.length) return;
  const pick = async (key) => {
    dashApp = key;
    $('#view').querySelectorAll('.appitem').forEach((b) => { const on = b.dataset.app === key; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    const meta = d.apps.find((a) => a.key === key);
    const box = $('#app-detail');
    box.innerHTML = '<p class="muted">불러오는 중…</p>';
    try {
      const r = await api('/legacy/' + key);
      if (dashApp !== key) return; // 그 사이 다른 앱을 눌렀으면 무시
      box.innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:6px"><div><b>${esc(meta.name)}</b> <span class="muted">${esc(meta.desc)} · ${r.total}건</span></div><button type="button" class="btn" id="app-more">연동 화면에서 보기 →</button></div>
        ${r.items.length ? `<table class="compact"><thead><tr><th>ID</th><th>제목</th><th>상태</th><th>담당</th><th>일자</th></tr></thead><tbody>${r.items.map((i) => `<tr class="click" data-id="${esc(i.id)}"><td>${esc(i.id)}</td><td>${esc(i.title)}</td><td><span class="badge">${esc(i.status)}</span></td><td>${esc(i.owner)}</td><td>${esc(i.date)}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">데이터가 없습니다.</p>'}`;
      $('#app-more').onclick = () => { legacyFocus = { app: key }; tab = 'legacy'; show(); };
      box.querySelectorAll('tr[data-id]').forEach((tr) => (tr.onclick = () => { legacyFocus = { app: key, id: tr.dataset.id }; tab = 'legacy'; show(); }));
    } catch (e) { if (dashApp === key) box.innerHTML = `<p class="empty">${esc(e.message)}</p>`; }
  };
  $('#view').querySelectorAll('.appitem').forEach((b) => (b.onclick = () => pick(b.dataset.app)));
  pick(d.apps.some((a) => a.key === dashApp) ? dashApp : d.apps[0].key);
}
let dashApp = null;

// ---------- 기안 및 문서 작성 ----------
async function compose() {
  const [users, lg] = await Promise.all([api('/users'), api('/legacy')]);
  const roles = await api('/roles');
  const approvers = users.filter((u) => roles[u.role].perms.includes('doc.approve') && u.id !== me.user.id);
  $('#view').innerHTML = `<div class="card">
    <label class="f">문서 종류</label><select id="c-type"><option>기안문</option><option>신청서</option><option>공문</option><option>보고서</option></select>
    <label class="f">제목</label><input id="c-title" maxlength="120" placeholder="제목을 입력하세요">
    <label class="f">본문</label><textarea id="c-body"></textarea>
    <label class="f">결재선 (체크한 순서대로 결재)</label>
    <div class="chips" id="c-line">${approvers.map((u) => `<label><input type="checkbox" value="${esc(u.id)}"> ${esc(u.name)} (${esc(u.title)})</label>`).join('') || '<span class="muted">결재 가능한 사용자가 없습니다.</span>'}</div>
    <p class="muted" id="c-order"></p>
    <label class="f">기존 앱 레코드 연결 (선택)</label>
    <div class="row"><select id="c-app"><option value="">연결 안 함</option>${lg.apps.filter((a) => a.allowed).map((a) => `<option value="${esc(a.key)}">${esc(a.name)}</option>`).join('')}</select><select id="c-rec" disabled><option value="">레코드 선택</option></select></div>
    <div class="row end" style="margin-top:18px"><button class="btn" id="c-save">임시저장</button><button class="btn primary" id="c-submit">상신</button></div></div>`;
  const order = [];
  $('#c-line').onchange = (e) => {
    const v = e.target.value;
    if (e.target.checked) order.push(v); else order.splice(order.indexOf(v), 1);
    $('#c-order').textContent = order.length ? '결재 순서: ' + order.map((id) => users.find((u) => u.id === id).name).join(' → ') : '';
  };
  $('#c-app').onchange = guard(async () => {
    const app = $('#c-app').value, sel = $('#c-rec');
    sel.innerHTML = '<option value="">레코드 선택</option>'; sel.disabled = !app;
    if (!app) return;
    const r = await api('/legacy/' + app);
    sel.innerHTML += r.items.map((i) => `<option value="${esc(i.id)}">${esc(i.id)} · ${esc(i.title)}</option>`).join('');
  });
  const send = (submit) => guard(async () => {
    const app = $('#c-app').value, rec = $('#c-rec').value;
    const doc = await api('/documents', { method: 'POST', body: { type: $('#c-type').value, title: $('#c-title').value, body: $('#c-body').value, line: order, linked: app && rec ? { app, id: rec } : null, submit } });
    toast(submit ? '상신되었습니다.' : '임시저장되었습니다.');
    tab = 'inbox'; show(); void doc;
  });
  $('#c-save').onclick = send(false); $('#c-submit').onclick = send(true);
}

// ---------- 전자결재함 ----------
let inboxBox = 'todo';
async function inbox() {
  const docs = await api('/documents?box=' + inboxBox);
  const pills = [['todo', '결재할 문서'], ['mine', '내가 기안한 문서']];
  $('#view').innerHTML = `<div class="row" style="margin-bottom:14px">${pills.map(([k, l]) => `<button class="btn ${k === inboxBox ? 'primary' : ''}" data-b="${k}">${l}</button>`).join('')}</div><div class="card">${docTable(docs, inboxBox === 'todo' ? '결재할 문서가 없습니다.' : '기안한 문서가 없습니다.')}</div>`;
  $('#view').querySelectorAll('[data-b]').forEach((b) => (b.onclick = () => { inboxBox = b.dataset.b; show(); }));
  bindDocRows();
}

// ---------- 문서 및 결재 이력 ----------
async function histView() {
  const docs = await api('/documents?box=all');
  $('#view').innerHTML = `<div class="row" style="margin-bottom:14px"><input type="search" id="h-q" placeholder="문서번호·제목·기안자 검색" style="max-width:320px"><select id="h-st"><option value="">전체 상태</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div><div class="card" id="h-list"></div>`;
  const draw = () => {
    const q = $('#h-q').value.trim().toLowerCase(), st = $('#h-st').value;
    const f = docs.filter((d) => (!st || d.status === st) && (!q || `${d.id} ${d.title} ${d.authorName}`.toLowerCase().includes(q)));
    $('#h-list').innerHTML = docTable(f, '조건에 맞는 문서가 없습니다.'); bindDocRows();
  };
  $('#h-q').oninput = draw; $('#h-st').onchange = draw; draw();
}

// ---------- 기존 앱 연동(공통 API) ----------
let legacyFocus = null;
async function legacy() {
  const lg = await api('/legacy');
  const cur = (legacyFocus && legacyFocus.app) || (lg.apps.find((a) => a.allowed) || {}).key;
  const focusId = legacyFocus && legacyFocus.id; legacyFocus = null;
  $('#view').innerHTML = `
    <div class="card soft"><b>기존 앱 연동용 공통 API</b><div class="muted">현재 연결 방식: ${lg.mode === 'virtual' ? '가상 데이터로 연결 테스트 중' : esc(lg.mode)} · 기존 앱은 변경하지 않고 공통 형태로만 조회합니다.</div></div>
    <div class="flow">⇅</div>
    <div class="row" style="margin-bottom:14px">${lg.apps.map((a) => `<button class="btn ${a.key === cur ? 'primary' : ''}" data-app="${esc(a.key)}" ${a.allowed ? '' : 'disabled title="접근 권한 없음"'}>${esc(a.name)}</button>`).join('')}</div>
    <div class="card" id="lg-body"></div>
    ${me.role.perms.includes('db.manage') ? connTestPanel() : ''}`;
  $('#view').querySelectorAll('[data-app]').forEach((b) => (b.onclick = () => { legacyFocus = { app: b.dataset.app }; show(); }));
  if (me.role.perms.includes('db.manage')) bindConnTest();
  if (!cur) return ($('#lg-body').innerHTML = '<p class="empty">접근 가능한 앱이 없습니다.</p>');
  const r = await api('/legacy/' + cur);
  $('#lg-body').innerHTML = `<p class="muted">GET /api/legacy/${esc(cur)} → ${r.total}건 (source: ${esc(r.source)})</p><table><thead><tr><th>ID</th><th>제목</th><th>상태</th><th>담당</th><th>일자</th><th>상세</th></tr></thead><tbody>${r.items.map((i) =>
    `<tr ${i.id === focusId ? 'style="background:#eff6ff"' : ''}><td>${esc(i.id)}</td><td>${esc(i.title)}</td><td><span class="badge">${esc(i.status)}</span></td><td>${esc(i.owner)}</td><td>${esc(i.date)}</td><td class="muted">${Object.entries(i.fields).map(([k, v]) => `${esc(k)}: ${esc(v)}`).join(' · ')}</td></tr>`).join('')}</tbody></table>`;
}

// ---------- 연결 테스트 (외부 REST API, 예: 공공데이터포털) ----------
function connTestPanel() {
  return `<h2>외부 API 연결 테스트</h2><div class="card" id="ct">
    <p class="muted">공공데이터포털 등 외부 REST API가 연결 가능한지 확인합니다. 인증키는 입력하지 않고, 서버 환경변수 이름만 지정합니다.</p>
    <div class="grid g2">
      <label>API 주소<input id="ct-url" placeholder="https://apis.data.go.kr/.../getList" style="width:100%"></label>
      <label>추가 파라미터<input id="ct-params" value="pageNo=1&numOfRows=5&_type=json" style="width:100%"></label>
      <label>인증키 환경변수 이름 <span class="muted">(없으면 비워둠)</span><input id="ct-env" value="DATA_GO_KR_KEY" style="width:100%"></label>
      <label>키 파라미터 이름<input id="ct-kp" value="serviceKey" style="width:100%"></label>
      <label>목록 경로<input id="ct-path" value="response.body.items.item" style="width:100%"></label>
      <label>필드 매핑 <span class="muted">(title=필드명, 쉼표 구분)</span><input id="ct-map" placeholder="id=servId,title=servNm,date=lastModYmd" style="width:100%"></label>
    </div>
    <div class="row" style="margin-top:12px"><button class="btn primary" id="ct-run">연결 테스트</button></div>
    <div id="ct-out" style="margin-top:12px"></div></div>`;
}
function bindConnTest() {
  $('#ct-run').onclick = async () => {
    const out = $('#ct-out'); const btn = $('#ct-run');
    const map = {};
    $('#ct-map').value.split(',').map((s) => s.trim()).filter(Boolean).forEach((p) => { const [k, v] = p.split('='); if (k && v) map[k.trim()] = v.trim(); });
    btn.disabled = true; out.innerHTML = '<p class="muted">호출 중…</p>';
    try {
      const r = await api('/legacy/test', { method: 'POST', body: { url: $('#ct-url').value.trim(), params: $('#ct-params').value.trim(), keyEnv: $('#ct-env').value.trim(), keyParam: $('#ct-kp').value.trim(), itemsPath: $('#ct-path').value.trim(), map } });
      out.innerHTML = `<p><span class="badge ${r.ok ? 'approved' : 'rejected'}">${r.ok ? '연결 성공' : '연결 실패'}</span>${r.ms != null ? ` <span class="muted">${r.ms}ms · 총 ${esc(r.total ?? '-')}건</span>` : ''}</p>
        <table><tbody>${r.steps.map((s) => `<tr><td>${s.ok ? '✅' : '❌'}</td><td>${esc(s.name)}</td><td class="muted">${esc(s.detail)}</td></tr>`).join('')}</tbody></table>
        ${r.fieldNames && r.fieldNames.length ? `<p class="muted">응답 필드: ${r.fieldNames.map(esc).join(', ')}</p>` : ''}
        ${r.sampleMapped ? `<p><b>공통 형태로 변환한 첫 건</b></p><pre>${esc(JSON.stringify(r.sampleMapped, null, 2))}</pre>` : ''}
        ${r.preview ? `<p class="muted">응답 일부: ${esc(r.preview)}</p>` : ''}`;
    } catch (e) { out.innerHTML = `<p class="empty">${esc(e.message)}</p>`; }
    btn.disabled = false;
  };
}

// ---------- 사용자 권한관리 ----------
async function perms() {
  const [users, roles, lg] = await Promise.all([api('/users'), api('/roles'), api('/legacy')]);
  const roleKeys = Object.keys(roles);
  $('#view').innerHTML = `<h2>사용자별 역할</h2><div class="card"><table><thead><tr><th>이름</th><th>부서/직위</th><th>역할</th></tr></thead><tbody>${users.map((u) =>
    `<tr><td>${esc(u.name)}</td><td>${esc(u.dept)} / ${esc(u.title)}</td><td><select data-u="${esc(u.id)}" ${u.id === me.user.id ? 'disabled' : ''}>${roleKeys.map((r) => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${esc(roles[r].label)}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div>
    <h2>역할별 권한 · 접근 가능 앱</h2><div class="grid g2">${roleKeys.map((r) => `<div class="card" data-r="${r}"><b>${esc(roles[r].label)}</b>
      <div class="chips" style="margin-top:10px">${Object.entries(PERM).map(([k, l]) => `<label><input type="checkbox" data-p="${k}" ${roles[r].perms.includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}</div>
      <div class="muted">접근 가능한 기존 앱</div><div class="chips" style="margin-top:6px">${lg.apps.map((a) => `<label><input type="checkbox" data-a="${a.key}" ${roles[r].apps.includes(a.key) ? 'checked' : ''}> ${esc(a.name)}</label>`).join('')}</div>
      <div class="row end"><button class="btn primary" data-save="${r}">저장</button></div></div>`).join('')}</div>`;
  $('#view').querySelectorAll('select[data-u]').forEach((s) => (s.onchange = guard(async () => { await api(`/users/${s.dataset.u}/role`, { method: 'PUT', body: { role: s.value } }); toast('역할이 변경되었습니다.'); await loadUsers(); })));
  $('#view').querySelectorAll('[data-save]').forEach((b) => (b.onclick = guard(async () => {
    const card = b.closest('[data-r]');
    const picked = (attr) => [...card.querySelectorAll(`input[data-${attr}]:checked`)].map((i) => i.dataset[attr]);
    await api('/roles/' + b.dataset.save, { method: 'PUT', body: { perms: picked('p'), apps: picked('a') } });
    toast('권한이 저장되었습니다.'); await loadMe(); renderTabs();
  })));
}

// ---------- 가상 데이터베이스 ----------
async function dbview() {
  const s = await api('/db/summary');
  $('#view').innerHTML = `<div class="card soft"><b>가상 데이터베이스</b><div class="muted">초기에는 가상 데이터로 연결을 테스트합니다. (data/db.json 파일 기반)</div></div>
    <h2>보유 데이터</h2><div class="grid g4"><div class="card stat"><b>${s.users}</b><span>사용자</span></div><div class="card stat"><b>${s.documents}</b><span>결재 문서</span></div>
    ${Object.values(s.legacy).map((a) => `<div class="card stat"><b>${a.count}</b><span>기존 앱 · ${esc(a.name)}</span></div>`).join('')}</div>
    <div class="row end" style="margin-top:20px"><button class="btn danger" id="reset">가상 데이터 초기화</button></div>`;
  $('#reset').onclick = guard(async () => { if (!confirm('모든 가상 데이터를 초기 상태로 되돌립니다. 계속할까요?')) return; await api('/db/reset', { method: 'POST' }); toast('초기화되었습니다.'); await loadUsers(); show(); });
}

// ---------- 시작 ----------
async function loadMe() { me = await api('/me'); }
async function loadUsers() {
  const users = await api('/users');
  if (!users.some((u) => u.id === localStorage.getItem('uid'))) localStorage.setItem('uid', users[0].id);
  const sel = $('#userSel');
  sel.innerHTML = users.map((u) => `<option value="${esc(u.id)}">${esc(u.name)} · ${esc(u.title)}</option>`).join('');
  sel.value = localStorage.getItem('uid');
  await loadMe(); show();
}
$('#userSel').onchange = (e) => { localStorage.setItem('uid', e.target.value); loadUsers(); };
loadUsers().catch((e) => ($('#view').innerHTML = `<p class="empty">${esc(e.message)}</p>`));
