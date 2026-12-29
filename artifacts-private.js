/* ===== Wasabi AI Room 공방 작업 탭 v2 (비공개 · 대표님/티파 전용) =====
   - 기존 '컨펌/산출물' 탭의 모든 기능(버전 폴딩, 승인/수정 요청/상태 이동, 링크·미리보기·라이트박스, 산출물 추가) 보존.
   - v2 3탭 개편의 '작업' 탭: 컨펌 대기 N건 고정 버튼 · 휴지통 N · 4필터(진행중/산출물/아이디어/보류)
     · 원본 1건 상태 이동 · 되돌리기(Undo) · 휴지통(복구 가능) · 변경 이력 · 🔒 직원 자동 업데이트 잠금.
   - 아이디어도 같은 /revenue/artifacts/items 에 stage:"idea" 원본 1건으로 저장한다(기존 데이터와 호환).
   - 데이터는 wasabi-ai-room-test 비공개 RTDB(/revenue/artifacts)에서만 읽고, 로그인(대표님/티파) 후에만 불러온다. */
(function () {
  "use strict";

  var CEO_EMAIL = "chows74@gmail.com";
  var TIFA_EMAIL = "tifa@wasabi-room.local";
  var DATA_PATH = "revenue/artifacts";
  var PREVIEWS_PATH = DATA_PATH + "/previews";
  var FOLDER_URL = "https://github.com/wasabi-cho/last-parcel-work";
  var FOLDER_LABEL = "🐙 GitHub 작업 저장소 열기";
  var CHAT_DB_URL = "https://wasabi-ai-room-default-rtdb.firebaseio.com";

  // 기존 4단계(progress/confirm/hold/done)에 아이디어(idea)를 더했다. 기존 레코드는 손대지 않고 그대로 매핑한다.
  var STAGES = [
    { key: "progress", label: "진행중" },
    { key: "confirm", label: "컨펌 대기" },
    { key: "hold", label: "보류" },
    { key: "done", label: "산출물" }
  ];
  // QA 보완 3: stage 누락·정의 외 값은 '컨펌 대기'로 합산하지 않고 '미분류/확인 필요'로 분리한다.
  var UNCLASSIFIED = "unclassified";
  var STAGE_LABEL = { idea: "아이디어", progress: "진행중", confirm: "컨펌 대기", done: "산출물", hold: "보류", trash: "휴지통", unclassified: "미분류/확인 필요" };
  var STAGE_SHORT = { idea: "아이디어", progress: "진행중", confirm: "컨펌", done: "산출물", hold: "보류", unclassified: "미분류" };
  var STAGE_KEYS = ["idea", "progress", "confirm", "done", "hold"]; // 상세 모달 상태 이동 버튼 순서
  var STAGE_ORDER = { progress: 0, confirm: 1, hold: 2, done: 3, idea: 4, unclassified: 5 };
  var STAGE_ICON_DOT = { idea: "💡", progress: "🔵", confirm: "🟠", done: "🟢", hold: "⚪", trash: "🗑", unclassified: "❓" };
  // QA 보완 1·2: CEO 전용/잠금 차단 안내문
  var CEO_ONLY_APPROVE_MSG = "승인은 대표님(CEO) 계정에서만 할 수 있어요. 관리자(티파)는 컨펌 상정까지만 가능해요.";
  var CEO_ONLY_REVISION_MSG = "수정 요청은 대표님(CEO) 계정에서만 할 수 있어요. 관리자(티파)는 컨펌 상정까지만 가능해요.";
  var LOCKED_MOVE_MSG = "🔒 대표님이 잠근 카드는 대표님(CEO)만 상태를 옮길 수 있어요.";
  var LOCKED_EDIT_MSG = "🔒 대표님이 잠근 카드는 대표님(CEO)만 편집·잠금 해제할 수 있어요.";
  var CEO_ONLY_LOCK_MSG = "잠금 설정·해제는 대표님(CEO) 전용이에요.";
  var MOVE_TOAST = { progress: "진행중으로 옮겼어요", confirm: "컨펌 대기로 옮겼어요", hold: "보류로 옮겼어요", done: "산출물로 옮겼어요" };
  var REVISION_SAVED_TOAST = "수정 요청 저장 · 진행중으로 이동됨";
  var APPROVED_SAVED_TOAST = "✅ 승인 저장 · 진행중으로 이동됨";
  var NOTICE_FAIL_TOAST = "{action}은 저장됐지만 공방 알림은 못 올렸어요";
  var IDEA_CATEGORIES = ["책", "게임", "블로그", "광고", "도구", "기타"];

  // ===== v3 (2026-12-29): 산출물 접힘 · 종류 탭 · 검색 · 보관 정책 · 진행중 4건 시드 =====
  // ===== v3.1 (2026-12-29): 광고→블로그 탭 · 카드 제목/단위 정리 · 완짜랩 통 1카드 + 50호+ 모달 =====
  var DAY_MS = 24 * 60 * 60 * 1000;
  var ARCHIVE_DAYS = 90;          // 완료 90일 이상 → '지난 자료/보관함' 접기 구역 (자동 영구삭제 없음)
  var TRASH_CANDIDATE_DAYS = 30;  // 휴지통 30일 이상 → '삭제 후보' 배지 표시만 (영구삭제는 대표님 승인 없이 불가)
  var KIND_TABS = [
    { key: "all", label: "전체" },
    { key: "game", label: "게임" },
    { key: "book", label: "책" },
    { key: "ad", label: "블로그" },   // v3.1: 표시 이름만 '블로그' · 내부 키 ad 유지(기존 데이터 100% 호환)
    { key: "etc", label: "기타" }
  ];
  var KIND_BY_KEY = { game: "게임", book: "책", ad: "블로그", etc: "기타" };
  // 검색: 광고/블로그 두 이름 모두 ad 종류로 호환 매칭
  var KIND_SEARCH_ALIASES = { game: ["게임"], book: ["책", "서적", "도서"], ad: ["블로그", "광고"], etc: ["기타"] };
  // v3.1: 게임 시리즈명 · 화별 제목 표준형 《하루 끝 사건수첩》 EP.NN 〈화제목〉
  var GAME_SERIES = "《하루 끝 사건수첩》";
  var GAME_EP_NAMES = { 1: "마지막 택배", 2: "불 꺼진 사진관" };
  var GAME_EP_BY_NAME = { "마지막 택배": 1, "불 꺼진 사진관": 2 };
  // v3.1: 완짜랩 통 1카드 · 전체 보기 모달
  var WZ_SERIES_KEY = "wanzzalab";
  var WZ_CATS = ["뚝딱 도구함", "쏠쏠한 생활정보"];
  var WZ_RECENT_N = 5;     // 카드 안 최근 5호만 컴팩트 1줄 리스트
  var WZ_PAGE_SIZE = 10;   // 전체 보기 모달 10개씩 페이지네이션
  // 진행중 4건 시드 정의 — progress-seed.json 과 같은 내용(JSON이 단일 원본, 여기엔 동일 내용을 내장).
  // 편집자(대표님·관리자 티파) 버튼을 눌렀을 때만 1회 실행 · 자동 쓰기 없음.
  // v3.1: 카드 제목을 표준형으로 정리(게임=시리즈+화별 / 책=서적 N권 / 완짜랩 N호 시리즈 메타).
  var PROGRESS_SEED = [
    { key: "game_ep02", id: "art_last_parcel", aliases: ["art_last_parcel"], label: "게임 2화",
      title: "《하루 끝 사건수첩》 EP.02 〈불 꺼진 사진관〉", icon: "🎮", category: "게임",
      seriesKey: "hageun-casebook", episodeNo: 2,
      owner: "완두콩", statusDetail: "덱이 구현 확인 대기",
      next: "덱이 구현 확인 → v1.1 통합 패치본 검수",
      desc: "EP.02 〈불 꺼진 사진관〉 v1.1 통합 패치 명세 저장 완료 · 덱이 구현 확인 대기" },
    { key: "book_1", id: "art_kdp", aliases: ["art_kdp"], label: "서적 1권",
      title: "서적 1권 · Small Clues, Warm Hearts", icon: "📚", category: "책", bookNo: 1,
      owner: "뽀송이", statusDetail: "KDP 등록 전 최종 검수",
      next: "아마존 등록 확인 뒤 산출물로 이동",
      desc: "아마존 KDP 1권 · KDP 등록 전 최종 검수 (등록 가이드 QA 수정)" },
    { key: "book_2_prep", id: "art_kdp_book2_prep", aliases: ["art_kdp_book2_prep", "art_book2_prep"], label: "서적 2권 준비",
      title: "서적 2권 준비", icon: "📘", category: "책", bookNo: 2,
      owner: "뽀송이", statusDetail: "자료조사/방향성",
      next: "2번째 책 자료조사 · 방향성 정리",
      desc: "KDP 2번째 책 준비 — 자료조사·방향성 검토 단계" },
    { key: "wanzzalab_4", id: "art_wanzzalab_ep04", aliases: ["art_wanzzalab_ep04", "art_wanzzalab_4"], label: "완짜랩 4호",
      title: "완짜랩 4호 · HEIC·WEBP 변환 도구", icon: "🧰", category: "블로그",
      seriesKey: WZ_SERIES_KEY, issueNo: 4, issueTitle: "HEIC·WEBP 변환 도구", issueCategory: "뚝딱 도구함",
      owner: "티파", statusDetail: "HEIC·WEBP 변환 도구 준비",
      next: "HEIC·WEBP 변환 도구 준비 → 검수 → 12/31(목) 발행 목표",
      desc: "완짜랩 4호 HEIC·WEBP 변환 도구 (뚝딱 도구함) 준비" }
  ];

  var auth = null, db = null, opts = {};
  var user = null, role = "none";
  var items = null;      // null = 아직 불러오지 않음
  var meta = {};
  var workFilter = "progress";   // progress | done | idea | hold | confirm | trash
  var modalId = null;
  var listeners = [];
  var bound = false;
  var previewCache = {};   // key -> { state: "loading"|"ok"|"error", dataUrl, caption, w, h }
  var lightboxEl = null;
  var toastEl = null;
  var toastTimer = null;
  var actionLocks = {};   // 승인·수정 요청·상태 이동 저장 중복 클릭 방지
  var lastDenial = null; // 마지막 차단 안내(차단 사유 기록 · 검증용)
  // v3: 접힘 카드 펼침 상태 · 산출물 종류 탭 · 검색 · 시드/복원 결과
  var expandedCards = {};   // id -> true (접었다 펴도 유지 · 기본은 접힘)
  var doneKind = "all";     // 산출물 종류 탭: all | game | book | ad | etc
  var outSearchOpen = false; // 산출물 검색창 열림 여부
  var outSearchQuery = "";   // 산출물 검색어
  var seedBusy = false;
  var restoreBusy = false;
  var lastSeedResult = null;
  var lastRestoreResult = null;
  // v3.1: 완짜랩 전체 보기 모달 상태
  var wzOpen = false;
  var wzAnchorId = null;
  var wzIssues = [];       // 모달을 연 시점의 호차 목록(최신순)
  var wzQuery = "";
  var wzCat = "all";       // all | 뚝딱 도구함 | 쏠쏠한 생활정보
  var wzPage = 1;

  function $(id) { return document.getElementById(id); }

  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function escAttr(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/"/g, "&quot;")
      .replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function safeUrl(u) {
    var s = String(u || "").trim();
    return /^https?:\/\//i.test(s) ? s : "";
  }
  function extractDriveFileId(url) {
    var s = String(url || "");
    var m = /\/file\/d\/([A-Za-z0-9_-]{10,})/.exec(s)
      || /[?&]id=([A-Za-z0-9_-]{10,})/.exec(s)
      || /\/d\/([A-Za-z0-9_-]{10,})/.exec(s);
    return m ? m[1] : "";
  }
  function driveViewUrl(id) { return "https://drive.google.com/file/d/" + id + "/view?usp=sharing"; }
  function drivePreviewUrl(id) { return "https://drive.google.com/file/d/" + id + "/preview"; }
  function driveDownloadUrl(id) { return "https://drive.google.com/uc?export=download&id=" + id; }

  function roleForEmail(email) {
    var em = String(email || "").toLowerCase();
    if (em === CEO_EMAIL) return "ceo";
    if (em === TIFA_EMAIL) return "tifa";
    return "none";
  }
  function isCEO() { return role === "ceo"; }
  function isEditor() { return role === "ceo" || role === "tifa"; }
  // QA 보완 2: locked:true 기록은 비-CEO(티파·기타 편집자)에게 잠김(이동·편집·해제 불가).
  function isLockedBlocked(c) { return isLocked(c) && !isCEO(); }
  function actorLabel() {
    if (role === "ceo") return "대표님";
    if (role === "tifa") return "관리자(티파)";
    return (user && user.email) || "알 수 없음";
  }
  // QA 보완 1·2: 클라이언트 가드 차단 — 쓰기 0건, 안내 메시지만 표시·기록. (Firebase 서버 규칙은 미확인)
  function denyAction(action, message) {
    lastDenial = { action: String(action || ""), message: String(message || ""), role: role, email: (user && user.email) || "", at: Date.now() };
    showArtToast(message);
    return false;
  }

  function pad2(n) { return String(n).padStart(2, "0"); }
  function fmtHistAt(ts) {
    var n = Number(ts) || 0;
    if (!n) return "";
    var d = new Date(n);
    return pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  function fmtDate(ts) {
    var n = Number(ts) || 0;
    if (!n) return "";
    try {
      return new Date(n + 9 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, ".");
    } catch (e) { return ""; }
  }
  function stageLabel(k) {
    if (!k) return "—";
    return STAGE_LABEL[k] || String(k);
  }

  // QA 보완 3: stage 가 없거나(null/undefined) 정의 외 값이면 confirm 으로 합산하지 않고 "unclassified"(미분류/확인 필요)로 분리한다.
  function stageOf(it) {
    var s = it && it.stage;
    if (s === "progress" || s === "done" || s === "hold" || s === "confirm" || s === "idea") return s;
    return UNCLASSIFIED;
  }
  // 되돌리기(Undo)용: 미분류는 저장 stage 를 지워(null) 원래 누락 상태로 되돌린다.
  function stageWriteValue(s) { return (s === UNCLASSIFIED || !s) ? null : s; }
  function isDeleted(it) { return !!(it && it.deleted === true); }
  function isLocked(it) { return !!(it && it.locked === true); }
  function categoryOf(it) {
    var c = it && it.category ? String(it.category).trim() : "";
    return c;
  }

  // ===== v3: 산출물 종류 자동 판별 + 수동 category 필드 지원 =====
  function normKind(v) {
    var s = String(v || "").trim().toLowerCase();
    if (!s) return "";
    if (/게임|game|마지막\s*택배|last[- ]?parcel|steam|스팀|itch/.test(s)) return "game";
    if (/책|도서|서적|book|kdp|아마존|amazon|epub|원고|내지/.test(s)) return "book";
    if (/광고|ad|완짜랩|티스토리|tistory|adsense|애드센스|유튜브|youtube|블로그/.test(s)) return "ad";
    if (/기타|도구|etc|tool/.test(s)) return "etc";
    return "";
  }
  function kindTextFor(c) {
    var parts = [c.title, c.desc, c.statusDetail, c.memo, c.source, c.icon];
    (Array.isArray(c.links) ? c.links : []).forEach(function (l) { if (l) parts.push(l.label, l.url); });
    versionListOf(c).forEach(function (v) {
      if (!v) return;
      parts.push(v.label, v.title, v.desc, v.statusDetail, v.checkPoint);
      (Array.isArray(v.links) ? v.links : []).forEach(function (l) { if (l) parts.push(l.label, l.url); });
    });
    return parts.filter(Boolean).join(" ");
  }
  // 수동 category 필드가 있으면 최우선(알려진 값만) → 없으면 제목·설명·버전·링크로 자동 판별 → 기본 기타
  function kindKeyOf(it) {
    var manual = normKind(categoryOf(it));
    if (manual) return manual;
    var text = kindTextFor(it || {});
    if (/마지막\s*택배|last[- ]?parcel|게임|game\b|EP\.?\s*0?\d|스팀|steam|itch/i.test(text)) return "game";
    if (/KDP|아마존|amazon|도서|서적|원고|내지|표지|epub|출판|책/i.test(text)) return "book";
    if (/완짜랩|티스토리|tistory|AdSense|애드센스|YouTube|유튜브|블로그/i.test(text)) return "ad";
    return "etc";
  }
  function kindLabelOf(it) { return KIND_BY_KEY[kindKeyOf(it)] || "기타"; }

  // ===== v3.1: 분류 표시 이름 — 기존 저장값 '광고'는 화면에서 '블로그'로 매핑(DB 원문 유지) =====
  function displayCategoryOf(it) {
    var c = categoryOf(it);
    if (!c) return "";
    if (normKind(c) === "ad" && /광고/.test(c)) return "블로그";
    return c;
  }
  // ===== v3.1: 카드 제목 표준형 정리(표시 전용 · DB 원문은 그대로 보존) =====
  function padEp(n) { return (n < 10 ? "0" : "") + n; }
  function displayGameTitle(raw) {
    var t = String(raw || "").trim();
    if (!t) return t;
    if (t.indexOf(GAME_SERIES) !== -1) return t;
    var m = /EP\.?\s*0?(\d+)/i.exec(t);
    var ep = m ? Number(m[1]) : 0;
    var names = [];
    var re = /〈([^〉]+)〉/g, mm;
    while ((mm = re.exec(t))) names.push(String(mm[1]).trim());
    var name = (ep && GAME_EP_NAMES[ep]) ? GAME_EP_NAMES[ep] : "";
    if (!name && names.length) {
      for (var i = 0; i < names.length; i++) {
        if (GAME_EP_BY_NAME[names[i]]) { name = names[i]; if (!ep) ep = GAME_EP_BY_NAME[names[i]]; break; }
      }
    }
    if (!ep) return t;
    if (!name) name = names.length ? names[names.length - 1] : "";
    if (!name) return t;
    return GAME_SERIES + " EP." + padEp(ep) + " 〈" + name + "〉";
  }
  function displayBookTitle(it) {
    var t = String((it && it.title) || "").trim();
    if (!t) return t;
    if (/^서적\s*\d+\s*권/.test(t)) return t;
    var no = null;
    var m = /(?:서적\s*|KDP\s*|아마존\s*KDP\s*)?0?(\d+)\s*권/.exec(t);
    if (m) no = Number(m[1]);
    if (no == null && Number(it.bookNo) > 0) no = Number(it.bookNo);
    var name = "";
    var a = /〈([^〉]+)〉/.exec(t) || /《([^》]+)》/.exec(t);
    if (a) name = String(a[1]).trim();
    if (!name) {
      var vtext = versionListOf(it).map(function (v) { return String((v && (v.label || v.title)) || ""); }).join(" ");
      var pool = [t, String(it.desc || ""), String(it.statusDetail || ""), vtext].join(" ");
      var p = /\(([A-Za-z][^()]{2,48})\)/.exec(pool);
      if (p) name = String(p[1]).trim();
    }
    if (/준비/.test(t) && !name) return no ? ("서적 " + no + "권 준비") : t;
    if (no == null && !/KDP|아마존|서적|도서|책/i.test(t)) return t;
    if (no == null) no = 1;
    return name ? ("서적 " + no + "권 · " + name) : ("서적 " + no + "권");
  }
  function displayTitleOf(it) {
    if (!it) return "";
    var raw = String(it.title || "");
    var kk = kindKeyOf(it);
    var out = raw;
    if (kk === "game") out = displayGameTitle(raw);
    else if (kk === "book") out = displayBookTitle(it);
    return out || raw || "(제목 없음)";
  }

  // ===== v3.1: 완짜랩 시리즈 — 통 1카드 · 호차 메타 (DB 무변경 · 기존 ID 보존) =====
  function allLinksOf(it) {
    var out = [];
    if (!it) return out;
    (Array.isArray(it.links) ? it.links : []).forEach(function (l) { if (l && typeof l === "object") out.push(l); });
    versionListOf(it).forEach(function (v) {
      if (v && Array.isArray(v.links)) v.links.forEach(function (l) { if (l && typeof l === "object") out.push(l); });
    });
    return out;
  }
  function isWzIssue(it) {
    if (!it || isDeleted(it)) return false;
    if (String(it.seriesKey || "") === WZ_SERIES_KEY) return true;
    var links = allLinksOf(it);
    var linkText = links.map(function (l) { return String(l.url || ""); }).join(" ");
    var hasTistory = /tistory\.com/i.test(linkText);
    var text = [it.title, it.desc, it.statusDetail, it.category, it.progressLabel, it.memo, it.source].join(" ");
    if (/완짜랩/.test(text)) {
      if (kindKeyOf(it) !== "ad") return false;
      return true;
    }
    return hasTistory && /wanzza/i.test(text + " " + linkText) && kindKeyOf(it) === "ad";
  }
  function isWzAnchor(it) {
    if (!it) return false;
    if (it.seriesAnchor === true) return true;
    return String(it.title || "").trim() === "완짜랩";
  }
  function wzIssueNoOf(it) {
    if (!it) return null;
    if (Number(it.issueNo) > 0) return Number(it.issueNo);
    var t = String(it.title || "");
    var m = /완짜랩\s*0?(\d+)\s*호/.exec(t);
    if (m) return Number(m[1]);
    var links = allLinksOf(it);
    for (var i = 0; i < links.length; i++) {
      var tm = /tistory\.com\/(\d+)/i.exec(String(links[i].url || ""));
      if (tm) return Number(tm[1]);
    }
    var dm = /완짜랩\s*0?(\d+)\s*호/.exec([it.desc, it.statusDetail, it.progressLabel].join(" "));
    if (dm) return Number(dm[1]);
    return null;
  }
  function wzIssueLinkOf(it) {
    var links = allLinksOf(it);
    for (var i = 0; i < links.length; i++) {
      var u = safeUrl(links[i].url);
      if (u && /tistory\.com/i.test(u)) return { label: String(links[i].label || "티스토리 글"), url: u };
    }
    return null;
  }
  function wzIssueCatOf(it) {
    var c = String(it.issueCategory || "").trim();
    if (WZ_CATS.indexOf(c) !== -1) return c;
    var cat = String(it.category || "").trim();
    if (WZ_CATS.indexOf(cat) !== -1) return cat;
    var vs = versionListOf(it).map(function (v) {
      return [v && v.label, v && v.title, v && v.desc, v && v.statusDetail].join(" ");
    }).join(" ");
    var text = [it.title, it.desc, it.statusDetail, it.progressLabel, vs].join(" ");
    for (var i = 0; i < WZ_CATS.length; i++) if (text.indexOf(WZ_CATS[i]) !== -1) return WZ_CATS[i];
    if (/변환|계산기|합산기|도구|생성기|체크리스트|양식|템플릿|합본|미리보기|편집기|정리기/.test(text)) return "뚝딱 도구함";
    if (/생활 ?정보|꿀팁|확인법|총정리|가이드|비교|절약|아끼/.test(text)) return "쏠쏠한 생활정보";
    return "";
  }
  function wzIssueNameOf(it, no) {
    var ex = String(it.issueTitle || it.toolName || "").trim();
    if (ex) return ex;
    var raw = String(it.title || "").trim();
    var cleaned = raw
      .replace(/^완짜랩\s*\d*\s*호?\s*[·:\-–—|]?\s*/, "")
      .replace(/^(초안|발행\s*글|발행본|공개\s*글)\s*[·:\-–—|]?\s*/, "")
      .replace(/\s*[\(（]?\s*(미발행|발행\s*글|발행본|공개\s*글|초안)\s*[\)）]?\s*$/g, "")
      .trim();
    if (cleaned && cleaned !== "완짜랩") return cleaned;
    var d = String(it.desc || "").trim();
    d = d.replace(/^완짜랩\s*\d+\s*호\s*/, "").split(/\s*[·(（|]\s*/)[0].trim();
    if (d) return d;
    var sd = String(it.statusDetail || "").trim().split(/\s*·\s*/)[0].trim();
    if (sd) return sd;
    return no ? ("완짜랩 " + no + "호") : (raw || "완짜랩");
  }
  function wzIssueOf(it) {
    var no = wzIssueNoOf(it);
    var link = wzIssueLinkOf(it);
    return {
      id: it.id, no: no, name: wzIssueNameOf(it, no), cat: wzIssueCatOf(it),
      date: doneDateOf(it), dateLabel: fmtDate(doneDateOf(it)),
      url: link ? link.url : "", linkLabel: link ? link.label : ""
    };
  }
  // 완료(done) 목록에서 완짜랩 호차를 모아 '통 1카드' 그룹으로 묶는다(DB 무변경 · 기존 ID 보존).
  function buildWzGroup(doneList) {
    var members = (doneList || []).filter(function (it) { return stageOf(it) === "done" && isWzIssue(it); });
    if (!members.length) return null;
    var rows = members.map(function (it) { return { it: it, issue: wzIssueOf(it) }; });
    rows.sort(function (a, b) {
      var na = a.issue.no, nb = b.issue.no;
      if (na != null && nb != null && na !== nb) return nb - na;
      if (na == null && nb != null) return 1;
      if (na != null && nb == null) return -1;
      return (b.issue.date || 0) - (a.issue.date || 0);
    });
    var anchorRow = null;
    for (var i = 0; i < rows.length; i++) if (isWzAnchor(rows[i].it)) { anchorRow = rows[i]; break; }
    if (!anchorRow) anchorRow = rows[0]; // 통 카드 대표 = 최신 호(또는 제목 '완짜랩'인 기존 카드)
    var latest = rows[0];
    var latestDone = 0;
    rows.forEach(function (r) { if ((r.issue.date || 0) > latestDone) latestDone = r.issue.date || 0; });
    return {
      anchor: anchorRow.it, anchorId: anchorRow.it.id,
      issues: rows.map(function (r) { return r.issue; }),
      items: rows.map(function (r) { return r.it; }),
      count: rows.length, latest: latest.issue, latestDone: latestDone
    };
  }
  // v3.1: 산출물 화면 단위 — 완짜랩은 통 1카드, 나머지는 레코드 1개 = 카드 1개
  function doneDisplayUnits() {
    var list = filterWorkList(itemsList(), "done"); // 최신순(doneDateOf ↓)
    var wzItems = [], rest = [];
    list.forEach(function (it) { if (isWzIssue(it)) wzItems.push(it); else rest.push(it); });
    var units = rest.map(function (it) {
      return { type: "item", id: it.id, item: it, kind: kindKeyOf(it), doneDate: doneDateOf(it) };
    });
    var g = buildWzGroup(wzItems);
    if (g) units.push({ type: "wz", id: g.anchorId, group: g, kind: "ad", doneDate: g.latestDone });
    units.sort(function (a, b) { return (b.doneDate || 0) - (a.doneDate || 0); });
    return units;
  }
  function unitHaystack(u) {
    if (u.type === "wz") {
      var parts = ["완짜랩", "블로그", "광고", u.group.count + "호"];
      u.group.issues.forEach(function (iss) {
        parts.push(iss.no ? (iss.no + "호") : "", iss.name, iss.cat, iss.dateLabel, iss.url, iss.linkLabel);
      });
      u.group.items.forEach(function (it) { parts.push(searchHaystackOf(it)); });
      return parts.filter(Boolean).join(" \n ").toLowerCase();
    }
    return (searchHaystackOf(u.item) + " \n " + (KIND_SEARCH_ALIASES[u.kind] || []).join(" ")).toLowerCase();
  }
  function unitMatchesQuery(u, q) {
    var s = String(q || "").trim().toLowerCase();
    if (!s) return true;
    return unitHaystack(u).indexOf(s) !== -1;
  }
  function isArchivedUnit(u) {
    var t = Number(u && u.doneDate) || 0;
    return !!t && (Date.now() - t) >= ARCHIVE_DAYS * DAY_MS;
  }
  function kindCountsOfUnits(units) {
    var kc = { all: units.length, game: 0, book: 0, ad: 0, etc: 0 };
    units.forEach(function (u) { kc[u.kind] = (kc[u.kind] || 0) + 1; });
    return kc;
  }

  // ===== v3: 완료일 · 보관 정책(자동 영구삭제 없음) =====
  function doneDateOf(it) {
    if (!it) return 0;
    if (Number(it.doneAt)) return Number(it.doneAt);
    if (it.review && typeof it.review === "object" && Number(it.review.at)) return Number(it.review.at);
    var vs = versionListOf(it);
    if (vs.length && vs[0] && vs[0].review && Number(vs[0].review.at)) return Number(vs[0].review.at);
    return Number(it.updatedAt || it.createdAt || 0) || 0;
  }
  function isArchivedDone(it) {
    if (!it || isDeleted(it) || stageOf(it) !== "done") return false;
    var t = doneDateOf(it);
    return !!t && (Date.now() - t) >= ARCHIVE_DAYS * DAY_MS;
  }
  function isTrashCandidate(it) {
    if (!isDeleted(it)) return false;
    var t = Number(it.deletedAt || it.updatedAt || 0);
    return !!t && (Date.now() - t) >= TRASH_CANDIDATE_DAYS * DAY_MS;
  }
  function daysSince(ts) {
    var t = Number(ts) || 0;
    if (!t) return 0;
    return Math.max(0, Math.floor((Date.now() - t) / DAY_MS));
  }
  function latestVersionLabelOf(it) {
    var vs = versionListOf(it);
    if (vs.length && vs[0]) return String(vs[0].label || vs[0].title || "버전 1");
    return it && it.version ? String(it.version) : "—";
  }
  function mainLinkOf(it) {
    if (!it) return null;
    var arr = Array.isArray(it.links) ? it.links : [];
    if (!arr.length) {
      var vs = versionListOf(it);
      if (vs.length && Array.isArray(vs[0].links)) arr = vs[0].links;
    }
    for (var i = 0; i < arr.length; i++) {
      var l = arr[i];
      if (!l || typeof l !== "object") continue;
      var fileId = /^[A-Za-z0-9_-]{10,}$/.test(String(l.fileId || "")) ? String(l.fileId) : "";
      var url = safeUrl(l.url) || (fileId ? driveViewUrl(fileId) : "");
      if (url) return { label: String(l.label || "대표 링크"), url: url };
    }
    return null;
  }

  // ===== v3: 산출물 검색 — 제목·내용·파일명·버전 =====
  function searchHaystackOf(it) {
    var parts = [it.title, it.desc, it.statusDetail, it.next, it.checkPoint, it.memo, it.source, it.owner, it.category, it.version, it.progressLabel];
    (Array.isArray(it.links) ? it.links : []).forEach(function (l) { if (l) parts.push(l.label, l.url, l.fileId); });
    versionListOf(it).forEach(function (v) {
      if (!v) return;
      parts.push(v.label, v.title, v.desc, v.statusDetail, v.checkPoint, v.date, v.id);
      (Array.isArray(v.links) ? v.links : []).forEach(function (l) { if (l) parts.push(l.label, l.url, l.fileId); });
      (Array.isArray(v.previews) ? v.previews : []).forEach(function (p) { if (p) parts.push(p.caption); });
    });
    return parts.filter(function (x) { return x != null && x !== ""; }).map(function (x) { return String(x); }).join(" \n ").toLowerCase();
  }
  function matchesOutQuery(it, q) {
    var s = String(q || "").trim().toLowerCase();
    if (!s) return true;
    return searchHaystackOf(it).indexOf(s) !== -1;
  }

  function showNotice(text) {
    var el = $("artifactsLoginNotice");
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ""; return; }
    el.textContent = text;
    el.hidden = false;
  }

  // 카드 상태 이동(보류·완료 등) 후 1~2초 표시하는 토스트
  function showArtToast(text) {
    if (!text) return;
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.className = "art-toast";
      toastEl.id = "artToast";
      toastEl.setAttribute("role", "status");
      toastEl.setAttribute("aria-live", "polite");
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove("show"); }, 2200);
  }
  function hideArtToast() {
    clearTimeout(toastTimer);
    if (toastEl) toastEl.classList.remove("show");
  }

  // ===================== 목록 · 집계 (단일 원본 레코드 기준) =====================
  function itemsList() {
    var map = items || {};
    return Object.keys(map).map(function (id) {
      return Object.assign({ id: id }, map[id]);
    }).filter(function (it) { return it && typeof it === "object"; })
      .sort(function (a, b) {
        return (a.order || 0) - (b.order || 0) || (a.createdAt || 0) - (b.createdAt || 0);
      });
  }
  function findItem(id) {
    var map = items || {};
    var it = map[id];
    return it && typeof it === "object" ? Object.assign({ id: id }, it) : null;
  }
  function versionListOf(c) {
    return (c && Array.isArray(c.versions))
      ? c.versions.filter(function (v) { return v && typeof v === "object"; })
      : [];
  }

  // 필터별 목록: 진행중 = 진행중 + 컨펌 대기(컨펌 대기 먼저), 컨펌 대기 보기 = confirm 만, 휴지통 = deleted 만.
  function filterWorkList(all, filter) {
    if (filter === "trash") {
      return all.filter(isDeleted).slice().sort(function (a, b) { return (b.deletedAt || b.updatedAt || 0) - (a.deletedAt || a.updatedAt || 0); });
    }
    var live = all.filter(function (it) { return !isDeleted(it); });
    if (filter === "confirm") {
      return live.filter(function (it) { return stageOf(it) === "confirm"; });
    }
    if (filter === "progress") {
      return live.filter(function (it) { return stageOf(it) === "progress" || stageOf(it) === "confirm"; })
        .sort(function (a, b) {
          var pa = stageOf(a) === "confirm" ? 0 : 1;
          var pb = stageOf(b) === "confirm" ? 0 : 1;
          if (pa !== pb) return pa - pb;
          return (a.order || 0) - (b.order || 0) || (a.createdAt || 0) - (b.createdAt || 0);
        });
    }
    if (filter === "idea") {
      return live.filter(function (it) { return stageOf(it) === "idea"; })
        .sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    }
    if (filter === "done") {
      // v3: 산출물은 최신순(완료일 ↓ · 없으면 updatedAt ↓ → createdAt ↓)
      return live.filter(function (it) { return stageOf(it) === "done"; })
        .sort(function (a, b) {
          return (doneDateOf(b) - doneDateOf(a)) || ((b.updatedAt || 0) - (a.updatedAt || 0)) || ((b.createdAt || 0) - (a.createdAt || 0));
        });
    }
    return live.filter(function (it) { return stageOf(it) === filter; });
  }

  function workCounts() {
    var all = itemsList();
    var live = all.filter(function (it) { return !isDeleted(it); });
    var c = { progress: 0, done: 0, idea: 0, hold: 0, confirm: 0, trash: 0, unclassified: 0 };
    live.forEach(function (it) {
      var st = stageOf(it);
      if (st === "progress" || st === "confirm") c.progress++;
      else if (st === "done") { /* v3.1: 산출물은 완짜랩 통 1카드 등 화면 단위로 집계 */ }
      else if (st === "idea") c.idea++;
      else if (st === "hold") c.hold++;
      else c.unclassified++; // QA 보완 3: stage 누락·정의 외 값은 컨펌 대기 카운트에 합산하지 않는다
      if (st === "confirm") c.confirm++; // 단일 원본 레코드(카드 1개) 기준 — 버전 수와 무관
    });
    c.done = doneDisplayUnits().length; // v3.1: 완짜랩 호차 여러 개 = 통 1카드
    c.trash = all.length - live.length;
    return c;
  }

  // ===================== 렌더 =====================
  function linkRowHtml(l) {
    if (!l || typeof l !== "object") return "";
    var fileId = /^[A-Za-z0-9_-]{10,}$/.test(String(l.fileId || "")) ? String(l.fileId) : "";
    var url = safeUrl(l.url) || (fileId ? driveViewUrl(fileId) : "");
    if (!url) return "";
    var label = escHtml(String(l.label || "파일"));
    var actions = "";
    if (fileId) {
      actions += '<a class="art-link-btn" href="' + escAttr(drivePreviewUrl(fileId)) + '" target="_blank" rel="noopener noreferrer">미리보기</a>';
    }
    var cta = l.cta ? escHtml(String(l.cta)) : "열기 ↗";
    actions += '<a class="art-link-btn primary" href="' + escAttr(url) + '" target="_blank" rel="noopener noreferrer">' + cta + '</a>';
    if (fileId) {
      actions += '<a class="art-link-btn art-link-download" href="' + escAttr(driveDownloadUrl(fileId)) + '" target="_blank" rel="noopener noreferrer">다운로드 ↓</a>';
    }
    return '<div class="art-link-row">' +
      '<span class="art-link-label">' + label + '</span>' +
      '<span class="art-link-actions">' + actions + '</span>' +
    '</div>';
  }

  function reviewHtml(review) {
    if (!review || typeof review !== "object") return "";
    if (review.decision !== "approved" && review.decision !== "revision") return "";
    var when = review.at ? ' <span class="art-review-date">' + escHtml(fmtDate(review.at)) + '</span>' : "";
    var cls = review.decision === "approved" ? "approved" : "revision";
    var badge = review.decision === "approved" ? "✅ 승인됨" : "✏️ 수정 요청";
    var comment = review.comment ? '<p class="art-review-comment">' + escHtml(String(review.comment)) + '</p>' : "";
    return '<div class="art-review ' + cls + '"><span class="art-review-badge">' + badge + '</span>' + when + comment + '</div>';
  }

  // 현재 상태를 제외한 상태 이동 버튼(1탭 이동). targets 로 일부만 고를 수 있다.
  // QA 보완 2: locked:true 카드는 대표님(CEO)만 이동할 수 있다 → 비-CEO에게는 비활성(disabled)으로 내려준다.
  function moveButtonsHtml(c, curStage, targets) {
    var list = targets || STAGES.map(function (s) { return s.key; }).filter(function (k) { return k !== curStage; });
    var blocked = isLockedBlocked(c);
    return list.map(function (k) {
      return '<button type="button" class="card-action-btn act-move move-' + escAttr(k) + '" data-art-action="move" data-art-id="' + escAttr(c.id) + '" data-art-stage="' + escAttr(k) + '"' +
        (blocked ? ' disabled aria-disabled="true" title="🔒 대표님이 잠근 카드는 대표님(CEO)만 이동할 수 있어요"' : '') + '>' +
        escHtml(STAGE_ICON_DOT[k] + " " + STAGE_SHORT[k]) + '</button>';
    }).join("");
  }
  // QA 보완 2: locked:true 카드는 비-CEO에게 삭제(휴지통) 버튼도 비활성.
  function deleteBtnHtml(c, label) {
    var blocked = isLockedBlocked(c);
    return '<button type="button" class="card-action-btn act-delete" data-art-action="delete" data-art-id="' + escAttr(c.id) + '"' +
      (blocked ? ' disabled aria-disabled="true" title="🔒 대표님이 잠근 카드는 대표님(CEO)만 편집할 수 있어요"' : '') + '>' + escHtml(label) + '</button>';
  }
  function lockedGuardNoteHtml(c) {
    if (!isLockedBlocked(c)) return "";
    return '<div class="w2-lock-note art-lock-note" data-testid="locked-guard-note">🔒 대표님이 잠근 카드 — 상태 이동·잠금 해제·편집은 대표님(CEO)만 할 수 있어요</div>';
  }
  function ceoOnlyNoteHtml() {
    return '<div class="art-ceo-only-note" data-testid="ceo-only-note">🔒 ‘승인’·‘수정 요청’은 대표님(CEO) 전용이에요 — 관리자(티파)는 컨펌 상정과 상태 이동까지만 가능해요</div>';
  }

  // 컨펌 승인·수정 요청은 컨펌받을 내용이 있는 confirm 카드(와 그 안의 confirm 최신 버전)에만 둔다.
  // confirm 이 아니면 승인/수정 요청 없이 상태 이동 버튼만 둔다.
  function editorHtml(c, review, verKey, verStage) {
    if (!isEditor()) return "";
    if (isDeleted(c)) return ""; // 휴지통 카드는 상세 모달에서만 복구/이동
    var id = escAttr(c.id);
    var vk = verKey ? String(verKey) : "";
    var cardStage = stageOf(c);
    var stage = verStage || cardStage;
    var confirmable = cardStage === "confirm" && stage === "confirm";
    var key = escAttr(vk ? c.id + "::" + vk : c.id);
    var verAttr = vk ? ' data-art-ver="' + escAttr(vk) + '"' : "";
    var approved = review && review.decision === "approved";
    var existing = review && review.decision === "revision" ? String(review.comment || "") : "";

    if (vk && !confirmable) return ""; // 이전 버전 · 비-confirm 프로젝트 카드 최신 버전은 버튼 없음

    if (confirmable) {
      // QA 보완 1: 승인·수정 요청 버튼/메모는 대표님(CEO)에게만 렌더한다. 비-CEO 편집자에게는 안내만.
      var html = "";
      if (isCEO()) {
        var approveTxt = vk ? (approved ? "✅ 승인됨" : "✅ 컨펌 승인") : (approved ? "✅ 승인됨" : "✅ 승인");
        var requestTxt = vk ? "↩️ 수정 요청" : "✏️ 수정 요청";
        html += '<div class="art-actions' + (vk ? " art-ver-actions" : "") + ' art-action-grid">' +
            '<button type="button" class="card-action-btn act-approve" data-art-action="approve" data-art-id="' + id + '"' + verAttr + (approved ? " disabled" : "") + '>' + approveTxt + '</button>' +
            '<button type="button" class="card-action-btn act-hold" data-art-action="request" data-art-id="' + id + '"' + verAttr + '>' + requestTxt + '</button>' +
            moveButtonsHtml(c, cardStage, ["hold", "done"]) +
          '</div>';
      } else {
        html += ceoOnlyNoteHtml() +
          '<div class="art-actions' + (vk ? " art-ver-actions" : "") + ' art-action-grid">' +
            moveButtonsHtml(c, cardStage, ["hold", "done"]) +
          '</div>';
      }
      html += lockedGuardNoteHtml(c);
      if (!vk) {
        html += '<div class="art-actions art-card-actions">' + deleteBtnHtml(c, "휴지통으로") + '</div>';
      }
      if (isCEO()) {
        html += '<div class="art-revision-box" data-art-revision="' + key + '" hidden>' +
            '<label class="art-revision-label">수정 요청 메모' +
              '<textarea class="art-revision-input" rows="2" placeholder="예: 카드 문구를 더 짧게 다듬어 주세요">' + escHtml(existing) + '</textarea>' +
            '</label>' +
            '<div class="art-revision-actions">' +
              '<button type="button" class="btn-sm" data-art-action="revision-cancel" data-art-id="' + id + '"' + verAttr + '>취소</button>' +
              '<button type="button" class="card-action-btn act-approve" data-art-action="revision-save" data-art-id="' + id + '"' + verAttr + '>수정 요청 남기기</button>' +
            '</div>' +
          '</div>';
      }
      return html;
    }

    // 단일 카드 중 비-confirm 카드: 상태 이동 버튼만 (+ 휴지통)
    return '<div class="art-actions art-move-row">' + moveButtonsHtml(c, cardStage) + '</div>' +
      lockedGuardNoteHtml(c) +
      '<div class="art-actions art-card-actions">' +
        deleteBtnHtml(c, "휴지통으로") +
      '</div>';
  }

  // 게임 스포일러·정답이 섞인 검토 포인트는 기본 접힘 <details>로 숨긴다
  function isSpoilerCheckPoint(c) {
    var cp = String(c.checkPoint || "");
    if (!cp.trim()) return false;
    var all = cp + " " + String(c.title || "") + " " + String(c.desc || "") + " " + String(c.statusDetail || "");
    if (/(마지막\s*택배|last[- ]?parcel|추리|미스터리|방탈출|퍼즐|퀴즈|스릴러|게임)/i.test(all)) return true;
    if (/(스포|정답|범인|결말|엔딩|반전|트릭|히든|정체|암호|비밀번호|비번|해답|답안)/i.test(cp)) return true;
    return false;
  }

  function checkPointHtml(c) {
    if (!c || !c.checkPoint) return "";
    var cpHtml = escHtml(String(c.checkPoint));
    return isSpoilerCheckPoint(c)
      ? '<details class="art-check art-spoiler"><summary>스포 주의 · 검토 포인트</summary><div class="art-check-body">' + cpHtml + '</div></details>'
      : '<p class="art-check"><span class="art-check-label">🔎 검토 포인트</span> ' + cpHtml + '</p>';
  }

  function descHtml(d) {
    return d ? '<p class="art-desc">' + escHtml(String(d)) + '</p>' : "";
  }

  function linksBlockHtml(links) {
    var rows = (Array.isArray(links) ? links : []).map(linkRowHtml).join("");
    return rows ? '<div class="art-links">' + rows + '</div>' : "";
  }

  function v2BadgesHtml(c, st, skipCat) {
    var html = "";
    if (isLocked(c)) html += '<span class="w2-mini-badge lock" data-testid="lock-badge">🔒 직원 자동 업데이트 잠금</span>';
    var cat = displayCategoryOf(c);
    if (cat && !skipCat) html += '<span class="w2-mini-badge cat">' + escHtml(cat) + '</span>';
    if (c && c.progressLabel && !isDeleted(c)) html += '<span class="w2-mini-badge prog-label" data-testid="progress-label">🎯 ' + escHtml(String(c.progressLabel)) + '</span>';
    if (isDeleted(c)) html += '<span class="w2-mini-badge trash" data-testid="trash-badge">🗑 휴지통 · 복구 가능</span>';
    // v3: 휴지통 30일 이상 → '삭제 후보' 배지 표시만 (영구삭제는 대표님 승인 없이 불가 · 자동 삭제 없음)
    if (isDeleted(c) && isTrashCandidate(c)) html += '<span class="w2-mini-badge trash-cand" data-testid="trash-candidate-badge">🕒 삭제 후보 · ' + daysSince(c.deletedAt || c.updatedAt) + '일 경과</span>';
    return html;
  }

  // ---------- 카드 내부 이미지 미리보기 (로그인 후 지연 로드 · 세션 캐시) ----------
  function previewsOf(v) {
    var arr = (v && Array.isArray(v.previews)) ? v.previews : [];
    return arr.filter(function (p) {
      return p && typeof p === "object" && /^[A-Za-z0-9_-]{1,80}$/.test(String(p.key || ""));
    }).map(function (p) {
      return { key: String(p.key), caption: String(p.caption || "") };
    });
  }

  function previewsBlockHtml(v) {
    var ps = previewsOf(v);
    if (!ps.length) return "";
    return '<div class="art-previews" data-art-count="' + ps.length + '">' + ps.map(function (p) {
      var alt = p.caption || "이미지 미리보기";
      return '<button type="button" class="art-preview" data-art-preview-key="' + escAttr(p.key) + '" data-art-preview-caption="' + escAttr(p.caption) + '" aria-label="' + escAttr((p.caption ? p.caption + " " : "") + "크게 보기") + '">' +
          '<span class="art-preview-frame">' +
            '<span class="art-preview-placeholder">미리보기 불러오는 중…</span>' +
            '<img class="art-preview-img" data-art-preview-img="' + escAttr(p.key) + '" alt="' + escAttr(alt) + '" decoding="async" />' +
            '<span class="art-preview-chip">🔍 눌러서 확대</span>' +
          '</span>' +
          (p.caption ? '<span class="art-preview-caption">' + escHtml(p.caption) + '</span>' : "") +
        '</button>';
    }).join("") + '</div>';
  }

  function applyPreviewToEls(key) {
    var c = previewCache[key];
    var btns = document.querySelectorAll("#artifactsGrid [data-art-preview-key]");
    for (var i = 0; i < btns.length; i++) {
      var btn = btns[i];
      if (btn.getAttribute("data-art-preview-key") !== key) continue;
      var img = btn.querySelector("[data-art-preview-img]");
      if (c && c.state === "ok" && c.dataUrl) {
        if (img && img.getAttribute("src") !== c.dataUrl) img.src = c.dataUrl;
        btn.classList.add("loaded");
        btn.classList.remove("failed");
      } else if (c && c.state === "error") {
        btn.classList.add("failed");
        var ph = btn.querySelector(".art-preview-placeholder");
        if (ph) ph.textContent = "미리보기를 불러오지 못했어요";
      }
    }
  }

  function ensurePreview(key) {
    if (previewCache[key]) return; // loading · ok · error 상태는 재요청하지 않는다
    previewCache[key] = { state: "loading" };
    if (!db) { previewCache[key] = { state: "error" }; return; }
    db.ref(PREVIEWS_PATH + "/" + key).once("value").then(function (snap) {
      var v = snap.val();
      if (v && typeof v === "object" && typeof v.dataUrl === "string" && /^data:image\//.test(v.dataUrl)) {
        previewCache[key] = {
          state: "ok", dataUrl: v.dataUrl, caption: v.caption || "",
          w: Number(v.w) || 0, h: Number(v.h) || 0
        };
      } else {
        previewCache[key] = { state: "error" };
      }
      applyPreviewToEls(key);
    }).catch(function (err) {
      console.error("artifact preview read error:", err);
      previewCache[key] = { state: "error" };
      applyPreviewToEls(key);
    });
  }

  function hydratePreviews() {
    if (!db || !user || role === "none") return;
    var imgs = document.querySelectorAll("#artifactsGrid [data-art-preview-img]");
    var seen = {};
    for (var i = 0; i < imgs.length; i++) {
      var key = imgs[i].getAttribute("data-art-preview-img") || "";
      if (!key || seen[key]) continue;
      seen[key] = true;
      applyPreviewToEls(key);
      ensurePreview(key);
    }
  }

  // ---------- 전체화면 라이트박스 (탭 확대 · 배경/ESC/✕ 닫기) ----------
  function onLightboxKey(e) {
    if (e.key === "Escape" || e.key === "Esc") {
      e.preventDefault();
      closeLightbox();
    }
  }

  function ensureLightbox() {
    if (lightboxEl) return lightboxEl;
    var el = document.createElement("div");
    el.className = "art-lightbox";
    el.id = "artLightbox";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", "이미지 확대 보기");
    el.hidden = true;
    el.innerHTML =
      '<button type="button" class="art-lightbox-close" aria-label="닫기">✕</button>' +
      '<div class="art-lightbox-stage"><img class="art-lightbox-img" alt="" decoding="async" /></div>' +
      '<div class="art-lightbox-caption"></div>';
    el.addEventListener("click", function (e) {
      var t = e.target;
      if (!t) return;
      if (t === el || (t.classList && (t.classList.contains("art-lightbox-stage") || t.classList.contains("art-lightbox-close")))) {
        closeLightbox();
      }
    });
    document.body.appendChild(el);
    lightboxEl = el;
    return el;
  }

  function openLightbox(src, caption, alt) {
    if (!src) return;
    var el = ensureLightbox();
    var img = el.querySelector(".art-lightbox-img");
    if (img) { img.src = src; img.alt = alt || caption || "확대 이미지"; }
    var cap = el.querySelector(".art-lightbox-caption");
    if (cap) cap.textContent = caption || "";
    el.hidden = false;
    document.body.classList.add("art-lightbox-open");
    document.addEventListener("keydown", onLightboxKey);
  }

  function closeLightbox() {
    if (!lightboxEl || lightboxEl.hidden) return;
    lightboxEl.hidden = true;
    document.body.classList.remove("art-lightbox-open");
    document.removeEventListener("keydown", onLightboxKey);
  }

  function openPreviewFromButton(btn) {
    var key = btn.getAttribute("data-art-preview-key") || "";
    var c = previewCache[key];
    var img = btn.querySelector("[data-art-preview-img]");
    var src = (c && c.state === "ok" && c.dataUrl) || (img && (img.currentSrc || img.src)) || "";
    if (!src) return;
    var caption = btn.getAttribute("data-art-preview-caption") || (c && c.caption) || "";
    openLightbox(src, caption, img ? img.alt : caption);
  }

  // 프로젝트 카드 내부 버전별 폴딩 탭: 최신(첫 항목)만 기본 펼침 · 이전 버전은 읽기 전용
  function versionHtml(c, v, idx) {
    var vst = stageOf(v);
    var vId = String(v.id || ("ver-" + idx));
    var label = escHtml(String(v.label || v.title || ("버전 " + (idx + 1))));
    var dateHtml = v.date ? '<span class="art-ver-date">' + escHtml(String(v.date)) + '</span>' : "";
    var review = v.review && typeof v.review === "object" ? v.review : null;
    var isLatest = idx === 0;
    var detail = v.statusDetail ? '<p class="art-ver-detail">' + escHtml(String(v.statusDetail)) + '</p>' : "";
    var checkPoint = checkPointHtml({ checkPoint: v.checkPoint, title: c.title, desc: v.desc, statusDetail: v.statusDetail });
    var body = detail + checkPoint + descHtml(v.desc) + previewsBlockHtml(v) + linksBlockHtml(v.links) + reviewHtml(review) +
      (isLatest ? editorHtml(c, review, vId, vst) : "");
    return '<details class="art-ver' + (isLatest ? " art-ver-latest" : "") + '" data-art-ver-id="' + escAttr(vId) + '"' + (isLatest ? " open" : "") + '>' +
      '<summary>' +
        '<span class="art-ver-label">' + label + '</span>' +
        '<span class="art-ver-meta">' +
          '<span class="art-stage stage-' + escAttr(vst) + '">' + escHtml(STAGE_ICON_DOT[vst] + " " + stageLabel(vst)) + '</span>' +
          dateHtml +
        '</span>' +
      '</summary>' +
      '<div class="art-ver-body">' + body + '</div>' +
    '</details>';
  }

  // v3: 접힘 카드 공통 래퍼 — 기본 접힘(펼침 상태는 expandedCards 맵으로 유지, 다시 접어도 탭·검색·필터 유지)
  function collapseWrapHtml(c, st, headInnerHtml, alwaysHtml, bodyHtml, extraClass) {
    var open = !!expandedCards[c.id];
    var bodyId = "artDetail-" + String(c.id);
    return '<article class="art-card art-collapsible ' + (extraClass || "") + ' stage-' + escAttr(st) + (open ? " is-expanded" : "") + '" data-art-id="' + escAttr(c.id) + '" data-w2-stage="' + escAttr(st) + '" data-collapsed="' + (open ? "false" : "true") + '">' +
      '<div class="art-card-top art-collapse-head" data-art-toggle="' + escAttr(c.id) + '" role="button" tabindex="0" aria-expanded="' + (open ? "true" : "false") + '" aria-controls="' + escAttr(bodyId) + '">' +
        headInnerHtml +
        '<span class="art-collapse-caret" aria-hidden="true">' + (open ? "▾" : "▸") + '</span>' +
      '</div>' +
      (alwaysHtml || "") +
      '<div class="art-collapse-body" id="' + escAttr(bodyId) + '" data-art-body="' + escAttr(c.id) + '"' + (open ? "" : " hidden") + '>' + bodyHtml + '</div>' +
    '</article>';
  }

  // v3: 산출물 접힘 요약 — 제목 / 종류 / 버전 / 상태 / 완료일 / 대표 링크
  function doneSummaryHeadInnerHtml(c) {
    var st = stageOf(c);
    var icon = c.icon ? escHtml(String(c.icon)) : "📦";
    var title = escHtml(displayTitleOf(c));
    var kindLabel = kindLabelOf(c);
    var ver = escHtml(latestVersionLabelOf(c));
    var doneAt = fmtDate(doneDateOf(c));
    var link = mainLinkOf(c);
    var linkHtml = link
      ? '<a class="w2-sum-link" data-testid="main-link" href="' + escAttr(link.url) + '" target="_blank" rel="noopener noreferrer">🔗 ' + escHtml(link.label) + ' ↗</a>'
      : '<span class="w2-sum-nolink">대표 링크 없음</span>';
    return '<span class="art-icon" aria-hidden="true">' + icon + '</span>' +
      '<div class="art-title-wrap w2-sum-wrap">' +
        '<h3 class="art-title">' + title + '</h3>' +
        '<div class="art-badges w2-sum-badges">' +
          '<span class="art-stage stage-' + escAttr(st) + '">' + escHtml(STAGE_ICON_DOT[st] + " " + stageLabel(st)) + '</span>' +
          '<span class="w2-mini-badge kind" data-testid="kind-badge">' + escHtml(kindLabel) + '</span>' +
          v2BadgesHtml(c, st, true) +
        '</div>' +
        '<div class="w2-sum-meta">' +
          '<span class="w2-sum-ver" data-testid="summary-version">버전 ' + ver + '</span>' +
          '<span class="w2-sum-done" data-testid="summary-done-date">완료 ' + escHtml(doneAt || "—") + '</span>' +
          linkHtml +
        '</div>' +
      '</div>';
  }

  // v3: 보류 접힘 요약 — 제목/배지 + 보류 이유·재개 조건 한 줄은 항상 노출
  function holdHeadInnerHtml(c) {
    var st = stageOf(c);
    var icon = c.icon ? escHtml(String(c.icon)) : "📦";
    var title = escHtml(displayTitleOf(c));
    return '<span class="art-icon" aria-hidden="true">' + icon + '</span>' +
      '<div class="art-title-wrap">' +
        '<h3 class="art-title">' + title + '</h3>' +
        '<div class="art-badges">' +
          '<span class="art-stage stage-' + escAttr(st) + '">' + escHtml(STAGE_ICON_DOT[st] + " " + stageLabel(st)) + '</span>' +
          v2BadgesHtml(c, st) +
        '</div>' +
      '</div>';
  }
  function holdOneLineHtml(c) {
    var reason = c.holdReason ? String(c.holdReason) : "미기재";
    var resume = c.resumeCondition ? String(c.resumeCondition) : "미정";
    return '<div class="w2-hold-oneline" data-testid="hold-oneline">' +
      '<b>보류 이유</b> ' + escHtml(reason) + ' <span class="w2-hold-sep">·</span> <b>재개 조건</b> ' + escHtml(resume) +
    '</div>';
  }

  // 진행중 카드의 진행 현황(담당 · 상태 · 다음 행동) — 대표님 수정 의견 1 · 완두콩 QA 기준 1
  function progressInfoHtml(c) {
    if (stageOf(c) !== "progress" || isDeleted(c)) return "";
    var owner = c.owner ? String(c.owner) : "미정";
    var status = c.statusDetail ? String(c.statusDetail) : "—";
    var next = c.next ? String(c.next) : "—";
    return '<div class="w2-prog-info" data-testid="progress-info">' +
      '<div class="w2-prog-row"><span class="w2-pk">담당</span><span class="w2-pv" data-testid="progress-owner">' + escHtml(owner) + '</span></div>' +
      '<div class="w2-prog-row"><span class="w2-pk">상태</span><span class="w2-pv" data-testid="progress-status">' + escHtml(status) + '</span></div>' +
      '<div class="w2-prog-row"><span class="w2-pk">다음 행동</span><span class="w2-pv" data-testid="progress-next">' + escHtml(next) + '</span></div>' +
    '</div>';
  }

  // 아이디어 전용 카드 (버전·링크 없는 간단한 원본 기록) — v3: 기본 접힘
  function ideaCardHtml(c) {
    var del = isDeleted(c);
    var icon = c.icon ? escHtml(String(c.icon)) : "💡";
    var title = escHtml(displayTitleOf(c));
    var head = '<span class="art-icon" aria-hidden="true">' + icon + '</span>' +
      '<div class="art-title-wrap">' +
        '<h3 class="art-title">' + title + '</h3>' +
        '<div class="art-badges">' +
          '<span class="art-stage stage-' + (del ? "trash" : "idea") + '">' + escHtml(del ? "🗑 휴지통" : STAGE_ICON_DOT.idea + " 아이디어") + '</span>' +
          v2BadgesHtml(c, "idea") +
        '</div>' +
      '</div>';
    var memo = c.memo ? '<p class="art-desc w2-idea-memo">' + escHtml(String(c.memo)) + '</p>' : "";
    var detail = c.statusDetail ? '<p class="w2-idea-next">' + escHtml(String(c.statusDetail)) + '</p>' : "";
    var src = c.source ? '<span class="w2-idea-src">출처 · ' + escHtml(String(c.source)) + '</span>' : "";
    var created = c.createdAt ? '<span class="w2-idea-src">등록 ' + escHtml(fmtDate(c.createdAt)) + '</span>' : "";
    var body = memo + detail +
      '<div class="w2-idea-meta">' + created + src + '</div>' +
      '<button type="button" class="w2-card-open-btn" data-w2-open="' + escAttr(c.id) + '">상세 · 상태 이동 ›</button>';
    if (del) {
      // 휴지통의 아이디어 카드는 접지 않고 그대로 보여 준다
      return '<article class="art-card stage-idea w2-idea-card is-deleted" data-art-id="' + escAttr(c.id) + '" data-w2-stage="idea">' +
        '<div class="art-card-top">' + head + '</div>' + body + '</article>';
    }
    return collapseWrapHtml(c, "idea", head, "", body, "w2-idea-card");
  }

  function cardHtml(c) {
    var st = stageOf(c);
    var versions = versionListOf(c);
    if (st === "idea" && !versions.length) return ideaCardHtml(c);
    var del = isDeleted(c);
    var icon = c.icon ? escHtml(String(c.icon)) : "📦";
    var title = escHtml(displayTitleOf(c));
    // v3: 진행중 카드는 '진행 현황' 블록(담당·상태·다음 행동)으로 보여 주므로 배지 옆 상태 문구는 생략
    var detail = (st !== "progress" && c.statusDetail) ? '<span class="art-status-detail">' + escHtml(String(c.statusDetail)) + '</span>' : "";
    var checkPoint = checkPointHtml(c);
    var desc = descHtml(c.desc);
    var linksHtml = linksBlockHtml(c.links);
    var review = c.review && typeof c.review === "object" ? c.review : null;
    var reviewBlock = "";
    var editor = "";
    var versionsHtml = "";
    if (versions.length) {
      versionsHtml = '<div class="art-versions">' + versions.map(function (v, i) {
        return versionHtml(c, v, i);
      }).join("") + '</div>';
      // 최신 버전 승인·수정 요청은 카드 상단에도 같은 review 를 저장하므로 중복 표시를 피한다
      var vReview = versions[0].review;
      if (review && !(vReview && vReview.at === review.at && vReview.decision === review.decision)) {
        reviewBlock = reviewHtml(review);
      }
      if (isEditor() && !del) {
        if (st === "confirm" && stageOf(versions[0]) === "confirm") {
          // 컨펌 카드: 승인·수정 요청·보류·산출물 버튼은 최신 버전 액션 영역 안에 있고, 카드 하단엔 휴지통만
          editor = '<div class="art-actions art-card-actions">' + deleteBtnHtml(c, "프로젝트 삭제") + '</div>';
        } else {
          // 비-confirm 프로젝트 카드: 상태 이동 버튼만 (+ 휴지통)
          editor = '<div class="art-actions art-move-row">' + moveButtonsHtml(c, st) + '</div>' +
            lockedGuardNoteHtml(c) +
            '<div class="art-actions art-card-actions">' +
              deleteBtnHtml(c, "프로젝트 삭제") +
            '</div>';
        }
      }
    } else {
      reviewBlock = reviewHtml(review);
      editor = editorHtml(c, review);
    }
    var bodyRest = checkPoint + desc + linksHtml + versionsHtml + reviewBlock + editor +
      '<button type="button" class="w2-card-open-btn" data-w2-open="' + escAttr(c.id) + '">상세 · 상태 이동 ›</button>';

    // v3: 산출물(done)·보류(hold) 카드는 기본 접힘 카드로 — 클릭하면 상세가 펼쳐진다
    if (!del && st === "done") {
      return collapseWrapHtml(c, st, doneSummaryHeadInnerHtml(c), "", bodyRest, versions.length ? "has-versions" : "");
    }
    if (!del && st === "hold") {
      return collapseWrapHtml(c, st, holdHeadInnerHtml(c), holdOneLineHtml(c), bodyRest, versions.length ? "has-versions" : "");
    }

    return '<article class="art-card stage-' + escAttr(st) + (versions.length ? " has-versions" : "") + (del ? " is-deleted" : "") + '" data-art-id="' + escAttr(c.id) + '" data-w2-stage="' + escAttr(st) + '">' +
      '<div class="art-card-top">' +
        '<span class="art-icon" aria-hidden="true">' + icon + '</span>' +
        '<div class="art-title-wrap">' +
          '<h3 class="art-title">' + title + '</h3>' +
          '<div class="art-badges">' +
            '<span class="art-stage stage-' + escAttr(st) + '">' + escHtml(STAGE_ICON_DOT[st] + " " + stageLabel(st)) + '</span>' +
            detail +
            v2BadgesHtml(c, st) +
          '</div>' +
        '</div>' +
      '</div>' +
      progressInfoHtml(c) +
      bodyRest +
    '</article>';
  }

  // ================================================================ v3.1: 완짜랩 통 1카드 (최근 5호 1줄 + 전체 보기 버튼)
  function fmtShortDate(ts) {
    var f = fmtDate(ts); // 2026.12.28
    return f ? f.slice(5) : "";
  }
  function wzShortCat(cat) {
    if (cat === "뚝딱 도구함") return "도구함";
    if (cat === "쏠쏠한 생활정보") return "생활정보";
    return cat || "";
  }
  function wzIssueNoLabel(iss) {
    return iss && iss.no ? (iss.no + "호") : "호차?";
  }
  function wzRecentRowHtml(iss) {
    var inner = '<span class="wz-no">' + escHtml(wzIssueNoLabel(iss)) + '</span>' +
      '<span class="wz-name">' + escHtml(iss.name || "") + '</span>' +
      (iss.cat ? '<span class="wz-cat">' + escHtml(wzShortCat(iss.cat)) + '</span>' : '') +
      '<span class="wz-date">' + escHtml(fmtShortDate(iss.date)) + '</span>' +
      (iss.url ? '<span class="wz-arrow" aria-hidden="true">↗</span>' : '');
    var attrs = ' class="wz-recent-row" data-testid="wz-recent-row" data-wz-issue="' + escAttr(iss.no ? String(iss.no) : "") + '" data-wz-cat="' + escAttr(iss.cat || "") + '"';
    if (iss.url) {
      return '<a' + attrs + ' href="' + escAttr(iss.url) + '" target="_blank" rel="noopener noreferrer" aria-label="' + escAttr(wzIssueNoLabel(iss) + " " + (iss.name || "") + " 티스토리에서 보기") + '">' + inner + '</a>';
    }
    return '<div' + attrs + '>' + inner + '</div>';
  }
  function wzGroupHeadInnerHtml(g) {
    var a = g.anchor;
    var icon = a && a.icon ? escHtml(String(a.icon)) : "📝";
    var latestLabel = g.latest && g.latest.no ? ("최신 " + g.latest.no + "호") : "최신 호";
    var link = (g.latest && g.latest.url) ? { label: wzIssueNoLabel(g.latest) + " 글", url: g.latest.url } : mainLinkOf(a);
    var linkHtml = link
      ? '<a class="w2-sum-link" data-testid="main-link" href="' + escAttr(link.url) + '" target="_blank" rel="noopener noreferrer">🔗 ' + escHtml(link.label) + ' ↗</a>'
      : '<span class="w2-sum-nolink">발행 링크 없음</span>';
    return '<span class="art-icon" aria-hidden="true">' + icon + '</span>' +
      '<div class="art-title-wrap w2-sum-wrap">' +
        '<h3 class="art-title">완짜랩</h3>' +
        '<div class="art-badges w2-sum-badges">' +
          '<span class="art-stage stage-done">🟢 산출물</span>' +
          '<span class="w2-mini-badge kind" data-testid="kind-badge">블로그</span>' +
          '<span class="w2-mini-badge wz-count" data-testid="wz-count-badge">전체 ' + g.count + '호</span>' +
        '</div>' +
        '<div class="w2-sum-meta">' +
          '<span class="w2-sum-ver" data-testid="summary-version">' + escHtml(latestLabel) + '</span>' +
          '<span class="w2-sum-done" data-testid="summary-done-date">완료 ' + escHtml(fmtDate(g.latestDone) || "—") + '</span>' +
          linkHtml +
        '</div>' +
      '</div>';
  }
  function wzGroupBodyHtml(g) {
    var recent = g.issues.slice(0, WZ_RECENT_N);
    var more = Math.max(0, g.count - recent.length);
    var rows = recent.map(wzRecentRowHtml).join("");
    return '<div class="wz-recent" data-testid="wz-recent-list" aria-label="최근 ' + recent.length + '호">' +
        '<div class="wz-recent-head">최근 ' + recent.length + '호' +
          (more ? ' <span class="wz-recent-sub">전체 ' + g.count + '호 중 최신 ' + recent.length + '호</span>' : '') +
        '</div>' + rows +
      '</div>' +
      '<button type="button" class="wz-open-all" data-wz-open-all="' + escAttr(g.anchorId) + '" data-testid="wz-open-all">전체 보기 (' + g.count + '호)</button>' +
      '<div class="wz-group-note">호차별 원본 카드 ' + g.count + '장 보존 · 기존 ID 그대로 · 발행한 호를 누르면 티스토리 글로 바로 열려요</div>' +
      '<button type="button" class="w2-card-open-btn" data-w2-open="' + escAttr(g.anchorId) + '">대표 카드 상세 · 상태 이동 ›</button>';
  }
  function wzGroupCardHtml(u) {
    var g = u.group;
    return collapseWrapHtml({ id: g.anchorId }, "done", wzGroupHeadInnerHtml(g), "", wzGroupBodyHtml(g), "wz-group-card");
  }
  function doneUnitHtml(u) {
    return u.type === "wz" ? wzGroupCardHtml(u) : cardHtml(u.item);
  }

  function renderFolderBtn() {
    var a = $("artFolderBtn");
    if (!a) return;
    if (!user || role === "none") {
      a.hidden = true;
      a.removeAttribute("href");
      return;
    }
    a.href = FOLDER_URL;
    a.textContent = FOLDER_LABEL;
    a.hidden = false;
  }

  // 작업 탭 상단 sticky: 컨펌 대기 N건 · 휴지통 N · 4필터 카운트 · 탭 배지
  function renderWorkHeader() {
    var hasData = !!(user && role !== "none" && items !== null);
    var counts = hasData ? workCounts() : { progress: 0, done: 0, idea: 0, hold: 0, confirm: 0, trash: 0, unclassified: 0 };

    var confirmCount = $("confirmCount");
    var trashCount = $("trashCount");
    if (confirmCount) confirmCount.textContent = String(counts.confirm);
    if (trashCount) trashCount.textContent = String(counts.trash);

    // QA 보완 3: 미분류/확인 필요 배지 — 컨펌 대기 카운트와 분리 표시
    var ucCount = $("unclassifiedCount");
    if (ucCount) ucCount.textContent = String(counts.unclassified);
    var ucBtn = $("unclassifiedJumpBtn");
    if (ucBtn) {
      ucBtn.hidden = !(hasData && (counts.unclassified > 0 || workFilter === UNCLASSIFIED));
      ucBtn.classList.toggle("active", workFilter === UNCLASSIFIED);
      ucBtn.setAttribute("aria-pressed", workFilter === UNCLASSIFIED ? "true" : "false");
    }

    var badge = $("tabWorkBadge");
    if (badge) {
      badge.hidden = !hasData;
      badge.textContent = String(counts.confirm);
      badge.classList.toggle("zero", counts.confirm === 0);
      badge.setAttribute("aria-label", "컨펌 대기 " + counts.confirm + "건");
      badge.setAttribute("data-count", String(counts.confirm));
    }

    ["progress", "done", "idea", "hold"].forEach(function (f) {
      var el = document.querySelector('#workFilters [data-count="' + f + '"]');
      if (el) el.textContent = String(counts[f] || 0);
    });

    var chipWrap = $("workFilters");
    if (chipWrap) {
      var chips = chipWrap.querySelectorAll(".w2-filter-chip");
      for (var i = 0; i < chips.length; i++) {
        var on = chips[i].getAttribute("data-filter") === workFilter;
        chips[i].classList.toggle("active", on);
        chips[i].setAttribute("aria-pressed", on ? "true" : "false");
      }
    }
    var cj = $("confirmJumpBtn");
    if (cj) {
      cj.classList.toggle("active", workFilter === "confirm");
      cj.setAttribute("aria-pressed", workFilter === "confirm" ? "true" : "false");
    }
    var tb = $("trashToggleBtn");
    if (tb) {
      tb.classList.toggle("active", workFilter === "trash");
      tb.setAttribute("aria-pressed", workFilter === "trash" ? "true" : "false");
    }
    var vl = $("workViewLabel");
    if (vl) {
      var labelMap = {
        progress: '진행중 <span class="w2-sub">컨펌 대기 포함</span>',
        done: '산출물 <span class="w2-sub">확정 완료</span>',
        idea: '아이디어 <span class="w2-sub">제작·비용 승인 아님</span>',
        hold: '보류 <span class="w2-sub">이유 · 재개 조건</span>',
        confirm: '컨펌 대기 목록 <span class="w2-sub">단일 원본 레코드 기준 · 중복·일반 글 제외</span>',
        unclassified: '미분류/확인 필요 <span class="w2-sub">stage 없음 · 정의 외 값 · 대표님 확인 필요</span>',
        trash: '휴지통 <span class="w2-sub">복구 가능</span>'
      };
      vl.innerHTML = labelMap[workFilter] || "";
    }

    // ===== v3: 진행중 4건 시드 · 과거 아이디어 복원 버튼 (편집자 대표님/티파에게만) =====
    var seedBtn = $("seedProgressBtn");
    if (seedBtn) {
      var stt = {};
      var pendingSeed = 0;
      if (hasData && isEditor()) {
        stt = progressSeedStatus();
        PROGRESS_SEED.forEach(function (sd) { if (stt[sd.key] !== "applied") pendingSeed++; });
      }
      var showSeed = hasData && isEditor() && workFilter === "progress" && pendingSeed > 0;
      seedBtn.hidden = !showSeed;
      seedBtn.disabled = !!seedBusy;
      seedBtn.setAttribute("data-pending", String(pendingSeed));
      seedBtn.textContent = pendingSeed === PROGRESS_SEED.length ? "🎯 진행중 4건 시드" : ("🎯 진행중 시드 · 남은 " + pendingSeed + "건");
    }
    var restoreBtn = $("restoreIdeasBtn");
    if (restoreBtn) {
      var showRestore = hasData && isEditor() && workFilter === "idea";
      restoreBtn.hidden = !showRestore;
      restoreBtn.disabled = !!restoreBusy;
    }
    // ===== v3: 산출물 도구줄(종류 탭 · 검색) =====
    renderOutputTools(hasData);
    // ===== v3: 휴지통 정책 안내 =====
    var tNote = $("trashPolicyNote");
    if (tNote) tNote.hidden = !(hasData && workFilter === "trash");
  }

  // v3: 산출물 도구줄(종류 탭 · 검색 · 결과 수) 갱신
  function doneAllLive() { return filterWorkList(itemsList(), "done"); }

  function renderOutputTools(hasData) {
    var tools = $("outputTools");
    if (!tools) return;
    var isDone = hasData && workFilter === "done";
    tools.hidden = !isDone;
    if (!isDone) return;
    // v3.1: 산출물 화면 단위(완짜랩 = 통 1카드) 기준으로 카운트·필터·검색
    var base = doneDisplayUnits();
    var kindCounts = kindCountsOfUnits(base);
    var tabsEl = $("outputKindTabs");
    if (tabsEl) {
      var tabBtns = tabsEl.querySelectorAll("[data-kind]");
      for (var i = 0; i < tabBtns.length; i++) {
        var k = tabBtns[i].getAttribute("data-kind");
        var on = k === doneKind;
        tabBtns[i].classList.toggle("active", on);
        tabBtns[i].setAttribute("aria-selected", on ? "true" : "false");
        var cnt = tabBtns[i].querySelector(".w2-kcount");
        if (cnt) cnt.textContent = String(kindCounts[k] || 0);
      }
    }
    var kindFiltered = base.filter(function (u) { return doneKind === "all" || u.kind === doneKind; });
    var searched = kindFiltered.filter(function (u) { return unitMatchesQuery(u, outSearchQuery); });
    var arc = searched.filter(isArchivedUnit).length;
    var rc = $("outputResultCount");
    if (rc) {
      var q = outSearchQuery.trim();
      if (q) rc.textContent = "‘" + q + "’ 검색 결과 " + searched.length + "건" + (arc ? " · 보관함 " + arc + "건 포함" : "") + " · 최신순";
      else rc.textContent = "총 " + searched.length + "건" + (arc ? " · 보관함 " + arc + "건 포함" : "") + " · 최신순";
    }
    var tgl = $("outputSearchToggle");
    if (tgl) {
      tgl.classList.toggle("active", outSearchOpen);
      tgl.setAttribute("aria-expanded", outSearchOpen ? "true" : "false");
      tgl.textContent = outSearchOpen ? "🔍 검색 닫기" : "🔍 검색";
    }
    var box = $("outputSearchBox");
    if (box) box.hidden = !outSearchOpen;
    var inp = $("outputSearchInput");
    if (inp && inp.value !== outSearchQuery) inp.value = outSearchQuery;
    var clr = $("outputSearchClear");
    if (clr) clr.hidden = !outSearchQuery;
  }

  function render() {
    renderWorkHeader();
    var grid = $("artifactsGrid");
    if (!grid) { renderFolderBtn(); return; }
    if (!user || role === "none") {
      grid.innerHTML = "";
      renderFolderBtn();
      return;
    }
    if (items === null) {
      grid.innerHTML = '<div class="board-empty">작업을 불러오는 중…</div>';
      return;
    }
    renderFolderBtn();
    var scrollBox = $("artifactsView");
    var keepScroll = scrollBox ? scrollBox.scrollTop : 0;
    var all = itemsList();
    var list = filterWorkList(all, workFilter);
    if (workFilter === "done") {
      // v3.1: 종류 탭 → 검색 → 지난 자료(최신 완료 90일 이상) 분리 · 완짜랩은 통 1카드
      var units = doneDisplayUnits();
      if (doneKind !== "all") units = units.filter(function (u) { return u.kind === doneKind; });
      units = units.filter(function (u) { return unitMatchesQuery(u, outSearchQuery); });
      var cur = units.filter(function (u) { return !isArchivedUnit(u); });
      var old = units.filter(isArchivedUnit);
      var html = "";
      if (cur.length) html += cur.map(doneUnitHtml).join("");
      if (old.length) {
        // 검색 중이면 보관함도 자동으로 펼쳐 검색 결과를 보여 준다
        var openArc = !!outSearchQuery.trim();
        html += '<details class="w2-archive" id="archiveSection" data-testid="archive-section"' + (openArc ? " open" : "") + '>' +
          '<summary>🗄 지난 자료/보관함 <b>' + old.length + '</b>건 <span class="w2-archive-sub">완료 90일 이상 · 자동 삭제 없음 · 검색 가능</span></summary>' +
          '<div class="art-grid w2-archive-grid">' + old.map(doneUnitHtml).join("") + '</div>' +
        '</details>';
      }
      if (!units.length) {
        var q0 = outSearchQuery.trim();
        html = q0
          ? '<div id="workEmpty" class="w2-empty"><b>검색 결과가 없어요</b>‘' + escHtml(q0) + '’ 와 일치하는 산출물이 없어요.</div>'
          : '<div id="workEmpty" class="w2-empty"><b>산출물이 없어요</b>' + (doneKind === "all" ? '확정된 산출물이 여기에 모여요.' : '‘' + escHtml(KIND_BY_KEY[doneKind] || "") + '’ 종류의 산출물이 없어요.') + '</div>';
      }
      grid.innerHTML = html;
    } else if (list.length) {
      grid.innerHTML = list.map(cardHtml).join("");
    } else {
      var emptyMap = {
        progress: ['진행중 항목이 없어요', '편집자(대표님·티파)는 위의 “🎯 진행중 4건 시드” 버튼으로 게임 2화 · 서적 1권 · 서적 2권 준비 · 완짜랩 4호를 채울 수 있어요.'],
        done: ['산출물이 없어요', '확정된 산출물이 여기에 모여요.'],
        idea: ['아이디어가 없어요', '채팅에서 “아이디어로 보내기” 또는 “+ 아이디어”로 추가해 보세요. 이전 보드 데이터는 “🕘 과거 아이디어 불러오기”로 복원할 수 있어요.'],
        hold: ['보류 항목이 없어요', '보류 카드는 이유와 재개 조건을 표시해요.'],
        confirm: ['컨펌 대기 항목이 없어요', '대표님 결정을 기다리는 항목만 여기에 표시돼요.'],
        unclassified: ['미분류/확인 필요 항목이 없어요', '상태값(stage)이 없거나 정의 외 값인 카드만 여기에 따로 표시돼요.'],
        trash: ['휴지통이 비어 있어요', '삭제한 항목은 여기서 복구할 수 있어요.']
      };
      var em = emptyMap[workFilter] || ['항목이 없어요', ''];
      grid.innerHTML = '<div id="workEmpty" class="w2-empty"><b>' + escHtml(em[0]) + '</b>' + escHtml(em[1]) + '</div>';
    }
    // 접힘/펼침·검색 중 스크롤 위치 유지
    if (scrollBox) scrollBox.scrollTop = keepScroll;
    hydratePreviews();
  }

  // ===================== 인증 상태 & 데이터 리스너 =====================
  function detachListeners() {
    listeners.forEach(function (off) { try { off(); } catch (e) {} });
    listeners = [];
  }

  function attachListeners() {
    // 이미지 미리보기(previews)는 목록 리스너에 딸려오지 않게 items·meta만 듣고, 미리보기는 지연 로드한다.
    var itemsRef = db.ref(DATA_PATH + "/items");
    var itemsCb = itemsRef.on("value", function (snap) {
      items = snap.val() || {};
      render();
    }, function (err) {
      console.error("artifacts read error:", err);
      var grid = $("artifactsGrid");
      if (grid) grid.innerHTML = '<div class="board-empty">작업을 불러오지 못했어요. 권한을 확인해 주세요.</div>';
    });
    listeners.push(function () { itemsRef.off("value", itemsCb); });

    var metaRef = db.ref(DATA_PATH + "/meta");
    var metaCb = metaRef.on("value", function (snap) {
      meta = snap.val() || {};
    }, function (err) {
      console.error("artifacts meta read error:", err);
    });
    listeners.push(function () { metaRef.off("value", metaCb); });
  }

  function clearDom() {
    var grid = $("artifactsGrid");
    if (grid) grid.innerHTML = '<div class="board-empty">작업을 불러오는 중…</div>';
    meta = {};
    closeModal();
    closeIdeaModal();
    closeWzModal();
    renderFolderBtn();
  }

  function refreshUi() {
    var gate = $("artifactsGate");
    var content = $("artifactsContent");
    var denied = $("artifactsDenied");
    if (gate) gate.hidden = !!user;
    if (content) content.hidden = !user || role === "none";
    if (denied) denied.hidden = !(user && role === "none");
    if (user) {
      if ($("artifactsUserEmail")) $("artifactsUserEmail").textContent = user.email || "";
      if ($("artifactsDeniedEmail")) $("artifactsDeniedEmail").textContent = user.email || "";
      if ($("artifactsEmailInput")) $("artifactsEmailInput").value = "";
      if ($("artifactsPasswordInput")) $("artifactsPasswordInput").value = "";
    }
    showNotice("");
    if ($("artifactAddBtn")) $("artifactAddBtn").hidden = !(user && isEditor());
    if ($("addIdeaBtn")) $("addIdeaBtn").hidden = !(user && isEditor());
    if ($("artifactsRoleTag")) {
      $("artifactsRoleTag").hidden = !(user && role !== "none");
      $("artifactsRoleTag").textContent = role === "ceo" ? "대표님" : (role === "tifa" ? "관리자 (티파)" : "");
    }
    if ($("artifactsHint")) {
      $("artifactsHint").textContent = (user && isEditor())
        ? (isCEO()
            ? "대표님 전용: 컨펌 카드의 ‘승인’·‘수정 요청’은 진행중으로 옮겨요 · ‘보류’·‘산출물’ 버튼으로 직접 옮길 수도 있어요"
            : "관리자(티파): 컨펌 상정·상태 이동까지만 가능해요 · ‘승인’·‘수정 요청’과 잠금 설정·해제는 대표님(CEO) 전용이에요")
        : "";
    }
    if (!isEditor()) { closeAddModal(); closeIdeaModal(); }
    render();
  }

  function handleAuth(u) {
    detachListeners();
    user = u || null;
    if (!user) {
      role = "none";
      items = null;
      previewCache = {};
      modalId = null;
      closeLightbox();
      hideArtToast();
      clearDom();
      refreshUi();
      return;
    }
    role = roleForEmail(user.email);
    items = null;
    clearDom();
    refreshUi();
    if (role === "none") return;
    attachListeners();
  }

  // ===================== 공방 채팅 자동 알림 (컨펌 승인 · 수정 요청) =====================
  function chatTagFor(text) {
    var t = String(text || "");
    if (/마지막\s*택배|추리게임|v4/i.test(t)) return "게임";
    if (/KDP|아마존|꿀단지/i.test(t)) return "책";
    if (/완짜랩|티스토리|계산기/i.test(t)) return "완짜랩";
    return "운영";
  }

  function versionNameOf(it, vIdx) {
    if (vIdx < 0) return "";
    var v = versionListOf(it)[vIdx];
    if (!v) return "";
    return String(v.label || v.title || "").trim();
  }

  // 예) ✏️ [컨펌 수정 요청] 아마존 KDP (표지 시안 2종 · 1화 v2)\n{코멘트 원문}
  function confirmNoticeText(kind, it, vIdx, comment) {
    var title = String((it && it.title) || "").trim() || "(제목 없음)";
    var ver = versionNameOf(it, vIdx);
    var head = (kind === "approved" ? "✅ [컨펌 승인] " : "✏️ [컨펌 수정 요청] ") +
      title + (ver ? " (" + ver + ")" : "");
    var c = String(comment || "").trim();
    return c ? head + "\n" + c : head;
  }

  // 공방 채팅(messages.json) POST. role tifa 는 공방 새 글 모니터의 자동 응답 대상이 아니라
  // 알림 글 때문에 AI 답장·비용이 생기지 않는다. 실패 시 예외를 던지고 호출부에서 토스트만 띄운다.
  async function postConfirmNotice(text) {
    var res = await fetch(CHAT_DB_URL + "/messages.json", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        role: "tifa",
        sender: "티파 · 알림",
        text: String(text || ""),
        ts: Date.now(),
        tags: [chatTagFor(text)]
      })
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return true;
  }

  // ===================== 변경 이력 · Undo 스냅샷 =====================
  function cloneReview(rv) {
    return rv && typeof rv === "object" ? Object.assign({}, rv) : null;
  }
  function historyOf(it) {
    return Array.isArray(it && it.history) ? it.history.slice() : [];
  }
  function undoOf(it) {
    return Array.isArray(it && it.undo) ? it.undo.slice() : [];
  }
  // 원본 1건의 상태를 되돌리기 위한 스냅샷(상태·잠금·휴지통·검토/최신버전 검토까지)
  function makeSnapshot(it) {
    var vs = versionListOf(it);
    return {
      stage: stageOf(it),
      locked: it.locked === true,
      deleted: it.deleted === true,
      review: cloneReview(it.review),
      v0: vs.length ? { stage: stageOf(vs[0]), review: cloneReview(vs[0].review) } : null,
      at: Date.now()
    };
  }
  function pushSnapshot(it, undo) {
    undo.push(makeSnapshot(it));
    if (undo.length > 20) undo.shift();
    return undo;
  }

  // 로컬 items 캐시에 반영하고 다시 그린다. (서버 value 리스너가 곧 최신값으로 덮어준다)
  async function commitItem(id, up) {
    var ref = db.ref(DATA_PATH + "/items/" + id);
    await ref.update(up);
    if (items && items[id]) {
      var cur = items[id];
      Object.keys(up).forEach(function (k) {
        var val = up[k] === null ? undefined : up[k];
        if (k.indexOf("versions/") === 0) {
          var parts = k.split("/");
          var vi = Number(parts[1]);
          var field = parts[2];
          if (Array.isArray(cur.versions) && cur.versions[vi]) cur.versions[vi][field] = val;
        } else {
          cur[k] = val;
        }
      });
    }
    render();
    refreshDetail();
  }

  // ===================== 상태 이동 · 승인 · 수정 요청 · 휴지통 · Undo =====================
  // 원본 1건을 다른 상태로 옮긴다(복제 없음). 대표님이 직접 바꾸면 locked=true (직원 자동 업데이트 잠금).
  async function changeStage(id, to) {
    if (!db || !id) return;
    if (!isEditor()) { denyAction("move", "편집 권한이 없어요. 대표님·관리자(티파)만 작업을 옮길 수 있어요."); return; }
    if (STAGE_KEYS.indexOf(to) === -1) return;
    var it = findItem(id);
    if (!it || isDeleted(it) || stageOf(it) === to) return;
    // QA 보완 2: locked:true 기록의 상태 이동은 대표님(CEO)만.
    if (isLocked(it) && !isCEO()) { denyAction("move-locked", LOCKED_MOVE_MSG); return; }
    var lockKey = "stage:" + id;
    if (actionLocks[lockKey]) return;
    actionLocks[lockKey] = true;
    try {
      var now = Date.now();
      var cur = stageOf(it);
      var undo = pushSnapshot(it, undoOf(it));
      var hist = historyOf(it);
      var manual = role === "ceo";
      var note;
      if (to === "hold") note = manual ? "대표님 수동 보류 · 직원 자동 업데이트 잠금" : actorLabel() + " 보류 이동";
      else if (to === "done") note = manual ? "대표님 수동 산출물 확정 · 직원 자동 업데이트 잠금" : actorLabel() + " 산출물 이동";
      else note = manual ? "대표님 수동 상태 이동 · 직원 자동 업데이트 잠금" : actorLabel() + " 상태 이동";
      hist.push({ at: now, actor: actorLabel(), from: cur, to: to, note: note });
      var up = { stage: to, updatedAt: now, history: hist, undo: undo };
      if (manual) up.locked = true;
      var vs = versionListOf(it);
      if (vs.length) up["versions/0/stage"] = to;
      // 완료(승인) 카드를 수동으로 컨펌 대기로 되돌릴 때는 이전 승인 표시를 지워 다시 컨펌할 수 있게 한다
      if (to === "confirm") {
        if (it.review && typeof it.review === "object" && it.review.decision === "approved") up.review = null;
        if (vs.length && vs[0].review && typeof vs[0].review === "object" && vs[0].review.decision === "approved") {
          up["versions/0/review"] = null;
        }
      }
      await commitItem(id, up);
      showArtToast("“" + (it.title || "항목") + "” → " + stageLabel(to) + (manual ? " · 🔒 직원 자동 업데이트 잠금" : ""));
    } catch (err) {
      alert("상태를 옮기지 못했어요: " + (err && err.message ? err.message : err));
    } finally {
      delete actionLocks[lockKey];
    }
  }

  async function undoRecord(id) {
    if (!db || !id) return;
    if (!isEditor()) { denyAction("undo", "편집 권한이 없어요. 대표님·관리자(티파)만 되돌릴 수 있어요."); return; }
    var it = findItem(id);
    if (!it) return;
    // QA 보완 2: locked:true 기록은 대표님만 되돌리기(편집) 가능.
    if (isLocked(it) && !isCEO()) { denyAction("undo-locked", LOCKED_EDIT_MSG); return; }
    var undo = undoOf(it);
    if (!undo.length) return;
    var lockKey = "undo:" + id;
    if (actionLocks[lockKey]) return;
    actionLocks[lockKey] = true;
    try {
      var now = Date.now();
      var snap = undo.pop();
      var curDel = isDeleted(it);
      var curStage = stageOf(it);
      var curLabel = curDel ? "휴지통" : stageLabel(curStage);
      var nextDel = !!snap.deleted;
      var nextStage = (STAGE_KEYS.indexOf(snap.stage) !== -1 || snap.stage === UNCLASSIFIED) ? snap.stage : curStage;
      var nextLabel = nextDel ? "휴지통" : stageLabel(nextStage);
      var hist = historyOf(it);
      hist.push({ at: now, actor: actorLabel(), from: curDel ? "trash" : curStage, to: nextDel ? "trash" : nextStage, note: "되돌리기(Undo)" });
      var up = { stage: stageWriteValue(nextStage), locked: !!snap.locked, deleted: nextDel, updatedAt: now, history: hist, undo: undo };
      if (nextDel) { up.deletedAt = snap.deletedAt || now; } else { up.deletedAt = null; }
      if (Object.prototype.hasOwnProperty.call(snap, "review")) up.review = snap.review || null;
      var vs = versionListOf(it);
      if (vs.length && snap.v0) {
        up["versions/0/stage"] = stageWriteValue(snap.v0.stage);
        up["versions/0/review"] = snap.v0.review || null;
      }
      await commitItem(id, up);
      showArtToast("되돌렸어요: " + curLabel + " → " + nextLabel);
    } catch (err) {
      alert("되돌리지 못했어요: " + (err && err.message ? err.message : err));
    } finally {
      delete actionLocks[lockKey];
    }
  }

  // 휴지통 이동(복구 가능 · 데이터 삭제 아님). opts.noClose=true 면 모달을 유지한다.
  async function trashRecord(id, opts) {
    opts = opts || {};
    if (!db || !id) return false;
    if (!isEditor()) { denyAction("trash", "편집 권한이 없어요. 대표님·관리자(티파)만 휴지통으로 옮길 수 있어요."); return false; }
    var it = findItem(id);
    if (!it || isDeleted(it)) return false;
    // QA 보완 2: locked:true 기록은 대표님만 편집(휴지통 이동) 가능.
    if (isLocked(it) && !isCEO()) { denyAction("trash-locked", LOCKED_EDIT_MSG); return false; }
    var lockKey = "trash:" + id;
    if (actionLocks[lockKey]) return false;
    actionLocks[lockKey] = true;
    try {
      var now = Date.now();
      var undo = pushSnapshot(it, undoOf(it));
      var hist = historyOf(it);
      hist.push({ at: now, actor: actorLabel(), from: stageOf(it), to: "trash", note: "휴지통 이동 · 복구 가능" });
      await commitItem(id, { deleted: true, deletedAt: now, updatedAt: now, history: hist, undo: undo });
      if (!opts.noClose) closeModal();
      showArtToast("“" + (it.title || "항목") + "”을(를) 휴지통으로 옮겼어요 · 복구 가능");
      return true;
    } catch (err) {
      if (opts.throwOnError) throw err;
      alert("휴지통으로 옮기지 못했어요: " + (err && err.message ? err.message : err));
      return false;
    } finally {
      delete actionLocks[lockKey];
    }
  }

  async function restoreRecord(id) {
    if (!db || !id) return;
    if (!isEditor()) { denyAction("restore", "편집 권한이 없어요. 대표님·관리자(티파)만 복구할 수 있어요."); return; }
    var it = findItem(id);
    if (!it || !isDeleted(it)) return;
    // QA 보완 2: locked:true 기록은 대표님만 복구(편집) 가능.
    if (isLocked(it) && !isCEO()) { denyAction("restore-locked", LOCKED_EDIT_MSG); return; }
    var lockKey = "restore:" + id;
    if (actionLocks[lockKey]) return;
    actionLocks[lockKey] = true;
    try {
      var now = Date.now();
      var undo = pushSnapshot(it, undoOf(it));
      var hist = historyOf(it);
      hist.push({ at: now, actor: actorLabel(), from: "trash", to: stageOf(it), note: "휴지통에서 복구" });
      await commitItem(id, { deleted: false, deletedAt: null, updatedAt: now, history: hist, undo: undo });
      showArtToast("“" + (it.title || "항목") + "” 복구 완료 → " + stageLabel(stageOf(it)));
    } catch (err) {
      alert("복구하지 못했어요: " + (err && err.message ? err.message : err));
    } finally {
      delete actionLocks[lockKey];
    }
  }

  async function toggleLock(id) {
    if (!db || !id) return;
    // QA 보완 2: 잠금 설정·해제는 대표님(CEO) 전용.
    if (!isCEO()) { denyAction("toggle-lock", CEO_ONLY_LOCK_MSG); return; }
    var it = findItem(id);
    if (!it || isDeleted(it)) return;
    var lockKey = "lock:" + id;
    if (actionLocks[lockKey]) return;
    actionLocks[lockKey] = true;
    try {
      var now = Date.now();
      var undo = pushSnapshot(it, undoOf(it));
      var next = !isLocked(it);
      var st = stageOf(it);
      var hist = historyOf(it);
      hist.push({ at: now, actor: actorLabel(), from: st, to: st, note: next ? "직원 자동 업데이트 잠금 (수동)" : "자동 업데이트 잠금 해제" });
      await commitItem(id, { locked: next, updatedAt: now, history: hist, undo: undo });
      showArtToast(next ? "🔒 직원 자동 업데이트 잠금" : "자동 업데이트 잠금 해제");
    } catch (err) {
      alert("잠금 상태를 바꾸지 못했어요: " + (err && err.message ? err.message : err));
    } finally {
      delete actionLocks[lockKey];
    }
  }

  // ===================== 기존 카드 액션 (승인 · 수정 요청 · 상태 이동 · 휴지통) =====================
  function revisionBoxFor(key) {
    var boxes = document.querySelectorAll(".art-revision-box");
    for (var i = 0; i < boxes.length; i++) {
      if (boxes[i].getAttribute("data-art-revision") === key) return boxes[i];
    }
    return null;
  }

  function versionIndexFor(it, verKey) {
    var vs = (it && Array.isArray(it.versions)) ? it.versions : [];
    for (var i = 0; i < vs.length; i++) {
      if (vs[i] && typeof vs[i] === "object" && String(vs[i].id || "") === verKey) return i;
    }
    return -1;
  }

  async function handleAction(id, action, verKey, nextStage) {
    if (!db || !id) return;
    if (!isEditor()) { denyAction(action, "편집 권한이 없어요. 대표님·관리자(티파)만 작업할 수 있어요."); return; }
    var it = findItem(id);
    if (!it) return;
    // QA 보완 1: 승인·수정 요청은 대표님(CEO) 전용 — 비-CEO는 쓰기 0건으로 즉시 차단.
    if (action === "approve" && !isCEO()) { denyAction("approve", CEO_ONLY_APPROVE_MSG); return; }
    if ((action === "request" || action === "revision-save" || action === "revision-cancel") && !isCEO()) { denyAction("revision", CEO_ONLY_REVISION_MSG); return; }
    var vk = verKey ? String(verKey) : "";
    var vIdx = vk ? versionIndexFor(it, vk) : -1;
    if (vk && vIdx < 0) return;
    var isLatestVer = vIdx === 0;
    var key = vk ? (id + "::" + vk) : id;
    var name = it.title ? "‘" + it.title + "’ " : "";
    var ref = db.ref(DATA_PATH + "/items/" + id);

    if (action === "delete") {
      if (vk) return; // 이전 버전은 읽기 전용
      if (isLocked(it) && !isCEO()) { denyAction("trash-locked", LOCKED_EDIT_MSG); return; }
      var vCount = versionListOf(it).length;
      var delMsg = vCount
        ? name + "프로젝트 카드를 휴지통으로 옮길까요?\n포함된 버전 " + vCount + "개가 함께 휴지통으로 가고, 작업 탭 > 휴지통에서 복구할 수 있어요."
        : name + "항목을 휴지통으로 옮길까요?\n작업 탭 > 휴지통에서 복구할 수 있어요.";
      if (!window.confirm(delMsg)) return;
      await trashRecord(id);
      return;
    }

    if (action === "move") {
      // 기존 1탭 상태 이동 버튼도 v2 상태 이동(이력·Undo·대표님 수동 잠금)으로 통일한다.
      await changeStage(id, String(nextStage || ""));
      return;
    }

    if (action === "approve") {
      if (actionLocks["approve:" + key]) return;
      actionLocks["approve:" + key] = true;
      try {
        var now = Date.now();
        var approved = { decision: "approved", comment: "", by: user.email || "", at: now };
        var upA = {};
        var undoA = pushSnapshot(it, undoOf(it));
        var histA = historyOf(it);
        histA.push({ at: now, actor: actorLabel(), from: stageOf(it), to: "progress", note: "✅ 컨펌 승인 · 진행중으로 이동" });
        // 승인하면 카드를 컨펌 → 진행중으로 옮긴다 (산출물 확정은 ‘산출물’ 버튼으로만)
        if (vIdx >= 0) {
          upA["versions/" + vIdx + "/stage"] = "progress";
          upA["versions/" + vIdx + "/review"] = approved;
          upA["versions/" + vIdx + "/updatedAt"] = now;
        }
        if (vIdx < 0 || isLatestVer) {
          upA.stage = "progress";
          upA.updatedAt = now;
          upA.review = approved;
        }
        upA.history = histA;
        upA.undo = undoA;
        try {
          await ref.update(upA);
          if (items && items[id]) {
            var curA = items[id];
            Object.keys(upA).forEach(function (k) {
              if (k.indexOf("versions/") === 0) {
                var p = k.split("/");
                if (Array.isArray(curA.versions) && curA.versions[Number(p[1])]) curA.versions[Number(p[1])][p[2]] = upA[k];
              } else curA[k] = upA[k];
            });
          }
          render();
          refreshDetail();
        } catch (err) {
          alert("승인 상태를 저장하지 못했어요: " + (err && err.message ? err.message : err));
          return;
        }
        showArtToast(APPROVED_SAVED_TOAST);
        // 컨펌 저장은 이미 성공 — 공방 알림이 실패해도 토스트 안내만 남긴다
        try {
          await postConfirmNotice(confirmNoticeText("approved", it, vIdx, ""));
        } catch (err) {
          console.error("confirm notice post error:", err);
          showArtToast(NOTICE_FAIL_TOAST.replace("{action}", "승인"));
        }
      } finally {
        delete actionLocks["approve:" + key];
      }
      return;
    }

    if (action === "request") {
      var box = revisionBoxFor(key);
      if (!box) return;
      var willShow = box.hidden;
      box.hidden = !willShow;
      if (willShow) {
        var ta = box.querySelector(".art-revision-input");
        if (ta) setTimeout(function () { try { ta.focus(); } catch (e) {} }, 30);
      }
      return;
    }

    if (action === "revision-cancel") {
      var box2 = revisionBoxFor(key);
      if (box2) box2.hidden = true;
      return;
    }

    if (action === "revision-save") {
      if (actionLocks["revision-save:" + key]) return;
      actionLocks["revision-save:" + key] = true;
      try {
        var box3 = revisionBoxFor(key);
        if (!box3) return;
        var input = box3.querySelector(".art-revision-input");
        var comment = String(input ? input.value : "").trim();
        if (!comment) {
          alert("수정 요청 내용을 한 줄 적어 주세요.");
          if (input) input.focus();
          return;
        }
        var now2 = Date.now();
        var revised = { decision: "revision", comment: comment, by: user.email || "", at: now2 };
        var upR = {};
        var undoR = pushSnapshot(it, undoOf(it));
        var histR = historyOf(it);
        histR.push({ at: now2, actor: actorLabel(), from: stageOf(it), to: "progress", note: "✏️ 수정 요청 저장 · 진행중으로 이동" });
        // 수정 요청을 저장하면 카드를 컨펌 → 진행중으로 함께 옮긴다 (컨펌 탭에서 즉시 내려감)
        if (vIdx >= 0) {
          upR["versions/" + vIdx + "/stage"] = "progress";
          upR["versions/" + vIdx + "/review"] = revised;
          upR["versions/" + vIdx + "/updatedAt"] = now2;
        }
        if (vIdx < 0 || isLatestVer) {
          upR.stage = "progress";
          upR.updatedAt = now2;
          upR.review = revised;
        }
        upR.history = histR;
        upR.undo = undoR;
        try {
          await ref.update(upR);
          if (items && items[id]) {
            var curR = items[id];
            Object.keys(upR).forEach(function (k) {
              if (k.indexOf("versions/") === 0) {
                var p2 = k.split("/");
                if (Array.isArray(curR.versions) && curR.versions[Number(p2[1])]) curR.versions[Number(p2[1])][p2[2]] = upR[k];
              } else curR[k] = upR[k];
            });
          }
          render();
          refreshDetail();
        } catch (err) {
          alert("수정 요청을 저장하지 못했어요: " + (err && err.message ? err.message : err));
          return;
        }
        showArtToast(REVISION_SAVED_TOAST);
        // 컨펌 저장은 이미 성공 — 공방 알림이 실패해도 토스트 안내만 남긴다
        try {
          await postConfirmNotice(confirmNoticeText("revision", it, vIdx, comment));
        } catch (err) {
          console.error("confirm notice post error:", err);
          showArtToast(NOTICE_FAIL_TOAST.replace("{action}", "수정 요청"));
        }
      } finally {
        delete actionLocks["revision-save:" + key];
      }
    }
  }

  // ===================== 원본 1건 상세 모달 (상태 이동 · Undo · 휴지통 · 이력) =====================
  function confirmStateOf(it) {
    var rv = it.review && typeof it.review === "object" ? it.review : null;
    var vs = versionListOf(it);
    if (!rv && vs.length && vs[0].review && typeof vs[0].review === "object") rv = vs[0].review;
    if (rv && rv.decision === "approved") return "승인";
    if (rv && rv.decision === "revision") return "수정 요청";
    if (stageOf(it) === "confirm") return "대기";
    return "—";
  }

  function historyListHtml(it) {
    var hist = historyOf(it).slice().reverse();
    if (!hist.length) {
      return '<ul class="w2-history-list" id="w2HistoryList"><li class="w2-history-empty">아직 기록된 변경 이력이 없어요</li></ul>';
    }
    return '<ul class="w2-history-list" id="w2HistoryList">' + hist.map(function (h) {
      var from = h && h.from ? stageLabel(h.from) : "—";
      var to = h && h.to ? stageLabel(h.to) : "—";
      var flow = (from === to)
        ? '<span class="w2-h-same">' + escHtml(from) + '</span>'
        : '<span class="w2-h-from">' + escHtml(from) + '</span><span class="w2-h-arrow">→</span><span class="w2-h-to">' + escHtml(to) + '</span>';
      return '<li>' +
        '<div class="w2-h-top"><b>' + escHtml(h.actor || "—") + '</b><span>' + escHtml(fmtHistAt(h.at)) + '</span></div>' +
        '<div class="w2-h-flow">' + flow + (h.note ? '<span class="w2-h-note">' + escHtml(h.note) + '</span>' : '') + '</div>' +
      '</li>';
    }).join("") + '</ul>';
  }

  function detailHtml(r) {
    var isDel = isDeleted(r);
    var st = stageOf(r);
    var lockBlocked = isLockedBlocked(r);
    var vs = versionListOf(r);
    var latestLabel = vs.length ? String(vs[0].label || vs[0].title || "버전 1") : String(r.version || "—");
    var badges = [];
    badges.push('<span class="art-stage stage-' + escAttr(isDel ? "trash" : st) + '">' + escHtml(isDel ? "🗑 휴지통" : STAGE_ICON_DOT[st] + " " + stageLabel(st)) + '</span>');
    if (isLocked(r)) badges.push('<span class="w2-mini-badge lock" data-testid="lock-badge">🔒 직원 자동 업데이트 잠금</span>');
    var cat = displayCategoryOf(r);
    if (cat) badges.push('<span class="w2-mini-badge cat">' + escHtml(cat) + '</span>');
    if (isDel) badges.push('<span class="w2-mini-badge trash">🗑 휴지통 · 복구 가능</span>');
    var badgeBox = $("w2ModalBadges");
    if (badgeBox) badgeBox.innerHTML = badges.join("");
    var titleEl = $("w2ModalTitle");
    if (titleEl) titleEl.textContent = displayTitleOf(r);

    var owner = r.owner ? String(r.owner) : (st === "idea" ? "미정" : "—");
    var html = '<div class="w2-info-grid">' +
      '<div><span class="w2-k">담당</span><span class="w2-v">' + escHtml(owner) + '</span></div>' +
      '<div><span class="w2-k">버전</span><span class="w2-v">' + escHtml(latestLabel) + '</span></div>' +
      '<div><span class="w2-k">검수자</span><span class="w2-v">' + escHtml(r.reviewer || "—") + '</span></div>' +
      '<div><span class="w2-k">컨펌 여부</span><span class="w2-v">' + escHtml(confirmStateOf(r)) + '</span></div>' +
      '<div><span class="w2-k">분류</span><span class="w2-v">' + escHtml(cat || "—") + '</span></div>' +
      '<div><span class="w2-k">출처</span><span class="w2-v">' + escHtml(r.source || "—") + '</span></div>' +
    '</div>';

    var nextText = r.next || r.statusDetail || "—";
    html += '<div class="w2-detail-block"><div class="w2-detail-k">다음 할 일</div><div class="w2-detail-v">' + escHtml(String(nextText)) + '</div></div>';
    if (r.memo) html += '<div class="w2-detail-block"><div class="w2-detail-k">원문 링크 / 메모</div><div class="w2-detail-v">' + escHtml(String(r.memo)) + '</div></div>';
    if (st === "hold" && !isDel) {
      html += '<div class="w2-card-hold">' +
        '<div><b>보류 이유</b>' + escHtml(String(r.holdReason || "미기재")) + '</div>' +
        '<div><b>재개 조건</b>' + escHtml(String(r.resumeCondition || "미정")) + '</div>' +
      '</div>';
    }
    if (st === UNCLASSIFIED && !isDel) {
      html += '<div class="w2-card-hold w2-uc-note" data-testid="unclassified-detail-note">' +
        '<div><b>⚠ 미분류/확인 필요</b> 상태값(stage)이 없거나 정의 외 값이에요. 아래 상태 이동으로 대표님이 분류해 주세요.</div>' +
      '</div>';
    }

    if (!isDel) {
      html += '<div class="w2-modal-sec">' +
        '<div class="w2-sec-title">상태 이동 <span class="w2-sec-hint">대표님이 직접 바꾸면 직원 자동 업데이트가 잠겨요</span></div>' +
        '<div class="w2-state-grid">' +
          STAGE_KEYS.map(function (s) {
            var curBtn = st === s;
            var dis = curBtn || lockBlocked;
            return '<button type="button" class="w2-state-btn' + (curBtn ? " current" : "") + (lockBlocked && !curBtn ? " is-locked-blocked" : "") + '" data-w2-status="' + s + '"' + (dis ? " disabled aria-disabled=\"true\"" : "") + (lockBlocked && !curBtn ? ' title="🔒 대표님이 잠근 카드는 대표님(CEO)만 이동할 수 있어요"' : "") + '>' + escHtml(STAGE_LABEL[s]) + '</button>';
          }).join("") +
        '</div>' +
        '<div class="w2-lock-note">' + (isLocked(r)
          ? '🔒 직원 자동 업데이트 잠금 상태예요 (대표님 수동 변경). ' + (isCEO()
              ? '<button type="button" id="w2UnlockBtn" class="w2-link-btn" data-testid="unlock-btn">잠금 해제</button>'
              : '대표님(CEO)만 잠금 해제·상태 이동을 할 수 있어요.')
          : (isCEO()
              ? '직원 자동 업데이트 허용 중 — 대표님이 상태를 바꾸면 잠금이 켜져요.'
              : '직원 자동 업데이트 허용 중 — 잠금 설정·해제는 대표님(CEO) 전용이에요.')) + '</div>' +
      '</div>';
    } else {
      html += '<div class="w2-modal-sec"><div class="w2-sec-title">휴지통</div>' +
        '<div class="w2-lock-note">🗑 휴지통에 있어요 — 복구하면 이전 상태(' + escHtml(stageLabel(st)) + ')로 돌아가요. 데이터는 지워지지 않았어요.</div></div>';
    }

    var undoLen = undoOf(r).length;
    html += '<div class="w2-modal-actions">' +
      '<button type="button" id="w2UndoBtn" class="w2-btn-outline" data-testid="undo-btn"' + ((undoLen && !lockBlocked) ? "" : " disabled") + '>↶ 되돌리기 (Undo)</button>' +
      (isDel
        ? '<button type="button" id="w2RestoreBtn" class="w2-btn-primary" data-testid="restore-btn"' + (lockBlocked ? ' disabled aria-disabled="true"' : '') + '>♻ 휴지통에서 복구</button>'
        : '<button type="button" id="w2TrashBtn" class="w2-btn-danger" data-testid="trash-btn"' + (lockBlocked ? ' disabled aria-disabled="true"' : '') + '>🗑 휴지통으로</button>') +
    '</div>';

    html += '<div class="w2-modal-sec">' +
      '<div class="w2-sec-title">변경 이력 <span class="w2-sec-hint">누가 · 언제 · 이전 → 이후</span></div>' +
      historyListHtml(r) +
    '</div>';

    var body = $("w2ModalBody");
    if (body) body.innerHTML = html;
  }

  function openModal(id) {
    var r = findItem(id);
    if (!r) return;
    modalId = id;
    detailHtml(r);
    var bd = $("w2ModalBackdrop");
    if (bd) bd.hidden = false;
    var body = $("w2ModalBody");
    if (body) body.scrollTop = 0;
    var closeBtn = $("w2ModalClose");
    if (closeBtn) { try { closeBtn.focus(); } catch (e) {} }
  }
  function closeModal() {
    modalId = null;
    var bd = $("w2ModalBackdrop");
    if (bd) bd.hidden = true;
  }
  function refreshDetail() {
    if (!modalId) return;
    var r = findItem(modalId);
    if (!r) { closeModal(); return; }
    detailHtml(r);
  }

  // ===================== 아이디어 등록 (같은 /revenue/artifacts/items 에 stage:"idea" 원본 1건) =====================
  function nextOrder() {
    var max = 0;
    itemsList().forEach(function (it) { if (typeof it.order === "number" && it.order > max) max = it.order; });
    return max + 1;
  }

  // ===================== v3: 진행중 4건 시드 (명시적 1회 버튼 · 비파괴 머지 · 멱등) =====================
  function seedTargetOf(sd) {
    var map = items || {};
    if (map[sd.id] && typeof map[sd.id] === "object") return sd.id;
    var al = sd.aliases || [];
    for (var i = 0; i < al.length; i++) {
      if (map[al[i]] && typeof map[al[i]] === "object") return al[i];
    }
    return sd.id;
  }
  // key -> "applied"(이미 시드됨) | "reuse"(기존 ID 재사용 머지 대상) | "new"(새로 생성) | "locked"(비-CEO가 잠긴 기존 카드라 건너뜀)
  function progressSeedStatus() {
    var res = {};
    PROGRESS_SEED.forEach(function (sd) {
      var tid = seedTargetOf(sd);
      var it = findItem(tid);
      if (!it) { res[sd.key] = "new"; return; }
      if (it.progressSeed === sd.key) { res[sd.key] = "applied"; return; }
      if (isLocked(it) && !isCEO()) { res[sd.key] = "locked"; return; }
      res[sd.key] = "reuse";
    });
    return res;
  }
  async function runProgressSeed(opts) {
    opts = opts || {};
    if (!db) return { ok: false, error: "DB_NOT_READY" };
    if (!isEditor()) { denyAction("progress-seed", "진행중 4건 시드는 대표님·관리자(티파)만 실행할 수 있어요."); return { ok: false, error: "forbidden" }; }
    if (seedBusy) return { ok: false, error: "busy" };
    seedBusy = true;
    try {
      var now = Date.now();
      var stt = progressSeedStatus();
      var up = {};
      var ord = nextOrder();
      var result = { created: [], merged: [], skippedLocked: [], alreadyApplied: [] };
      PROGRESS_SEED.forEach(function (sd) {
        var tid = seedTargetOf(sd);
        var it = findItem(tid);
        if (stt[sd.key] === "applied") { result.alreadyApplied.push(sd.label); return; }
        if (stt[sd.key] === "locked") { result.skippedLocked.push(sd.label); return; }
        if (!it) {
          ord += 1;
          var newItem = {
            title: sd.title, stage: "progress", icon: sd.icon, category: sd.category,
            owner: sd.owner, statusDetail: sd.statusDetail, next: sd.next, desc: sd.desc,
            progressLabel: sd.label, progressSeed: sd.key,
            source: "작업 > 진행중 4건 시드",
            order: ord, createdAt: now, updatedAt: now, locked: false, deleted: false,
            history: [{ at: now, actor: actorLabel(), from: "", to: "progress", note: "진행중 4건 시드 · " + sd.label }],
            undo: []
          };
          // v3.1: 시리즈 메타(게임 화번호 · 책 권번호 · 완짜랩 호차/분류)를 함께 기록
          ["seriesKey", "episodeNo", "bookNo", "issueNo", "issueTitle", "issueCategory"].forEach(function (mk) {
            if (sd[mk] !== undefined) newItem[mk] = sd[mk];
          });
          up[tid] = newItem;
          result.created.push(sd.label);
        } else {
          // 비파괴 머지: 버전·링크·설명·기존 이력은 보존하고 진행 현황 필드만 갱신
          // v3.1: 카드 제목은 표준형(시리즈·화별 / 서적 N권 / 완짜랩 N호)으로 정리 — 바뀐 경우 이전 제목과 이력을 보존
          var hist = historyOf(it);
          var oldTitle = String(it.title || "");
          var titleChanged = !!sd.title && oldTitle !== sd.title;
          hist.push({ at: now, actor: actorLabel(), from: stageOf(it), to: "progress",
            note: "진행중 4건 시드 머지 · 담당/상태/다음 행동 갱신" + (titleChanged ? (" · 제목 정리: ‘" + oldTitle + "’ → ‘" + sd.title + "’") : "") });
          up[tid + "/stage"] = "progress";
          up[tid + "/owner"] = sd.owner;
          up[tid + "/statusDetail"] = sd.statusDetail;
          up[tid + "/next"] = sd.next;
          up[tid + "/progressLabel"] = sd.label;
          up[tid + "/progressSeed"] = sd.key;
          up[tid + "/updatedAt"] = now;
          up[tid + "/history"] = hist;
          if (titleChanged) {
            up[tid + "/title"] = sd.title;
            if (oldTitle) up[tid + "/titleCleanedFrom"] = oldTitle;
          }
          ["seriesKey", "episodeNo", "bookNo", "issueNo", "issueTitle", "issueCategory"].forEach(function (mk) {
            if (sd[mk] !== undefined) up[tid + "/" + mk] = sd[mk];
          });
          if (!it.category) up[tid + "/category"] = sd.category;
          if (Array.isArray(it.versions) && it.versions.length) up[tid + "/versions/0/stage"] = "progress";
          result.merged.push(sd.label);
        }
      });
      if (Object.keys(up).length) await db.ref(DATA_PATH + "/items").update(up);
      lastSeedResult = result;
      render();
      if (!opts.silent) {
        if (result.created.length || result.merged.length) {
          showArtToast("진행중 4건 시드 완료 · 신규 " + result.created.length + " · 재사용 " + result.merged.length + (result.skippedLocked.length ? " · 잠김 건너뜀 " + result.skippedLocked.length : ""));
        } else if (result.skippedLocked.length) {
          showArtToast("잠긴 카드 " + result.skippedLocked.length + "건은 대표님(CEO)만 갱신할 수 있어요");
        } else {
          showArtToast("이미 진행중 4건 시드가 적용돼 있어요");
        }
      }
      return { ok: true, result: result };
    } catch (err) {
      console.error("progress seed error:", err);
      return { ok: false, error: String((err && err.message) || err) };
    } finally { seedBusy = false; }
  }

  // ===================== v3: 개편 이전 아이디어(옛 보드 board/cards) 복원 =====================
  // 원본 카드 ID·제목·내용·날짜·상태를 그대로 보존한다. stage 는 항상 "idea" — 원래 상태는 legacyStatus 에 원문 보존(임의로 confirm 처리 안 함).
  function legacyCardToIdea(cid, card, now, ord) {
    var summary = (card && card.summary && typeof card.summary === "object") ? card.summary : {};
    var memoParts = [];
    function addP(label, v) { if (v != null && String(v).trim()) memoParts.push(label + ": " + String(v).trim()); }
    addP("설명", summary.what || card.desc);
    addP("첫 확인", summary.firstCheck);
    addP("다음", card.next);
    addP("대표님 할 일", card.ceo_todo);
    addP("담당", card.owner);
    addP("가격", card.price);
    addP("기간", card.duration);
    addP("난이도", card.difficulty);
    var legacyStatus = (card && card.status != null && String(card.status).trim()) ? String(card.status).trim() : null;
    var probe = { title: card.title, desc: summary.what || "", statusDetail: card.next || "" };
    var kk = kindKeyOf(probe);
    var catKo = KIND_BY_KEY[kk] || "기타";
    return {
      title: String(card.title || "(제목 없음)"),
      stage: "idea",
      category: catKo,
      icon: "💡",
      memo: memoParts.join("\n"),
      source: "이전 보드 복원 · board/cards/" + cid,
      statusDetail: "복원된 이전 보드 안건 · 원래 상태: " + (legacyStatus || "미기록"),
      legacyStatus: legacyStatus,
      legacyStatusUnknown: legacyStatus === null,
      restoredFrom: "board/cards/" + cid,
      restoredAt: now,
      legacyId: cid,
      legacyOwner: card.owner || null,
      legacyNext: card.next || null,
      legacyCeoToDo: card.ceo_todo || null,
      createdAt: Number(card.createdAt) || now,
      legacyUpdatedAt: Number(card.updatedAt) || null,
      updatedAt: now,
      order: ord,
      locked: false,
      deleted: false,
      history: [{ at: now, actor: actorLabel(), from: "", to: "idea", note: "개편 이전 보드 카드 복원 · 원래 상태: " + (legacyStatus || "미기록") + " (confirm 으로 임의 변환 안 함)" }],
      undo: []
    };
  }
  async function restoreLegacyIdeas(opts) {
    opts = opts || {};
    if (!db) return { ok: false, error: "DB_NOT_READY" };
    if (!isEditor()) { denyAction("restore-ideas", "과거 아이디어 복원은 대표님·관리자(티파)만 할 수 있어요."); return { ok: false, error: "forbidden" }; }
    if (restoreBusy) return { ok: false, error: "busy" };
    restoreBusy = true;
    try {
      var snap = await db.ref("board/cards").once("value");
      var cards = snap.val() || {};
      var cids = Object.keys(cards).filter(function (cid) {
        return cards[cid] && typeof cards[cid] === "object" && !Array.isArray(cards[cid]);
      });
      var now = Date.now();
      var up = {};
      var ord = nextOrder();
      var restored = [], skipped = [];
      var map = items || {};
      cids.forEach(function (cid) {
        if (map[cid] && typeof map[cid] === "object") { skipped.push(cid); return; } // 원본 ID가 이미 있으면 중복 복원하지 않음
        ord += 1;
        up[cid] = legacyCardToIdea(cid, cards[cid], now, ord);
        restored.push(cid);
      });
      if (Object.keys(up).length) await db.ref(DATA_PATH + "/items").update(up);
      lastRestoreResult = { total: cids.length, restored: restored, skipped: skipped };
      render();
      if (!opts.silent) {
        if (restored.length) showArtToast("과거 아이디어 " + restored.length + "건 복원 · 건너뜀 " + skipped.length + "건(이미 있음)");
        else showArtToast(cids.length ? ("복원할 새 아이디어 없음 · 이미 " + skipped.length + "건 있음") : "복원할 이전 보드 카드가 없어요");
      }
      return { ok: true, result: lastRestoreResult };
    } catch (err) {
      console.error("legacy idea restore error:", err);
      return { ok: false, error: String((err && err.message) || err) };
    } finally { restoreBusy = false; }
  }

  // ===================== v3: 접힘 카드 펼침/접기 (선택 탭·검색어·필터·스크롤 유지) =====================
  function setCardExpanded(card, expanded) {
    if (!card) return;
    var id = card.getAttribute("data-art-id");
    var body = card.querySelector(".art-collapse-body");
    var head = card.querySelector("[data-art-toggle]");
    if (body) body.hidden = !expanded;
    card.classList.toggle("is-expanded", expanded);
    card.setAttribute("data-collapsed", expanded ? "false" : "true");
    if (head) head.setAttribute("aria-expanded", expanded ? "true" : "false");
    var caret = card.querySelector(".art-collapse-caret");
    if (caret) caret.textContent = expanded ? "▾" : "▸";
    if (id) {
      if (expanded) expandedCards[id] = true;
      else delete expandedCards[id];
    }
  }
  function toggleCardExpanded(card) {
    if (!card) return;
    setCardExpanded(card, !card.classList.contains("is-expanded"));
  }

  async function addIdea(payload) {
    if (!db) throw new Error("DB_NOT_READY");
    if (!isEditor()) throw new Error("LOGIN_REQUIRED");
    var p = payload || {};
    var title = String(p.title || "").replace(/\s+/g, " ").trim();
    if (!title) throw new Error("EMPTY_TITLE");
    if (title.length > 80) title = title.slice(0, 80);
    var category = String(p.category || "기타").trim() || "기타";
    if (IDEA_CATEGORIES.indexOf(category) === -1) category = "기타";
    var memo = String(p.memo || "").trim().slice(0, 600);
    var source = String(p.source || "작업 > 아이디어 등록").trim().slice(0, 80);
    var now = Date.now();
    var item = {
      title: title,
      stage: "idea",
      category: category,
      icon: "💡",
      memo: memo,
      source: source,
      statusDetail: "검토 대기 — 진행 여부 결정 전 (제작·비용 승인 아님)",
      createdAt: now,
      updatedAt: now,
      order: nextOrder(),
      locked: false,
      deleted: false,
      history: [{ at: now, actor: actorLabel(), from: "", to: "idea", note: source }],
      undo: []
    };
    var res = await db.ref(DATA_PATH + "/items").push(item);
    return { id: res && res.key ? res.key : "", title: title };
  }

  function showIdeaError(text) {
    var el = $("w2IdeaErr");
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ""; return; }
    el.textContent = text;
    el.hidden = false;
  }
  function openIdeaModal() {
    if (!isEditor()) return;
    var bd = $("w2IdeaBackdrop");
    var form = $("w2IdeaForm");
    if (form) form.reset();
    showIdeaError("");
    if (bd) bd.hidden = false;
    setTimeout(function () { var t = $("w2IdeaTitle"); if (t) { try { t.focus(); } catch (e) {} } }, 20);
  }
  function closeIdeaModal() {
    var bd = $("w2IdeaBackdrop");
    if (bd) bd.hidden = true;
    showIdeaError("");
  }
  async function submitIdeaForm(e) {
    e.preventDefault();
    if (!isEditor()) return;
    var titleEl = $("w2IdeaTitle");
    var title = String(titleEl ? titleEl.value : "").replace(/\s+/g, " ").trim();
    if (!title) {
      showIdeaError("제목을 입력해 주세요.");
      if (titleEl) { try { titleEl.focus(); } catch (err) {} }
      return;
    }
    var catEl = $("w2IdeaCategory");
    var memoEl = $("w2IdeaMemo");
    var btn = $("w2IdeaSubmit");
    if (btn) btn.disabled = true;
    try {
      var rec = await addIdea({
        title: title,
        category: catEl ? catEl.value : "기타",
        memo: memoEl ? memoEl.value : "",
        source: "작업 > 아이디어 등록"
      });
      closeIdeaModal();
      workFilter = "idea";
      render();
      showArtToast("“" + rec.title + "” 아이디어로 등록 · 제작·비용 승인 아님");
    } catch (err) {
      console.error("idea add error:", err);
      showIdeaError("아이디어를 저장하지 못했어요: " + (err && err.message ? err.message : err));
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ===================== 산출물 추가 모달 (기존 기능 보존) =====================
  function showAddError(text) {
    var el = $("artifactAddError");
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ""; return; }
    el.textContent = text;
    el.hidden = false;
  }
  function addVal(id) {
    var el = $(id);
    return el ? String(el.value || "").trim() : "";
  }
  function openAddModal() {
    if (!isEditor()) return;
    var m = $("artifactAddModal");
    if (!m) return;
    var f = $("artifactAddForm");
    if (f) f.reset();
    showAddError("");
    if ($("artifactAddStage")) $("artifactAddStage").value = "confirm";
    if (m.showModal) m.showModal(); else m.setAttribute("open", "");
    setTimeout(function () { try { $("artifactAddTitle").focus(); } catch (e) {} }, 30);
  }
  function closeAddModal() {
    var m = $("artifactAddModal");
    if (m && m.open && m.close) m.close();
  }

  async function submitNewArtifact(e) {
    e.preventDefault();
    if (!isEditor() || !db) return;
    var title = addVal("artifactAddTitle");
    if (!title) {
      showAddError("산출물 제목을 입력해 주세요.");
      if ($("artifactAddTitle")) $("artifactAddTitle").focus();
      return;
    }
    if (title.length > 120) { showAddError("제목은 120자 이내로 입력해 주세요."); return; }
    var stage = addVal("artifactAddStage") || "confirm";
    if (!STAGE_LABEL[stage] || stage === "idea") stage = "confirm";
    var url1 = addVal("artifactAddLink1Url");
    if (!safeUrl(url1)) {
      showAddError("링크 1 주소는 http:// 또는 https:// 로 시작하는 주소를 넣어 주세요.");
      if ($("artifactAddLink1Url")) $("artifactAddLink1Url").focus();
      return;
    }
    var url2 = addVal("artifactAddLink2Url");
    if (url2 && !safeUrl(url2)) {
      showAddError("링크 2 주소는 http:// 또는 https:// 로 시작하는 주소를 넣거나 비워 주세요.");
      if ($("artifactAddLink2Url")) $("artifactAddLink2Url").focus();
      return;
    }
    var links = [];
    function pushLink(label, url) {
      if (!url) return;
      var l = { label: label || "파일", url: url };
      var fid = extractDriveFileId(url);
      if (fid) l.fileId = fid;
      links.push(l);
    }
    pushLink(addVal("artifactAddLink1Label"), url1);
    pushLink(addVal("artifactAddLink2Label"), url2);
    var now = Date.now();
    var item = {
      title: title,
      stage: stage,
      statusDetail: addVal("artifactAddStatus"),
      checkPoint: addVal("artifactAddCheckPoint"),
      desc: addVal("artifactAddDesc"),
      icon: addVal("artifactAddIcon") || "📦",
      links: links,
      order: nextOrder(),
      createdAt: now,
      updatedAt: now,
      deleted: false,
      locked: false,
      history: [{ at: now, actor: actorLabel(), from: "", to: stage, note: "산출물 추가" }],
      undo: []
    };
    // v3: 종류 수동 지정(선택) — 비우면 자동 판별(kindKeyOf) · v3.1: '블로그' 추가(기존 '광고' 값도 호환)
    var manualCat = addVal("artifactAddCategory");
    if (manualCat && ["게임", "책", "블로그", "광고", "기타"].indexOf(manualCat) !== -1) item.category = manualCat;
    var saveBtn = $("artifactAddSaveBtn");
    if (saveBtn) saveBtn.disabled = true;
    showAddError("");
    try {
      await db.ref(DATA_PATH + "/items").push(item);
      var form = $("artifactAddForm");
      if (form) form.reset();
      closeAddModal();
      showArtToast("산출물이 등록됐어요 · " + stageLabel(stage));
    } catch (err) {
      showAddError("산출물을 저장하지 못했어요: " + (err && err.message ? err.message : err));
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  // ===================== v3.1: 완짜랩 전체 보기 모달 (검색 · 분류 필터 · 10개씩 페이지네이션) =====================
  function wzIssueHaystack(iss, item) {
    var parts = ["완짜랩", "호차", iss.no != null ? (iss.no + "호") : "", iss.no != null ? String(iss.no) : "",
      iss.name, iss.cat, iss.dateLabel, iss.url, iss.linkLabel];
    if (item) parts.push(searchHaystackOf(item));
    return parts.filter(Boolean).join(" \n ").toLowerCase();
  }
  function openWzModal(anchorId) {
    var doneList = filterWorkList(itemsList(), "done");
    var g = buildWzGroup(doneList);
    if (!g) return;
    if (anchorId) {
      var member = (g.anchorId === anchorId) || g.issues.some(function (x) { return x.id === anchorId; });
      if (!member) return;
    }
    var byId = {};
    g.items.forEach(function (it) { byId[it.id] = it; });
    wzIssues = g.issues.map(function (iss) {
      var copy = Object.assign({}, iss);
      copy.hay = wzIssueHaystack(iss, byId[iss.id]);
      return copy;
    });
    wzAnchorId = g.anchorId;
    wzQuery = "";
    wzCat = "all";
    wzPage = 1;
    wzOpen = true;
    var inp = $("wzSearchInput");
    if (inp) inp.value = "";
    var scroll = $("wzModalScroll");
    if (scroll) scroll.scrollTop = 0;
    renderWzModal();
    var bd = $("wzModalBackdrop");
    if (bd) bd.hidden = false;
  }
  function closeWzModal() {
    wzOpen = false;
    wzAnchorId = null;
    wzQuery = "";
    wzCat = "all";
    wzPage = 1;
    var bd = $("wzModalBackdrop");
    if (bd) bd.hidden = true;
  }
  function wzModalFiltered() {
    var q = wzQuery.trim().toLowerCase();
    return wzIssues.filter(function (iss) {
      if (wzCat !== "all" && iss.cat !== wzCat) return false;
      if (q && iss.hay.indexOf(q) === -1) return false;
      return true;
    });
  }
  function wzModalRowHtml(iss) {
    var linkHtml = iss.url
      ? '<a class="wz-row-link" data-testid="wz-row-link" href="' + escAttr(iss.url) + '" target="_blank" rel="noopener noreferrer">티스토리 보기 ↗</a>'
      : '<span class="wz-row-nolink">발행 링크 없음</span>';
    return '<li class="wz-item" data-testid="wz-item" data-wz-issue="' + escAttr(iss.no != null ? String(iss.no) : "") + '" data-wz-cat="' + escAttr(iss.cat || "") + '">' +
      '<span class="wz-no">' + escHtml(wzIssueNoLabel(iss)) + '</span>' +
      '<div class="wz-main">' +
        '<div class="wz-name">' + escHtml(iss.name || "") + '</div>' +
        '<div class="wz-meta">' +
          (iss.cat ? '<span class="wz-chip">' + escHtml(iss.cat) + '</span>' : '<span class="wz-chip none">분류 미지정</span>') +
          '<span class="wz-date">' + escHtml(iss.dateLabel || "") + '</span>' +
        '</div>' +
      '</div>' +
      linkHtml +
    '</li>';
  }
  function wzPageButtons(cur, pages) {
    var items = [];
    if (pages <= 7) {
      for (var i = 1; i <= pages; i++) items.push(i);
    } else if (cur <= 4) {
      items = [1, 2, 3, 4, 5, "…", pages];
    } else if (cur >= pages - 3) {
      items = [1, "…", pages - 4, pages - 3, pages - 2, pages - 1, pages];
    } else {
      items = [1, "…", cur - 1, cur, cur + 1, "…", pages];
    }
    return items.map(function (p) {
      if (p === "…") return '<span class="wz-pg-sep" aria-hidden="true">…</span>';
      return '<button type="button" class="wz-pg' + (p === cur ? " active" : "") + '" data-wz-page="' + p + '" data-testid="wz-page-' + p + '" aria-current="' + (p === cur ? "page" : "false") + '">' + p + '</button>';
    }).join('<span class="wz-pg-dot" aria-hidden="true">·</span>');
  }
  function renderWzModal() {
    if (!wzOpen) return;
    var total = wzIssues.length;
    var catCounts = { all: total };
    WZ_CATS.forEach(function (c) { catCounts[c] = wzIssues.filter(function (iss) { return iss.cat === c; }).length; });
    var catWrap = $("wzCatFilters");
    if (catWrap) {
      var catBtns = catWrap.querySelectorAll("[data-wz-cat]");
      for (var i = 0; i < catBtns.length; i++) {
        var ck = catBtns[i].getAttribute("data-wz-cat");
        var on = ck === wzCat;
        catBtns[i].classList.toggle("active", on);
        catBtns[i].setAttribute("aria-selected", on ? "true" : "false");
        var cc = catBtns[i].querySelector(".wz-ccount");
        if (cc) cc.textContent = String(catCounts[ck] || 0);
      }
    }
    var filtered = wzModalFiltered();
    var pages = Math.max(1, Math.ceil(filtered.length / WZ_PAGE_SIZE));
    if (wzPage > pages) wzPage = pages;
    if (wzPage < 1) wzPage = 1;
    var start = (wzPage - 1) * WZ_PAGE_SIZE;
    var pageRows = filtered.slice(start, start + WZ_PAGE_SIZE);
    var q = wzQuery.trim();
    var sub = $("wzModalSub");
    if (sub) {
      sub.textContent = "전체 " + total + "호" + ((q || wzCat !== "all") ? (" · 조건에 맞는 " + filtered.length + "호") : "") + " · 10호씩 보기";
    }
    var rc = $("wzResultCount");
    if (rc) {
      if (!filtered.length) rc.textContent = "조건에 맞는 호차가 없어요";
      else rc.textContent = (q || wzCat !== "all" ? "검색 결과 " + filtered.length + "호 · " : "") + (start + 1) + "–" + (start + pageRows.length) + "호";
    }
    var listEl = $("wzList");
    if (listEl) listEl.innerHTML = pageRows.map(wzModalRowHtml).join("");
    var emptyEl = $("wzEmpty");
    if (emptyEl) emptyEl.hidden = filtered.length !== 0;
    var pagerEl = $("wzPager");
    if (pagerEl) pagerEl.hidden = filtered.length === 0;
    var label = $("wzPageLabel");
    if (label) label.textContent = wzPage + "/" + pages;
    var pagesEl = $("wzPages");
    if (pagesEl) pagesEl.innerHTML = wzPageButtons(wzPage, pages);
    var prev = $("wzPrev");
    if (prev) prev.disabled = wzPage <= 1;
    var next = $("wzNext");
    if (next) next.disabled = wzPage >= pages;
    var clr = $("wzSearchClear");
    if (clr) clr.hidden = !wzQuery;
    var scroll = $("wzModalScroll");
    if (scroll) scroll.scrollTop = 0;
  }

  // ===================== UI 바인딩 =====================
  function bindUi() {
    if (bound) return;
    bound = true;

    var googleBtn = $("artifactsGoogleBtn");
    if (googleBtn) {
      googleBtn.addEventListener("click", async function () {
        showNotice("");
        googleBtn.disabled = true;
        try {
          var provider = new firebase.auth.GoogleAuthProvider();
          await auth.signInWithPopup(provider);
        } catch (err) {
          var code = err && err.code;
          if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
            showNotice("인앱 브라우저에서는 Google 로그인 팝업이 차단될 수 있어요. Safari로 열어 다시 시도해 주세요!");
          } else if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
            // 사용자가 로그인 창을 닫음
          } else {
            console.error("artifacts google login error:", err);
            showNotice("로그인에 실패했어요: " + (err && err.message ? err.message : err));
          }
        } finally {
          googleBtn.disabled = false;
        }
      });
    }

    var emailForm = $("artifactsEmailForm");
    if (emailForm) {
      emailForm.addEventListener("submit", async function (e) {
        e.preventDefault();
        showNotice("");
        var em = $("artifactsEmailInput").value.trim();
        var pw = $("artifactsPasswordInput").value;
        var btn = $("artifactsEmailBtn");
        if (btn) btn.disabled = true;
        try {
          await auth.signInWithEmailAndPassword(em, pw);
          $("artifactsPasswordInput").value = "";
        } catch (err) {
          console.error("artifacts email login error:", err);
          showNotice("이메일 로그인에 실패했어요: " + (err && err.message ? err.message : err));
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    function doLogout() {
      if (typeof opts.onLogout === "function") opts.onLogout();
      else if (auth) auth.signOut();
    }
    if ($("artifactsLogoutBtn")) $("artifactsLogoutBtn").addEventListener("click", doLogout);
    if ($("artifactsDeniedLogoutBtn")) $("artifactsDeniedLogoutBtn").addEventListener("click", doLogout);

    if ($("artifactAddBtn")) $("artifactAddBtn").addEventListener("click", openAddModal);
    if ($("artifactAddForm")) $("artifactAddForm").addEventListener("submit", submitNewArtifact);
    if ($("artifactAddCancelBtn")) $("artifactAddCancelBtn").addEventListener("click", closeAddModal);
    if ($("artifactAddTitle")) $("artifactAddTitle").addEventListener("input", function () { showAddError(""); });

    // ---- v2 작업 탭 상단/필터 ----
    var scrollBox = $("artifactsView");
    function rerenderWork() {
      render();
      if (scrollBox) scrollBox.scrollTop = 0;
    }
    if ($("confirmJumpBtn")) $("confirmJumpBtn").addEventListener("click", function () {
      workFilter = (workFilter === "confirm") ? "progress" : "confirm";
      rerenderWork();
    });
    if ($("trashToggleBtn")) $("trashToggleBtn").addEventListener("click", function () {
      workFilter = (workFilter === "trash") ? "progress" : "trash";
      rerenderWork();
    });
    var chipWrap = $("workFilters");
    if (chipWrap) chipWrap.addEventListener("click", function (e) {
      var chip = e.target.closest("[data-filter]");
      if (!chip) return;
      workFilter = chip.getAttribute("data-filter") || "progress";
      rerenderWork();
    });
    // QA 보완 3: 미분류/확인 필요 배지 → 그룹 보기 토글
    if ($("unclassifiedJumpBtn")) $("unclassifiedJumpBtn").addEventListener("click", function () {
      workFilter = (workFilter === UNCLASSIFIED) ? "progress" : UNCLASSIFIED;
      rerenderWork();
    });
    if ($("addIdeaBtn")) $("addIdeaBtn").addEventListener("click", openIdeaModal);

    // ---- v3: 진행중 4건 시드 버튼 (명시적 1회 · 편집자) ----
    if ($("seedProgressBtn")) $("seedProgressBtn").addEventListener("click", async function () {
      if (!isEditor() || seedBusy) return;
      var stt = progressSeedStatus();
      var nNew = 0, nReuse = 0, nLocked = 0;
      PROGRESS_SEED.forEach(function (sd) {
        if (stt[sd.key] === "new") nNew++;
        else if (stt[sd.key] === "reuse") nReuse++;
        else if (stt[sd.key] === "locked") nLocked++;
      });
      if (!nNew && !nReuse && !nLocked) { showArtToast("이미 진행중 4건 시드가 적용돼 있어요"); return; }
      var msg = "작업 > 진행중 4건을 시드할까요?\n\n" +
        PROGRESS_SEED.map(function (sd) {
          var s = stt[sd.key];
          return "· " + sd.label + (s === "new" ? " (신규)" : s === "reuse" ? " (기존 ID 재사용)" : s === "locked" ? " (잠김 · CEO만)" : " (이미 적용)");
        }).join("\n") +
        "\n\n신규 " + nNew + "건 · 기존 ID 재사용 " + nReuse + "건" + (nLocked ? " · 잠김 건너뜀 " + nLocked + "건" : "") +
        "\n기존 카드는 제목·버전·링크를 그대로 두고 담당/상태/다음 행동만 갱신해요. 1회성입니다.";
      if (!window.confirm(msg)) return;
      await runProgressSeed();
    });
    // ---- v3: 과거 아이디어(옐 보드) 복원 버튼 ----
    if ($("restoreIdeasBtn")) $("restoreIdeasBtn").addEventListener("click", async function () {
      if (!isEditor() || restoreBusy) return;
      if (!window.confirm("개편 이전 보드(board/cards)의 안건을 아이디어로 복원할까요?\n원본 ID·제목·내용·날짜·상태를 그대로 보존하고, 이미 있는 ID는 건너뜁니다. (임의로 컨펌 처리하지 않음)")) return;
      await restoreLegacyIdeas();
    });

    // ---- v3: 산출물 종류 탭 ----
    var kindTabs = $("outputKindTabs");
    if (kindTabs) kindTabs.addEventListener("click", function (e) {
      var b = e.target.closest("[data-kind]");
      if (!b) return;
      doneKind = b.getAttribute("data-kind") || "all";
      rerenderWork();
    });

    // ---- v3: 산출물 검색 토글 · 입력 · 지우기 ----
    if ($("outputSearchToggle")) $("outputSearchToggle").addEventListener("click", function () {
      outSearchOpen = !outSearchOpen;
      if (!outSearchOpen) outSearchQuery = "";
      render();
      if (outSearchOpen) {
        var inp0 = $("outputSearchInput");
        if (inp0) setTimeout(function () { try { inp0.focus(); } catch (e) {} }, 20);
      }
    });
    if ($("outputSearchInput")) $("outputSearchInput").addEventListener("input", function (e) {
      outSearchQuery = String((e && e.target && e.target.value) || "");
      render();
    });
    if ($("outputSearchClear")) $("outputSearchClear").addEventListener("click", function () {
      outSearchQuery = "";
      var inp1 = $("outputSearchInput");
      if (inp1) { inp1.value = ""; try { inp1.focus(); } catch (e) {} }
      render();
    });

    // ---- 작업 카드 클릭: 상세/상태 이동 모달 · 기존 카드 액션 버튼 ----
    var grid = $("artifactsGrid");
    if (grid) {
      grid.addEventListener("click", function (e) {
        // v3.1: 완짜랩 통 카드 → 전체 보기 버튼
        var wzBtn = e.target.closest ? e.target.closest("[data-wz-open-all]") : null;
        if (wzBtn) {
          e.preventDefault();
          openWzModal(wzBtn.getAttribute("data-wz-open-all"));
          return;
        }
        var pv = e.target.closest ? e.target.closest("[data-art-preview-key]") : null;
        if (pv) {
          e.preventDefault();
          openPreviewFromButton(pv);
          return;
        }
        // v3: 접힘 카드 머리(요약) 클릭 → 펼침/접기 (대표 링크·버튼은 기본 동작)
        var tg = e.target.closest ? e.target.closest("[data-art-toggle]") : null;
        if (tg) {
          if (e.target.closest("a, button, input, textarea, select")) return;
          e.preventDefault();
          toggleCardExpanded(tg.closest(".art-card"));
          return;
        }
        var btn = e.target.closest("[data-art-action]");
        if (btn) {
          e.preventDefault();
          handleAction(btn.getAttribute("data-art-id"), btn.getAttribute("data-art-action"), btn.getAttribute("data-art-ver") || "", btn.getAttribute("data-art-stage") || "");
          return;
        }
        var openBtn = e.target.closest("[data-w2-open]");
        if (openBtn) {
          e.preventDefault();
          openModal(openBtn.getAttribute("data-w2-open"));
          return;
        }
        if (e.target.closest("a, summary, details, input, textarea, select, label, img, video")) return;
        var card = e.target.closest(".art-card");
        if (card) openModal(card.getAttribute("data-art-id"));
      });
      // v3: 키보드 Enter/Space 로도 접힘 카드 펼침/접기
      grid.addEventListener("keydown", function (e) {
        if (e.key !== "Enter" && e.key !== " " && e.key !== "Spacebar") return;
        var tg = e.target.closest ? e.target.closest("[data-art-toggle]") : null;
        if (!tg) return;
        e.preventDefault();
        toggleCardExpanded(tg.closest(".art-card"));
      });
    }

    // ---- 상세 모달 ----
    if ($("w2ModalClose")) $("w2ModalClose").addEventListener("click", closeModal);
    var mb = $("w2ModalBackdrop");
    if (mb) mb.addEventListener("click", function (e) { if (e.target === mb) closeModal(); });
    var mbody = $("w2ModalBody");
    if (mbody) mbody.addEventListener("click", function (e) {
      if (!modalId) return;
      var sb = e.target.closest(".w2-state-btn");
      if (sb) { if (!sb.disabled) changeStage(modalId, sb.getAttribute("data-w2-status")); return; }
      if (e.target.closest("#w2UndoBtn")) { undoRecord(modalId); return; }
      if (e.target.closest("#w2TrashBtn")) { trashRecord(modalId); return; }
      if (e.target.closest("#w2RestoreBtn")) { restoreRecord(modalId); return; }
      if (e.target.closest("#w2UnlockBtn")) { toggleLock(modalId); return; }
    });

    // ---- 아이디어 등록 모달 ----
    if ($("w2IdeaClose")) $("w2IdeaClose").addEventListener("click", closeIdeaModal);
    if ($("w2IdeaCancel")) $("w2IdeaCancel").addEventListener("click", closeIdeaModal);
    var ib = $("w2IdeaBackdrop");
    if (ib) ib.addEventListener("click", function (e) { if (e.target === ib) closeIdeaModal(); });
    if ($("w2IdeaForm")) $("w2IdeaForm").addEventListener("submit", submitIdeaForm);
    if ($("w2IdeaTitle")) $("w2IdeaTitle").addEventListener("input", function () { showIdeaError(""); });

    // ---- v3.1: 완짜랩 전체 보기 모달 ----
    if ($("wzModalClose")) $("wzModalClose").addEventListener("click", closeWzModal);
    var wzb = $("wzModalBackdrop");
    if (wzb) wzb.addEventListener("click", function (e) { if (e.target === wzb) closeWzModal(); });
    if ($("wzSearchInput")) $("wzSearchInput").addEventListener("input", function (e) {
      wzQuery = String((e && e.target && e.target.value) || "");
      wzPage = 1;
      renderWzModal();
    });
    if ($("wzSearchClear")) $("wzSearchClear").addEventListener("click", function () {
      wzQuery = "";
      var wi = $("wzSearchInput");
      if (wi) { wi.value = ""; try { wi.focus(); } catch (e) {} }
      wzPage = 1;
      renderWzModal();
    });
    if ($("wzCatFilters")) $("wzCatFilters").addEventListener("click", function (e) {
      var b = e.target.closest ? e.target.closest("[data-wz-cat]") : null;
      if (!b) return;
      wzCat = b.getAttribute("data-wz-cat") || "all";
      wzPage = 1;
      renderWzModal();
    });
    if ($("wzPages")) $("wzPages").addEventListener("click", function (e) {
      var b = e.target.closest ? e.target.closest("[data-wz-page]") : null;
      if (!b) return;
      wzPage = Number(b.getAttribute("data-wz-page")) || 1;
      renderWzModal();
    });
    if ($("wzPrev")) $("wzPrev").addEventListener("click", function () {
      if (wzPage > 1) { wzPage -= 1; renderWzModal(); }
    });
    if ($("wzNext")) $("wzNext").addEventListener("click", function () {
      wzPage += 1; renderWzModal();
    });

    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      var mbd = $("w2ModalBackdrop");
      if (mbd && !mbd.hidden) { closeModal(); return; }
      var wbd = $("wzModalBackdrop");
      if (wbd && !wbd.hidden) { closeWzModal(); return; }
      var ibd = $("w2IdeaBackdrop");
      if (ibd && !ibd.hidden) closeIdeaModal();
    });
  }

  function init(options) {
    opts = options || {};
    auth = opts.auth || null;
    db = opts.db || null;
    workFilter = "progress";
    bindUi();
    if (!auth || !db) {
      console.error("WasabiArtifacts.init: auth/db missing");
      return false;
    }
    auth.onAuthStateChanged(handleAuth);
    return true;
  }

  window.WasabiArtifacts = {
    init: init,
    refresh: function () { refreshUi(); },
    // 채팅 탭 "아이디어로 보내기" 등에서 호출 — 작업 > 아이디어에 원본 1건 등록
    addIdea: addIdea,
    canEdit: function () { return isEditor() && !!db && !!user; },
    // QA 보완 1: 승인·수정 요청은 CEO 계정 + 로그인 상태에서만.
    canApprove: function () { return isCEO() && !!db && !!user; },
    isCEO: isCEO,
    getRole: function () { return role; },
    getWorkFilter: function () { return workFilter; },
    getLastDenial: function () { return lastDenial; },
    // QA 보완 1·2: 직접 호출 가드 검증용 핸들러 노출. (클라이언트 가드는 서버 규칙 대체가 아님 — 서버 규칙 미확인)
    handleAction: handleAction,
    changeStage: changeStage,
    undoRecord: undoRecord,
    trashRecord: trashRecord,
    restoreRecord: restoreRecord,
    toggleLock: toggleLock,
    // v3: 진행중 4건 시드 · 옘 아이디어 복원 · 산출물 종류/보관 판정 (검증·직접 호출용)
    runProgressSeed: runProgressSeed,
    progressSeedStatus: progressSeedStatus,
    restoreLegacyIdeas: restoreLegacyIdeas,
    kindKeyOf: kindKeyOf,
    kindLabelOf: kindLabelOf,
    doneDateOf: doneDateOf,
    isArchivedDone: isArchivedDone,
    isTrashCandidate: isTrashCandidate,
    getDoneKind: function () { return doneKind; },
    getOutSearchQuery: function () { return outSearchQuery; },
    getExpandedCards: function () { return Object.keys(expandedCards); },
    getLastSeedResult: function () { return lastSeedResult; },
    getLastRestoreResult: function () { return lastRestoreResult; },
    // v3.1: 제목 표준형 · 완짜랩 통 1카드 · 전체 보기 모달 상태(검증·직접 호출용)
    displayTitleOf: displayTitleOf,
    kindLabelOf: kindLabelOf,
    getWanzzalabGroup: function () {
      var g = buildWzGroup(filterWorkList(itemsList(), "done"));
      if (!g) return null;
      return {
        anchorId: g.anchorId, count: g.count, latestNo: g.latest ? g.latest.no : null,
        latestDone: g.latestDone,
        issues: g.issues.map(function (iss) {
          return { id: iss.id, no: iss.no, name: iss.name, cat: iss.cat, date: iss.date, url: iss.url };
        })
      };
    },
    getWzModalState: function () {
      var filtered = wzModalFiltered();
      var pages = Math.max(1, Math.ceil(filtered.length / WZ_PAGE_SIZE));
      var start = (wzPage - 1) * WZ_PAGE_SIZE;
      return {
        open: wzOpen, anchorId: wzAnchorId, query: wzQuery, cat: wzCat, page: wzPage, pages: pages,
        total: wzIssues.length, filtered: filtered.length,
        pageIssues: filtered.slice(start, start + WZ_PAGE_SIZE).map(function (iss) { return iss.no; })
      };
    },
    openWzModal: openWzModal,
    closeWzModal: closeWzModal
  };
})();
