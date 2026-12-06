# /video — 동영상 강의실 (Vercel 운영)

운영 중인 Apps Script 화면(`동영상웹스크립트` v176)을 그대로 Vercel로 옮긴 화면입니다.
홈페이지(`runmath-suwan.vercel.app`)와 파일은 분리되어 있고, 아래 경로만 씁니다.

| 경로 | 내용 |
|---|---|
| `video/index.html` | 화면. `Index_v175.html`에서 CSS·HTML·JS 본문은 그대로 두고, `google.script.run` 호출을 프록시로 보내는 호환 레이어만 앞에 붙였습니다. |
| `api/video/rpc.js` | 프록시. 화면이 부르는 함수 이름을 같은 계약으로 실행합니다. 환경값이 있으면 Apps Script `doPost`로 그대로 넘깁니다. |
| `video/tools/check_preview.py` | 배포 전 자동 점검 (운영 화면과 /video 화면을 같은 학생으로 로그인해 대조) |

## 실행 경로

1. **Apps Script 경유(운영)** — `VIDEO_APPS_URL` + `VIDEO_APPS_KEY` 가 설정되어 있으면
   `동영상웹스크립트`의 `doPost`(JSON 입구)를 호출합니다. 읽기·쓰기 모두 원본 `Code.gs` 함수가
   그대로 실행되므로 **시청완료 · 문제지 인쇄 요청 · 질문 · 복습 완전해결이 실제로 저장**됩니다.
2. **시트 직접 읽기(대체)** — 위 두 값이 없을 때의 예전 방식. gviz CSV로 같은 스프레드시트를 읽어
   읽기만 흉내 냅니다. 쓰기는 저장되지 않으며, 그 상태에서는 화면이 성공을 흉내 내지 않고
   `쓰기 입구가 설정되지 않았습니다` 오류를 돌려줍니다.

`VIDEO_APPS_URL`은 운영 웹앱 `/exec` 주소, `VIDEO_APPS_KEY`는 `Code.gs`의 `POST_KEY`와 같은 값입니다.
두 값 모두 Vercel 프로젝트 환경변수(Production·Preview)에 넣습니다. 값을 바꾸면 재배포해야 반영됩니다.

## 읽기 응답의 단원 순서

Apps Script는 함수 반환값을 자바 HashMap에 담아 브라우저로 보내므로 운영 화면의 단원 카드 순서가
시트 순서가 아니라 해시 버킷 순서입니다. 프록시는 같은 순서가 되도록 `getGroupedVideoList` 응답을
같은 규칙(`javaHashMapOrder`)으로 재배열합니다. (`video/tools/check_preview.py`가 이 순서까지 대조합니다.)

## 배포 절차

```bash
# 1) 배포 전 정적 확인 + 실제 대조 (환경변수는 실행할 때 넘깁니다)
VIDEO_TEST_NAME=... VIDEO_TEST_ID=... \
python3 video/tools/check_preview.py \
  --preview https://runmath-suwan.vercel.app/video/ \
  --live https://script.google.com/macros/s/AKfycb.../exec \
  --shots out/check
#    종료코드 0 = 전 항목 동일 / 1 = 다름·에러 → 배포 중단

# 2) main 병합 = 프로덕션 배포 (버셀 깃 연동)
```

점검 항목: 로그인 성공 · 단원 카드(개수·이름·순서·완료수) · 전 단원 강의 목록(개수·번호·제목·아이콘·PDF배지)
· 복습 5일차/12일차(개수·제목·순서) · 통계·랭킹 · 콘솔 에러 0건 · noindex 존재.

테스트 학생 정보는 저장소에 넣지 않습니다(공개 저장소). 실행할 때 환경변수로 넘깁니다.

## 검색 노출 방지

- `video/index.html` 의 `<meta name="robots" content="noindex, nofollow">`
- `vercel.json` 의 `/video`, `/video/(.*)`, `/api/video/(.*)` → `X-Robots-Tag: noindex, nofollow`
- `robots.txt`·`sitemap.xml` 은 손대지 않았습니다(홈페이지 색인에 영향 없음).

## 되돌리기

- 화면만: `main`을 이 병합 직전 커밋으로 되돌리거나 Vercel에서 이전 배포를 Promote.
- 데이터 경로: Vercel 환경변수 `VIDEO_APPS_URL`·`VIDEO_APPS_KEY`를 지우면 예전(시트 직접 읽기) 동작으로
  돌아갑니다. 단, 스프레드시트를 비공개로 바꾼 뒤에는 그 경로로는 읽히지 않습니다.
- Apps Script: 배포 관리 → 수정 → **버전 175** 선택 → 배포 (URL 그대로, doPost 이전 상태).
