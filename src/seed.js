'use strict';
// 가상 데이터베이스 초기 데이터 (실제 기관 데이터가 아닌 테스트용 샘플)

const ALL_APPS = ['support', 'bizplan', 'official', 'hr', 'vehicle', 'facility'];

function seed() {
  const users = [
    { id: 'u1', name: '김직원', role: 'staff', dept: '사회복지팀', title: '사회복지사' },
    { id: 'u2', name: '박팀장', role: 'lead', dept: '사회복지팀', title: '팀장' },
    { id: 'u3', name: '이원장', role: 'director', dept: '경영', title: '원장' },
    { id: 'u4', name: '최관리', role: 'admin', dept: '정보지원', title: '시스템 관리자' },
    { id: 'u5', name: '정직원', role: 'staff', dept: '행정팀', title: '행정담당' },
  ];

  const roles = {
    staff:    { label: '직원',   perms: ['doc.create', 'doc.read.own', 'legacy.read'], apps: ['support', 'bizplan', 'official', 'vehicle', 'facility'] },
    lead:     { label: '팀장',   perms: ['doc.create', 'doc.approve', 'doc.read.own', 'doc.read.team', 'legacy.read'], apps: ALL_APPS },
    director: { label: '원장',   perms: ['doc.create', 'doc.approve', 'doc.read.own', 'doc.read.all', 'legacy.read'], apps: ALL_APPS },
    admin:    { label: '관리자', perms: ['doc.read.all', 'users.manage', 'legacy.read', 'db.manage'], apps: ALL_APPS },
  };

  const legacyMeta = {
    support:  { name: '개인별지원',  desc: '이용자별 지원계획·서비스 제공 기록' },
    bizplan:  { name: '사업계획서',  desc: '연간 사업계획 및 예산' },
    official: { name: '공문관리',    desc: '수·발신 공문 대장' },
    hr:       { name: '인사관리',    desc: '직원 인사·근태 (열람 제한)' },
    vehicle:  { name: '차량관리',    desc: '차량 배차·점검 이력' },
    facility: { name: '시설관리',    desc: '시설 점검·수리 요청' },
  };

  const rec = (id, title, status, owner, date, fields) => ({ id, title, status, owner, date, fields });

  const legacy = {
    support: [
      rec('SP-001', '이용자 A 개인별지원계획(2026 하반기)', '진행중', '김직원', '2026-07-01', { 서비스: '직업재활', 목표: '주 3회 근로 참여' }),
      rec('SP-002', '이용자 B 월간 서비스 제공기록', '완료', '김직원', '2026-11-30', { 서비스: '일상생활지원', 횟수: 22 }),
      rec('SP-003', '이용자 C 지원계획 재수립', '검토대기', '정직원', '2026-12-10', { 사유: '상태 변화' }),
    ],
    bizplan: [
      rec('BP-2026', '2026년 사업계획서', '확정', '박팀장', '2026-01-15', { 예산: '1,240,000,000원', 사업수: 8 }),
      rec('BP-2027', '2027년 사업계획서(안)', '작성중', '박팀장', '2026-12-05', { 예산: '1,310,000,000원', 사업수: 9 }),
    ],
    official: [
      rec('OF-0412', '시 복지과 보조금 정산 요청 공문', '수신', '정직원', '2026-12-03', { 발신처: '시 복지과', 기한: '2026-12-28' }),
      rec('OF-0413', '연말 시설 안전점검 결과 보고', '발신', '정직원', '2026-12-12', { 수신처: '시 복지과' }),
    ],
    hr: [
      rec('HR-101', '김직원 연차 사용 현황', '정상', '최관리', '2026-12-01', { 잔여연차: 6 }),
      rec('HR-102', '2027년 상반기 채용 계획', '검토중', '이원장', '2026-12-08', { 채용인원: 2 }),
    ],
    vehicle: [
      rec('VH-01', '12가 3456 정기점검', '완료', '정직원', '2026-11-20', { 주행거리: '48,210km' }),
      rec('VH-02', '12가 3456 12월 배차 일정', '진행중', '정직원', '2026-12-01', { 건수: 14 }),
    ],
    facility: [
      rec('FC-77', '2층 화장실 누수 수리 요청', '접수', '정직원', '2026-12-15', { 위치: '2층', 긴급도: '보통' }),
      rec('FC-78', '소방설비 연말 점검', '예정', '박팀장', '2026-12-27', { 업체: '○○소방' }),
    ],
  };

  const mkHistory = (arr) => arr.map(([at, userId, action, comment]) => ({ at, userId, action, comment: comment || '' }));

  const documents = [
    {
      id: 'DOC-2026-0001', title: '2027년 사업계획 수립 보고', type: '기안문',
      body: '2027년 사업계획(안)을 첨부와 같이 보고하오니 검토 후 결재 바랍니다.',
      authorId: 'u2', dept: '사회복지팀', status: 'approved',
      line: [{ userId: 'u3', status: 'approved', at: '2026-12-06T10:20:00', comment: '승인합니다.' }],
      linked: { app: 'bizplan', id: 'BP-2027' },
      createdAt: '2026-12-05T15:00:00',
      history: mkHistory([
        ['2026-12-05T15:00:00', 'u2', 'create'],
        ['2026-12-05T15:05:00', 'u2', 'submit'],
        ['2026-12-06T10:20:00', 'u3', 'approve', '승인합니다.'],
      ]),
    },
    {
      id: 'DOC-2026-0002', title: '2층 화장실 누수 긴급 수리 요청', type: '기안문',
      body: '2층 화장실 누수로 긴급 수리가 필요하여 업체 선정 및 비용 집행을 요청드립니다.',
      authorId: 'u5', dept: '행정팀', status: 'pending',
      line: [
        { userId: 'u2', status: 'approved', at: '2026-12-16T09:30:00', comment: '긴급 건으로 확인.' },
        { userId: 'u3', status: 'waiting', at: null, comment: '' },
      ],
      linked: { app: 'facility', id: 'FC-77' },
      createdAt: '2026-12-15T17:10:00',
      history: mkHistory([
        ['2026-12-15T17:10:00', 'u5', 'create'],
        ['2026-12-15T17:12:00', 'u5', 'submit'],
        ['2026-12-16T09:30:00', 'u2', 'approve', '긴급 건으로 확인.'],
      ]),
    },
    {
      id: 'DOC-2026-0003', title: '이용자 C 지원계획 재수립 건', type: '기안문',
      body: '이용자 C의 상태 변화에 따라 개인별지원계획 재수립을 요청합니다.',
      authorId: 'u1', dept: '사회복지팀', status: 'pending',
      line: [
        { userId: 'u2', status: 'waiting', at: null, comment: '' },
        { userId: 'u3', status: 'waiting', at: null, comment: '' },
      ],
      linked: { app: 'support', id: 'SP-003' },
      createdAt: '2026-12-18T11:00:00',
      history: mkHistory([
        ['2026-12-18T11:00:00', 'u1', 'create'],
        ['2026-12-18T11:02:00', 'u1', 'submit'],
      ]),
    },
    {
      id: 'DOC-2026-0004', title: '직원 외부교육 참석 신청', type: '신청서',
      body: '1월 외부 직무교육 참석을 신청합니다.',
      authorId: 'u1', dept: '사회복지팀', status: 'draft',
      line: [{ userId: 'u2', status: 'waiting', at: null, comment: '' }],
      linked: null, createdAt: '2026-12-20T09:00:00',
      history: mkHistory([['2026-12-20T09:00:00', 'u1', 'create']]),
    },
  ];

  return { config: { legacyMode: 'virtual', legacyBaseUrl: '' }, seq: { doc: documents.length }, users, roles, legacyMeta, legacy, documents };
}

module.exports = seed;
