# FC META v0.1
FC 온라인 1vs1 공식경기 선수 사용률 분석 MVP. 실제 API 데이터만 표시하며 데모 통계는 포함하지 않습니다.

## Railway 배포
1. ZIP 압축 해제 후 내부 파일을 GitHub 저장소의 최상단에 업로드합니다. 숨김 파일(.gitignore, .dockerignore 등)도 포함하세요. API 키 파일은 업로드하지 마세요.
2. Railway에서 New Project → Deploy from GitHub repo → fc-meta를 선택합니다. 별도 프로젝트를 권장합니다.
3. 같은 Railway 프로젝트에 PostgreSQL 서비스를 추가합니다.
4. 웹 서비스 Variables에 `DATABASE_URL=${{Postgres.DATABASE_URL}}` (서비스 이름에 맞게 Reference Variable 사용), `NEXON_API_KEY` (재발급받은 실제 키), `ADMIN_TOKEN` (직접 정한 충분히 긴 무작위 비밀번호), `AUTO_COLLECT=0`, `DAILY_API_LIMIT=900`을 추가합니다.
5. 웹 서비스 Settings → Networking → Generate Domain으로 사이트를 엽니다. `/health`가 응답하면 앱이 기동된 것입니다. API 정상 연결 여부는 별도로 수집 테스트해야 합니다.
6. 사이트 하단 관리자 메뉴에서 ADMIN_TOKEN 입력 → 닉네임 CSV 등록 → 1~5명 수집 시작 → 수집 상태 및 오류 확인. 정상 동작을 확인한 후 `AUTO_COLLECT=1`과 `COLLECT_BATCH=10`을 설정하면 서버가 매시간 수집합니다. 단일 인스턴스/worker로 운영하세요.

## CSV
첫 행은 `nickname,rank,team,value_bp,formation,snapshot_at` 입니다. 닉네임만 필요하면 첫 행 `nickname` 아래에 닉네임을 한 줄씩 입력합니다. 나머지는 공식 데이터센터에서 확인한 실제 값만 입력합니다. `snapshot_at`은 ISO 8601 (예: +09:00 포함) 시각이며 생략하면 가져온 시각 대신 등록 시각으로 처리됩니다. 반드시 지금 확인한 자료만 등록하세요. 팀컬러는 대표 팀컬러 하나만 넣습니다. 구단가치는 억이 아닌 BP 정수입니다. 구단가치 10억 미만은 0~999999999 BP입니다.

## 현재 범위 및 한계
- 공식 Open API `id`, `user/match`, `match-detail` 및 선수/시즌/포지션 메타데이터를 사용합니다. 종료된 전체 매치 조회 엔드포인트는 사용하지 않습니다.
- 공식 데이터센터 랭커 1만 명 자동 수집 및 실시간 선수 시세/능력치 데이터 수집은 아직 구현하지 않았습니다. 공개 랭킹 HTML 수집 가능 범위와 파싱 안정성 검증이 먼저 필요합니다. 팀컬러·구단가치는 관리자 CSV 입력으로만 제공하며 경기 시점과 동일하다고 보장할 수 없습니다.
- 등록 구단주를 실제 랭커라고 자동 검증하지 않습니다. 최신 정상 종료 경기 중 선발로 해석되는 11개 포지션만 수집합니다. API에서 해당 정보가 부족하면 제외합니다. 선발/교체 표기 규격은 실응답으로 검증해야 합니다.
- 최근 7일의 구단주당 1경기 기준입니다. 사용률은 포지션 슬롯 비율이며 성능이나 승률이 아닙니다. 팀컬러/가격/순위 필터는 24시간 이내의 스냅샷만 사용합니다. 스쿼드 수는 필터 대상 구단주 수이며 해당 포지션 슬롯 수는 별도 표시합니다.
- 키/토큰은 서버 환경변수로만 사용합니다. 공개 API에는 개별 닉네임과 경기 원문을 제공하지 않습니다. 29일 TTL 삭제/갱신, 호출량 제한(기본 하루 900건, 순차 호출), 오류 표시를 적용했습니다. 배포 전 넥슨 약관 및 서비스 등록/표시 의무를 확인하세요. PostgreSQL 환경에서의 실제 연결 테스트는 아직 필요합니다.
- SQLite는 로컬 테스트 전용입니다. Railway에서 영속 저장을 위해 PostgreSQL이 필요합니다. 관리 API는 단일 프로세스 가정이며 다중 인스턴스 운영에는 작업 큐/분산 락이 필요합니다.

## 로컬 실행 (선택)
`python -m venv .venv` → `source .venv/bin/activate` → `pip install -r requirements.txt` → 환경변수 설정 → `uvicorn app:app --port 8000` → http://localhost:8000

## 출처
https://openapi.nexon.com/ko/game/fconline/
https://fconline.nexon.com/datacenter/rank?rt=1vs1
https://openapi.nexon.com/ko/support/terms/
