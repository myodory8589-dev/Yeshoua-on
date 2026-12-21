# Yeshoua-on 통합 업무 시스템

기존 기관 업무 앱(개인별지원·사업계획서·공문관리·인사관리·차량관리·시설관리)은 **변경하지 않고**,
그 위에 통합 대시보드와 전자결재를 올리는 구조의 프로토타입입니다. 초기에는 가상 데이터로 연결을 테스트합니다.

```
┌ 통합 대시보드 │ 기안 및 문서 작성 ┐
│ 전자결재 엔진 │ 사용자 권한관리   │   ← 새로 만드는 시스템 (src/, public/)
└ 문서 및 결재 이력 │ 가상 데이터베이스 ┘
              ↓
   기존 앱 연동용 공통 API   (src/legacy.js, GET /api/legacy/:app)
              ⇅
   기존 기관 업무 앱 (추후 연결 · 현재 변경하지 않음)
```

## 실행

Node.js 18 이상만 필요합니다 (외부 패키지 없음).

```powershell
npm start      # http://localhost:3000
npm test       # API·결재 엔진 테스트
```

화면 우측 상단의 "사용자"를 바꿔 직원/팀장/원장/관리자 입장에서 확인할 수 있습니다.

## 구성

| 파일 | 역할 |
|---|---|
| `src/db.js`, `src/seed.js` | 가상 데이터베이스 (`data/db.json`, 관리자 화면에서 초기화 가능) |
| `src/approval.js` | 전자결재 엔진: 기안→상신→순차 승인/반려→완료, 회수, 전 과정 이력 |
| `src/permissions.js` | 역할별 권한과 접근 가능한 기존 앱, 문서 열람 범위 |
| `src/legacy.js` | 기존 앱 공통 API 어댑터 (`virtual` / `http`) + 외부 API 연결 테스트 |
| `apps-script/` | Google Workspace 용 공공데이터 연계 서버 (Apps Script) |
| `src/server.js` | REST API + 정적 파일 서버 |
| `public/` | 화면 (대시보드, 기안, 결재함, 이력, 앱 연동, 권한관리, 가상 DB) |

## 기존 앱을 실제로 연결할 때

기존 앱은 건드리지 않고 읽기 API만 호출합니다.

1. 환경변수로 연결 방식을 바꿉니다: `LEGACY_MODE=http`, `LEGACY_BASE_URL`, `LEGACY_STYLE=rest|query`, `LEGACY_TOKEN` (토큰은 환경변수로만 받습니다)
2. 응답 형태가 다르면 `src/legacy.js` 의 `httpAdapter.mapRecord` 를 앱에 맞게 수정
3. 화면·권한·결재 로직은 그대로 사용

### Google Workspace 로 연계 서버 만들기

[`apps-script/`](apps-script/README.md) 에 Google Sheets + Apps Script 로 만든 연계 서버가 있습니다.
공공데이터포털 호출 → 시트 저장 → 공통 API 웹앱을 제공하며, **가상 데이터와 가상 공공데이터 소스**로 인증키 없이 먼저 동작을 확인할 수 있습니다. (`LEGACY_STYLE=query`)
`npm test` 는 이 스크립트를 로컬에서 흉내 내 실행해 검증합니다. (`test/gas-harness.js`)

## 프로토타입 한계 (운영 전 필요)

- 로그인이 없고 `x-user-id` 헤더로 사용자를 흉내냅니다 → 기관 SSO/세션 인증으로 교체 필요
- JSON 파일 DB 는 동시 접속·대용량에 맞지 않습니다 → `src/db.js` 를 실제 DB 로 교체
- 결재 문서 첨부파일, 전결/합의/대결, 알림 기능은 아직 없습니다
