#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
/video 자동 점검 — 배포 전 관문

같은 학생으로 ① 운영 화면(Apps Script)과 ② 프리뷰 화면(/video)에 각각 로그인해서
화면에 실제로 그려진 값을 뽑아 대조합니다. 아래가 전부 통과해야 exit 0 입니다.

  [ ] 프리뷰 로그인 성공 (대시보드 진입, 이름 표시)
  [ ] 단원 카드: 개수·이름·순서·완료수·% 동일
  [ ] 강의 목록: 단원별 개수·번호·제목·아이콘·문제지배지 동일 (전 단원)
  [ ] 복습 목록: 개수와 5일차/12일차 구분·제목 동일
  [ ] 랭킹·통계: 수강 수·등급·다음 목표·랭킹 3명 동일
  [ ] 프리뷰 콘솔 에러 0건
  [ ] 검색 노출 방지(meta robots noindex) 존재

사용:
  export VIDEO_TEST_NAME=...   VIDEO_TEST_ID=...
  python3 video/tools/check_preview.py \
      --preview https://<preview>.vercel.app/video/ \
      [--live https://script.google.com/macros/s/.../exec] [--shots out/] [--width 1024 --height 768]

  --live 를 주지 않으면 저장된 기준값(video/tools/baseline.json)과 비교합니다.
  기준값을 만들려면:  python3 video/tools/check_preview.py --write-baseline --preview <운영URL>
"""
import argparse, json, os, sys, time

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    sys.exit("playwright 가 필요합니다:  pip install playwright && playwright install chromium")

HERE = os.path.dirname(os.path.abspath(__file__))
BASELINE = os.path.join(HERE, "baseline.json")
CHROME = os.environ.get("CHROME_PATH") or None  # 비우면 playwright 기본 크로미움

SCREEN_JS = """() => {
  const T = el => el ? el.innerText.trim() : null;
  const cards = Array.from(document.querySelectorAll('#dashboard-area .cat')).map(c => ({
    name: T(c.querySelector('.tn-name')),
    percent: T(c.querySelector('.pc')),
    cnt: T(c.querySelector('.cnt'))
  }));
  const review = Array.from(document.querySelectorAll('#review-list .ritem')).map(r => ({
    day: T(r.querySelector('.day')),
    title: T(r.querySelector('.rtitle'))
  }));
  const rank = sel => Array.from(document.querySelectorAll(sel + ' .rk')).map(r => ({
    pos: T(r.querySelector('.pos')), name: T(r.querySelector('.nm')), ct: T(r.querySelector('.ct'))
  }));
  return {
    user: T(document.getElementById('user-name-top')) || T(document.getElementById('user-display-name')),
    stats: {
      main: T(document.getElementById('main-stats-text')),
      tier: T(document.getElementById('tier-text')),
      next: T(document.getElementById('next-text')),
      ring: T(document.getElementById('ring-count')),
      badge: T(document.getElementById('user-badge'))
    },
    cards, review,
    rankStudy: rank('#rank-list-study'),
    rankPassion: rank('#rank-list-passion')
  };
}"""

LIST_JS = """() => ({
  title: (document.getElementById('cat-title') || {}).innerText,
  sub: (document.getElementById('cat-sub') || {}).innerText,
  prog: (document.getElementById('cat-prog') || {}).innerText,
  footDone: (document.getElementById('foot-done') || {}).innerText,
  footLeft: (document.getElementById('foot-left') || {}).innerText,
  rows: Array.from(document.querySelectorAll('#list-area .it')).map(r => ({
    no: (r.querySelector('.no') || {}).innerText,
    ic: (r.querySelector('.ic') || {}).innerText,
    title: (r.querySelector('.tt') || {}).innerText,
    tg: !!r.querySelector('.tg'),
    play: !!r.querySelector('.play')
  }))
})"""


def app_frame(page, timeout=30):
    end = time.time() + timeout
    while time.time() < end:
        for f in page.frames:
            try:
                if f.evaluate("() => !!document.getElementById('login-section')"):
                    return f
            except Exception:
                pass
        page.wait_for_timeout(250)
    return None


def wait_ready(page, frame, timeout=45):
    """카드·복습·통계가 모두 자리잡을 때까지 (화면 표시 완료 시점)"""
    end = time.time() + timeout
    while time.time() < end:
        try:
            st = frame.evaluate(
                "() => { const d=document.getElementById('dashboard-section');"
                " const s=document.getElementById('main-stats-text');"
                " const r=document.getElementById('review-area');"
                " return { dash: !!(d && d.classList.contains('active')),"
                "  cards: document.querySelectorAll('#dashboard-area .cat').length,"
                "  stats: s ? !/불러오는/.test(s.innerText) : false,"
                "  rev: (r && getComputedStyle(r).display !== 'none') ? document.querySelectorAll('#review-list .ritem').length : -1 }; }")
            if st["dash"] and st["stats"] and (st["cards"] > 0) and st["rev"] >= 0:
                return True
        except Exception:
            pass
        page.wait_for_timeout(200)
    return False


def collect(url, name, sid, width, height, shots=None, tag="x"):
    out = {"url": url, "errors": [], "timings": []}
    with sync_playwright() as p:
        kw = {"args": ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"]}
        if CHROME:
            kw["executable_path"] = CHROME
        b = p.chromium.launch(**kw)
        ctx = b.new_context(viewport={"width": width, "height": height}, locale="ko-KR")
        page = ctx.new_page()
        page.on("pageerror", lambda e: out["errors"].append("pageerror: " + str(e)[:200]))
        page.on("console", lambda m: out["errors"].append("console: " + m.text[:200]) if m.type == "error" else None)

        for i in range(3):
            t0 = time.time()
            page.goto(url, wait_until="domcontentloaded", timeout=90000)
            frame = app_frame(page)
            if not frame:
                out["login_ok"] = False
                break
            # Apps Script 상단 안내 배너("이 애플리케이션은 ...") 닫기 — 화면 비교를 가리지 않도록
            try:
                page.click("text=닫기", timeout=1500)
            except Exception:
                pass
            saved = False
            try:
                saved = bool(frame.evaluate("() => { try { return !!localStorage.getItem('runmath_video_login'); } catch(e) { return false; } }"))
            except Exception:
                pass
            if not saved:
                frame.wait_for_selector("#inputName", timeout=20000)
                frame.fill("#inputName", name)
                frame.fill("#inputId", str(sid))
                frame.click("#loginBtn", timeout=15000)
            ok = wait_ready(page, frame)
            out["timings"].append(round(time.time() - t0, 2))
            out["login_ok"] = ok
            if not ok:
                break

        if not out.get("login_ok"):
            if shots:
                os.makedirs(shots, exist_ok=True)
                page.screenshot(path=os.path.join(shots, "fail_%s.png" % tag))
            ctx.close(); b.close()
            return out

        out["screen"] = frame.evaluate(SCREEN_JS)
        out["noindex"] = frame.evaluate("() => { const m=document.querySelector('meta[name=robots]'); return !!m && /noindex/i.test(m.content); }")
        out["rpc"] = frame.evaluate("() => window.__VIDEO_RPC || null")

        lists = {}
        for c in out["screen"]["cards"]:
            cat = c["name"]
            frame.evaluate("(cat) => { const el=Array.from(document.querySelectorAll('#dashboard-area .cat'))"
                           ".find(x=>x.querySelector('.tn-name').innerText.trim()===cat); if(el) el.click(); }", cat)
            page.wait_for_timeout(200)
            lists[cat] = frame.evaluate(LIST_JS)
            frame.evaluate("() => { const b=document.querySelector('#list-section .back'); if(b) b.click(); }")
            page.wait_for_timeout(120)
        out["lists"] = lists

        if shots:
            os.makedirs(shots, exist_ok=True)
            frame.evaluate("() => window.scrollTo(0,0)")
            page.wait_for_timeout(300)
            page.screenshot(path=os.path.join(shots, "dash_%s.png" % tag))
            if out["screen"]["review"]:
                frame.evaluate("() => { const a=document.getElementById('review-area'); if(a) a.scrollIntoView({block:'center'}); }")
                page.wait_for_timeout(300)
                page.screenshot(path=os.path.join(shots, "review_%s.png" % tag))
            first = out["screen"]["cards"][0]["name"]
            frame.evaluate("(c) => { const el=Array.from(document.querySelectorAll('#dashboard-area .cat'))"
                           ".find(x=>x.querySelector('.tn-name').innerText.trim()===c); if(el) el.click(); }", first)
            page.wait_for_timeout(400)
            page.screenshot(path=os.path.join(shots, "list_%s.png" % tag))
        ctx.close(); b.close()
    return out


# ----------------------------------------------------------------------
def cmp(label, a, b, problems, infos):
    if a == b:
        infos.append("%-34s 동일  %s" % (label, short(a)))
    else:
        problems.append("%-34s 다름\n     운영: %s\n     프리뷰: %s" % (label, short(a), short(b)))


def short(v, n=110):
    s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
    return s if len(s) <= n else s[: n - 1] + "…"


def java_hash(s):
    h = 0
    for ch in s:
        h = (31 * h + ord(ch)) & 0xFFFFFFFF
    return h - 2 ** 32 if h >= 2 ** 31 else h


def java_bucket(s, n):
    cap = 16
    while n > cap * 0.75:
        cap *= 2
    h = java_hash(s) & 0xFFFFFFFF
    return (h ^ (h >> 16)) & (cap - 1)


def order_equiv(a, b):
    """운영 화면은 자바 HashMap 을 거치면서 같은 해시 버킷에 들어간 단원끼리
    호출마다 순서가 바뀝니다(실측). 그래서 '버킷 순서 + 버킷 안 이름 집합'으로 비교합니다."""
    if len(a) != len(b):
        return False, "개수 다름"
    ba = [java_bucket(x, len(a)) for x in a]
    bb = [java_bucket(x, len(b)) for x in b]
    if ba != bb:
        return False, "버킷 순서 다름"
    groups = {}
    for bucket, name in zip(ba, a):
        groups.setdefault(bucket, set()).add(name)
    for bucket, name in zip(bb, b):
        if name not in groups.get(bucket, set()):
            return False, "버킷 안 이름 다름"
    collided = len(set(ba)) != len(ba)
    return True, ("버킷 순서까지 동일" if not collided else "동일(같은 버킷 단원은 운영에서도 순서가 바뀜)")


def compare(live, mine):
    problems, infos = [], []
    if not mine.get("login_ok"):
        problems.append("프리뷰 로그인 실패 (대시보드 진입 못함)")
        return problems, infos
    infos.append("%-34s 성공 (화면 표시까지 %s초)" % ("프리뷰 로그인", mine["timings"][0]))
    L, M = live["screen"], mine["screen"]

    cmp("단원 카드 개수", len(L["cards"]), len(M["cards"]), problems, infos)
    cmp("단원 이름 집합", sorted(c["name"] for c in L["cards"]), sorted(c["name"] for c in M["cards"]), problems, infos)
    ok_order, order_note = order_equiv([c["name"] for c in L["cards"]], [c["name"] for c in M["cards"]])
    if ok_order:
        infos.append("%-34s 동일  %s" % ("단원 순서", order_note))
    else:
        problems.append("%-34s 다름\n     운영: %s\n     프리뷰: %s" % (
            "단원 순서", [c["name"] for c in L["cards"]], [c["name"] for c in M["cards"]]))
    cmp("단원별 완료수·%", {c["name"]: (c["cnt"], c["percent"]) for c in L["cards"]},
        {c["name"]: (c["cnt"], c["percent"]) for c in M["cards"]}, problems, infos)
    cmp("복습 항목 수", len(L["review"]), len(M["review"]), problems, infos)
    cmp("복습 5일차 수", sum(1 for r in L["review"] if r["day"] == "5일차"),
        sum(1 for r in M["review"] if r["day"] == "5일차"), problems, infos)
    cmp("복습 12일차 수", sum(1 for r in L["review"] if r["day"] == "12일차"),
        sum(1 for r in M["review"] if r["day"] == "12일차"), problems, infos)
    cmp("복습 제목·순서", [(r["day"], r["title"]) for r in L["review"]],
        [(r["day"], r["title"]) for r in M["review"]], problems, infos)
    cmp("통계(수강 수·등급·다음목표)", L["stats"], M["stats"], problems, infos)
    cmp("공부 랭킹 3명", L["rankStudy"], M["rankStudy"], problems, infos)
    cmp("질문 랭킹 3명", L["rankPassion"], M["rankPassion"], problems, infos)

    total_l = total_m = 0
    for cat in live["lists"]:
        lr = live["lists"][cat]["rows"]
        mr = (mine["lists"].get(cat) or {}).get("rows", [])
        total_l += len(lr); total_m += len(mr)
        cmp("목록 [%s] 개수·번호·제목·표식" % cat, lr, mr, problems, infos)
    cmp("강의 전체 개수", total_l, total_m, problems, infos)
    cmp("목록 머리말(완료/남음)", {c: (v["sub"], v["prog"], v["footDone"], v["footLeft"]) for c, v in live["lists"].items()},
        {c: (v["sub"], v["prog"], v["footDone"], v["footLeft"]) for c, v in mine["lists"].items()}, problems, infos)

    if mine.get("noindex"):
        infos.append("%-34s 있음" % "검색 노출 방지(noindex)")
    else:
        problems.append("검색 노출 방지(noindex) 없음 — <meta name=robots> 확인")
    errs = [e for e in mine["errors"]]
    if errs:
        problems.append("프리뷰 콘솔 에러 %d건\n     %s" % (len(errs), "\n     ".join(errs[:6])))
    else:
        infos.append("%-34s 0건" % "프리뷰 콘솔 에러")
    return problems, infos


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--preview", required=True)
    ap.add_argument("--live", default=None)
    ap.add_argument("--name", default=os.environ.get("VIDEO_TEST_NAME"))
    ap.add_argument("--id", default=os.environ.get("VIDEO_TEST_ID"))
    ap.add_argument("--shots", default=None)
    ap.add_argument("--width", type=int, default=1024)
    ap.add_argument("--height", type=int, default=768)
    ap.add_argument("--write-baseline", action="store_true")
    a = ap.parse_args()

    if not a.name or not a.id:
        sys.exit("테스트 학생 이름/등원번호가 필요합니다 (VIDEO_TEST_NAME / VIDEO_TEST_ID).")

    tag = "%dx%d" % (a.width, a.height)
    print("· 프리뷰 수집:", a.preview)
    mine = collect(a.preview, a.name, str(a.id), a.width, a.height, a.shots, "preview_" + tag)

    if a.write_baseline:
        json.dump({"captured": time.strftime("%Y-%m-%d %H:%M:%S"), "screen": mine.get("screen"), "lists": mine.get("lists")},
                  open(BASELINE, "w"), ensure_ascii=False, indent=1)
        print("기준값 저장:", BASELINE)
        return 0

    if a.live:
        print("· 운영 수집:", a.live)
        live = collect(a.live, a.name, str(a.id), a.width, a.height, a.shots, "live_" + tag)
        if not live.get("login_ok"):
            sys.exit("운영 화면 로그인 실패 — 점검을 진행할 수 없습니다.")
    else:
        if not os.path.exists(BASELINE):
            sys.exit("기준값이 없습니다. --live 로 운영 화면과 비교하거나 --write-baseline 으로 만드세요.")
        base = json.load(open(BASELINE))
        live = {"screen": base["screen"], "lists": base["lists"], "login_ok": True, "timings": ["-"]}

    problems, infos = compare(live, mine)
    print("\n".join("  ✔ " + s for s in infos))
    print()
    if problems:
        print("✗ 점검 실패 %d건\n" % len(problems))
        for p in problems:
            print("  ✗ " + p)
        return 1
    print("✓ 모든 항목 동일 — 배포 가능")
    return 0


if __name__ == "__main__":
    sys.exit(main())
