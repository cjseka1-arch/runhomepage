# /video — 동영상 강의실 (Vercel 1단계 프리뷰)

운영 중인 Apps Script 화면(`동영상웹스크립트` v175)을 그대로 Vercel로 옮긴 **미리보기**입니다.
홈페이지(`runmath-suwan.vercel.app`)와 파일은 완전히 분리되어 있고, 아래 두 경로만 씁니다.

| 경로 | 내용 |
|---|---|
| `video/index.html` | 화면. `Index_v175.html`에서 CSS·HTML·JS 본문은 그대로 두고, `google.script.run` 호출을 프록시로 보내는 호환 레이어만 앞에 붙였습니다. |
| `api/video/rpc.js` | 프록시. 화면이 부르는 함수 이름(`tryLogin`, `getGroupedVideoList`, `getStatsData`, `getReviewTargets`)을 같은 계약으로 실행합니다. |
| `video/tools/check_preview.py` | 배포 전 자동 점검 (운영 화면과 프리뷰 화면을 같은 학생으로 로그인해 대조) |

## 왜 Apps Script로 그대로 못 넘기나 (확인 결과)

운영 웹앱은 `doGet`만 있고 `doPost`가 없습니다.

- `POST /exec` → `Error: Script function not found: doPost` (실측)
- `GET /exec?action=tryLogin&args=...` → `doGet`이 `e.parameter.vid`만 읽으므로 파라미터는 무시되고 화면 HTML만 돌아옵니다 (실측)
- Apps Script는 CORS 헤더를 주지 않으므로 브라우저에서 직접 호출하는 것도 불가능

그래서 **프로젝트 파일을 고치지 않고** 붙이는 방법은 없습니다. 대신 이 프리뷰는
같은 스프레드시트(`12DaiejaRu03UV5amGV2CY-prOH8svb2r1hd1F_ibxzE`)를 gviz CSV로 읽어
`Code.gs`의 로직(로그인·강의목록·랭킹·5일차/12일차 복습)을 1:1로 옮겼습니다.
덕분에 **읽기는 실제 데이터로 동작**하지만,

- **쓰기(시청완료·문제지 인쇄·질문·완전해결)는 저장되지 않습니다.** (화면에는 1회 안내 문구가 뜸)
- 데이터는 이 프록시 서버가 시트를 직접 읽어 옵니다. 시트의 공유 범위 설정이 바뀌면 함께 멈춥니다.

쓰기까지 실제로 연결하려면 Apps Script `Code.gs`에 JSON 입구 함수 1개(`doPost`)를 더하고
새 버전으로 배포해야 합니다 → **원장님 승인 사항**(이 프리뷰에는 넣지 않았습니다).

## 배포 절차 (프리뷰만)

`main`은 건드리지 않습니다. 프리뷰 브랜치 → 프리뷰 URL → 점검 통과 → (나중에 원장님 승인 후) 병합.

```bash
# 1) 작업 브랜치
git checkout -b video-preview        # 이미 있으면 checkout 만

# 2) 배포 전 정적 확인 (학생 정보 없이)
python3 video/tools/check_preview.py --help   # 실행 옵션 확인

# 3) 프리뷰 배포 (버셀 깃 연동: 브랜치 push = 프리뷰 배포)
git push origin video-preview

# 4) 프리뷰 주소로 자동 점검 — 반드시 통과해야 다음 단계
VIDEO_TEST_NAME=... VIDEO_TEST_ID=... \
python3 video/tools/check_preview.py \
  --preview https://<branch>-<project>.vercel.app/video/ \
  --live https://script.google.com/macros/s/AKfycbyy4vL-1KwNGwTb_ZD7P28eLjKR4gN_E6ShGCS3eoKGhEjGGNZkrf-YXkitzwc1UBkN/exec \
  --shots out/check
#    종료코드 0 = 전 항목 동일 / 1 = 다름·에러 → 배포 중단, 병합 금지
```

점검 항목: 로그인 성공 · 단원 카드(개수·이름·순서·완료수) · 전 단원 강의 목록(개수·번호·제목·아이콘·PDF배지)
· 복습 5일차/12일차(개수·제목·순서) · 통계·랭킹 · 콘솔 에러 0건 · noindex 존재.

테스트 학생 정보는 저장소에 넣지 않습니다(공개 저장소). 실행할 때 환경변수로 넘깁니다.

## 이 프리뷰를 보려면

이 프로젝트는 프리뷰 배포에 Vercel Authentication(배포 보호)이 켜져 있어, 외부에서 열면
Vercel 로그인으로 넘어갑니다. 보는 사람은 GitHub 계정으로 Vercel에 한 번 로그인하면 되고,
프로젝트 설정에서 배포 보호를 끄면 URL을 아는 누구나 열 수 있습니다(프로덕션은 영향 없음).

## 검색 노출 방지

- `video/index.html` 의 `<meta name="robots" content="noindex, nofollow">`
- `vercel.json` 의 `/video`, `/video/(.*)`, `/api/video/(.*)` → `X-Robots-Tag: noindex, nofollow`
- `robots.txt`·`sitemap.xml` 은 손대지 않았습니다(홈페이지 색인에 영향 없음).

## 되돌리기

프리뷰 브랜치를 지우면(`git push origin --delete video-preview`) 프리뷰 배포만 사라집니다.
`main`과 운영 Apps Script 배포(v175)는 이 작업에서 전혀 변경되지 않았습니다.
