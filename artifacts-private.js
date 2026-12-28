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
  var STAGE_LABEL = { idea: "아이디어", progress: "진행중", confirm: "컨펌 대기", done: "산출물", hold: "보류", trash: "휴지통" };
  var STAGE_SHORT = { idea: "아이디어", progress: "진행중", confirm: "컨펌", done: "산출물", hold: "보류" };
  var STAGE_KEYS = ["idea", "progress", "confirm", "done", "hold"]; // 상세 모달 상태 이동 버튼 순서
  var STAGE_ORDER = { progress: 0, confirm: 1, hold: 2, done: 3, idea: 4 };
  var STAGE_ICON_DOT = { idea: "💡", progress: "🔵", confirm: "🟠", done: "🟢", hold: "⚪", trash: "🗑" };
  var MOVE_TOAST = { progress: "진행중으로 옮겼어요", confirm: "컨펌 대기로 옮겼어요", hold: "보류로 옮겼어요", done: "산출물로 옮겼어요" };
  var REVISION_SAVED_TOAST = "수정 요청 저장 · 진행중으로 이동됨";
  var APPROVED_SAVED_TOAST = "✅ 승인 저장 · 진행중으로 이동됨";
  var NOTICE_FAIL_TOAST = "{action}은 저장됐지만 공방 알림은 못 올렸어요";
  var IDEA_CATEGORIES = ["책", "게임", "광고", "도구", "기타"];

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
  function isEditor() { return role === "ceo" || role === "tifa"; }
  function actorLabel() {
    if (role === "ceo") return "대표님";
    if (role === "tifa") return "관리자(티파)";
    return (user && user.email) || "알 수 없음";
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

  // 기존 데이터 호환: stage 가 없으면 예전과 같이 confirm 으로 본다. idea 포함.
  function stageOf(it) {
    var s = it && it.stage;
    return (s === "progress" || s === "done" || s === "hold" || s === "confirm" || s === "idea") ? s : "confirm";
  }
  function isDeleted(it) { return !!(it && it.deleted === true); }
  function isLocked(it) { return !!(it && it.locked === true); }
  function categoryOf(it) {
    var c = it && it.category ? String(it.category).trim() : "";
    return c;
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
    return live.filter(function (it) { return stageOf(it) === filter; });
  }

  function workCounts() {
    var all = itemsList();
    var live = all.filter(function (it) { return !isDeleted(it); });
    var c = { progress: 0, done: 0, idea: 0, hold: 0, confirm: 0, trash: 0 };
    live.forEach(function (it) {
      var st = stageOf(it);
      if (st === "progress" || st === "confirm") c.progress++;
      else if (st === "done") c.done++;
      else if (st === "idea") c.idea++;
      else if (st === "hold") c.hold++;
      if (st === "confirm") c.confirm++; // 단일 원본 레코드(카드 1개) 기준 — 버전 수와 무관
    });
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
  function moveButtonsHtml(c, curStage, targets) {
    var list = targets || STAGES.map(function (s) { return s.key; }).filter(function (k) { return k !== curStage; });
    return list.map(function (k) {
      return '<button type="button" class="card-action-btn act-move move-' + escAttr(k) + '" data-art-action="move" data-art-id="' + escAttr(c.id) + '" data-art-stage="' + escAttr(k) + '">' +
        escHtml(STAGE_ICON_DOT[k] + " " + STAGE_SHORT[k]) + '</button>';
    }).join("");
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
      var approveTxt = vk ? (approved ? "✅ 승인됨" : "✅ 컨펌 승인") : (approved ? "✅ 승인됨" : "✅ 승인");
      var requestTxt = vk ? "↩️ 수정 요청" : "✏️ 수정 요청";
      var html = '<div class="art-actions' + (vk ? " art-ver-actions" : "") + ' art-action-grid">' +
          '<button type="button" class="card-action-btn act-approve" data-art-action="approve" data-art-id="' + id + '"' + verAttr + (approved ? " disabled" : "") + '>' + approveTxt + '</button>' +
          '<button type="button" class="card-action-btn act-hold" data-art-action="request" data-art-id="' + id + '"' + verAttr + '>' + requestTxt + '</button>' +
          moveButtonsHtml(c, cardStage, ["hold", "done"]) +
        '</div>';
      if (!vk) {
        html += '<div class="art-actions art-card-actions">' +
          '<button type="button" class="card-action-btn act-delete" data-art-action="delete" data-art-id="' + id + '">휴지통으로</button>' +
        '</div>';
      }
      html += '<div class="art-revision-box" data-art-revision="' + key + '" hidden>' +
          '<label class="art-revision-label">수정 요청 메모' +
            '<textarea class="art-revision-input" rows="2" placeholder="예: 카드 문구를 더 짧게 다듬어 주세요">' + escHtml(existing) + '</textarea>' +
          '</label>' +
          '<div class="art-revision-actions">' +
            '<button type="button" class="btn-sm" data-art-action="revision-cancel" data-art-id="' + id + '"' + verAttr + '>취소</button>' +
            '<button type="button" class="card-action-btn act-approve" data-art-action="revision-save" data-art-id="' + id + '"' + verAttr + '>수정 요청 남기기</button>' +
          '</div>' +
        '</div>';
      return html;
    }

    // 단일 카드 중 비-confirm 카드: 상태 이동 버튼만 (+ 휴지통)
    return '<div class="art-actions art-move-row">' + moveButtonsHtml(c, cardStage) + '</div>' +
      '<div class="art-actions art-card-actions">' +
        '<button type="button" class="card-action-btn act-delete" data-art-action="delete" data-art-id="' + id + '">휴지통으로</button>' +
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

  function v2BadgesHtml(c, st) {
    var html = "";
    if (isLocked(c)) html += '<span class="w2-mini-badge lock" data-testid="lock-badge">🔒 직원 자동 업데이트 잠금</span>';
    var cat = categoryOf(c);
    if (cat) html += '<span class="w2-mini-badge cat">' + escHtml(cat) + '</span>';
    if (isDeleted(c)) html += '<span class="w2-mini-badge trash" data-testid="trash-badge">🗑 휴지통 · 복구 가능</span>';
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

  // 아이디어 전용 카드 (버전·링크 없는 간단한 원본 기록)
  function ideaCardHtml(c) {
    var del = isDeleted(c);
    var icon = c.icon ? escHtml(String(c.icon)) : "💡";
    var title = escHtml(String(c.title || "(제목 없음)"));
    var memo = c.memo ? '<p class="art-desc w2-idea-memo">' + escHtml(String(c.memo)) + '</p>' : "";
    var detail = c.statusDetail ? '<p class="w2-idea-next">' + escHtml(String(c.statusDetail)) + '</p>' : "";
    var src = c.source ? '<span class="w2-idea-src">출처 · ' + escHtml(String(c.source)) + '</span>' : "";
    var created = c.createdAt ? '<span class="w2-idea-src">등록 ' + escHtml(fmtDate(c.createdAt)) + '</span>' : "";
    return '<article class="art-card stage-idea w2-idea-card' + (del ? " is-deleted" : "") + '" data-art-id="' + escAttr(c.id) + '" data-w2-stage="idea">' +
      '<div class="art-card-top">' +
        '<span class="art-icon" aria-hidden="true">' + icon + '</span>' +
        '<div class="art-title-wrap">' +
          '<h3 class="art-title">' + title + '</h3>' +
          '<div class="art-badges">' +
            '<span class="art-stage stage-' + (del ? "trash" : "idea") + '">' + escHtml(del ? "🗑 휴지통" : STAGE_ICON_DOT.idea + " 아이디어") + '</span>' +
            v2BadgesHtml(c, "idea") +
          '</div>' +
        '</div>' +
      '</div>' +
      memo + detail +
      '<div class="w2-idea-meta">' + created + src + '</div>' +
      '<button type="button" class="w2-card-open-btn" data-w2-open="' + escAttr(c.id) + '">상세 · 상태 이동 ›</button>' +
    '</article>';
  }

  function cardHtml(c) {
    var st = stageOf(c);
    var versions = versionListOf(c);
    if (st === "idea" && !versions.length) return ideaCardHtml(c);
    var del = isDeleted(c);
    var icon = c.icon ? escHtml(String(c.icon)) : "📦";
    var title = escHtml(String(c.title || "(제목 없음)"));
    var detail = c.statusDetail ? '<span class="art-status-detail">' + escHtml(String(c.statusDetail)) + '</span>' : "";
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
          editor = '<div class="art-actions art-card-actions">' +
            '<button type="button" class="card-action-btn act-delete" data-art-action="delete" data-art-id="' + escAttr(c.id) + '">프로젝트 삭제</button>' +
          '</div>';
        } else {
          // 비-confirm 프로젝트 카드: 상태 이동 버튼만 (+ 휴지통)
          editor = '<div class="art-actions art-move-row">' + moveButtonsHtml(c, st) + '</div>' +
            '<div class="art-actions art-card-actions">' +
              '<button type="button" class="card-action-btn act-delete" data-art-action="delete" data-art-id="' + escAttr(c.id) + '">프로젝트 삭제</button>' +
            '</div>';
        }
      }
    } else {
      reviewBlock = reviewHtml(review);
      editor = editorHtml(c, review);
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
      checkPoint +
      desc +
      linksHtml +
      versionsHtml +
      reviewBlock +
      editor +
      '<button type="button" class="w2-card-open-btn" data-w2-open="' + escAttr(c.id) + '">상세 · 상태 이동 ›</button>' +
    '</article>';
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
    var counts = hasData ? workCounts() : { progress: 0, done: 0, idea: 0, hold: 0, confirm: 0, trash: 0 };

    var confirmCount = $("confirmCount");
    var trashCount = $("trashCount");
    if (confirmCount) confirmCount.textContent = String(counts.confirm);
    if (trashCount) trashCount.textContent = String(counts.trash);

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
        trash: '휴지통 <span class="w2-sub">복구 가능</span>'
      };
      vl.innerHTML = labelMap[workFilter] || "";
    }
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
    var list = filterWorkList(itemsList(), workFilter);
    if (list.length) {
      grid.innerHTML = list.map(cardHtml).join("");
    } else {
      var emptyMap = {
        progress: ['진행중 항목이 없어요', '아이디어를 진행중으로 옮겨 보세요.'],
        done: ['산출물이 없어요', '확정된 산출물이 여기에 모여요.'],
        idea: ['아이디어가 없어요', '채팅에서 “아이디어로 보내기” 또는 “+ 아이디어”로 추가해 보세요.'],
        hold: ['보류 항목이 없어요', '보류 카드는 이유와 재개 조건을 표시해요.'],
        confirm: ['컨펌 대기 항목이 없어요', '대표님 결정을 기다리는 항목만 여기에 표시돼요.'],
        trash: ['휴지통이 비어 있어요', '삭제한 항목은 여기서 복구할 수 있어요.']
      };
      var em = emptyMap[workFilter] || ['항목이 없어요', ''];
      grid.innerHTML = '<div id="workEmpty" class="w2-empty"><b>' + escHtml(em[0]) + '</b>' + escHtml(em[1]) + '</div>';
    }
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
        ? "컨펌 카드의 ‘승인’·‘수정 요청’은 진행중으로 옮겨요 · ‘보류’·‘산출물’ 버튼으로 직접 옮길 수도 있어요"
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
    if (!isEditor() || !db || !id) return;
    if (STAGE_KEYS.indexOf(to) === -1) return;
    var it = findItem(id);
    if (!it || isDeleted(it) || stageOf(it) === to) return;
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
    if (!isEditor() || !db || !id) return;
    var it = findItem(id);
    if (!it) return;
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
      var nextStage = (STAGE_KEYS.indexOf(snap.stage) !== -1) ? snap.stage : curStage;
      var nextLabel = nextDel ? "휴지통" : stageLabel(nextStage);
      var hist = historyOf(it);
      hist.push({ at: now, actor: actorLabel(), from: curDel ? "trash" : curStage, to: nextDel ? "trash" : nextStage, note: "되돌리기(Undo)" });
      var up = { stage: nextStage, locked: !!snap.locked, deleted: nextDel, updatedAt: now, history: hist, undo: undo };
      if (nextDel) { up.deletedAt = snap.deletedAt || now; } else { up.deletedAt = null; }
      if (Object.prototype.hasOwnProperty.call(snap, "review")) up.review = snap.review || null;
      var vs = versionListOf(it);
      if (vs.length && snap.v0) {
        up["versions/0/stage"] = snap.v0.stage;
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
    if (!isEditor() || !db || !id) return false;
    var it = findItem(id);
    if (!it || isDeleted(it)) return false;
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
    if (!isEditor() || !db || !id) return;
    var it = findItem(id);
    if (!it || !isDeleted(it)) return;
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
    if (!isEditor() || !db || !id) return;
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
    if (!isEditor() || !db || !id) return;
    var it = findItem(id);
    if (!it) return;
    var vk = verKey ? String(verKey) : "";
    var vIdx = vk ? versionIndexFor(it, vk) : -1;
    if (vk && vIdx < 0) return;
    var isLatestVer = vIdx === 0;
    var key = vk ? (id + "::" + vk) : id;
    var name = it.title ? "‘" + it.title + "’ " : "";
    var ref = db.ref(DATA_PATH + "/items/" + id);

    if (action === "delete") {
      if (vk) return; // 이전 버전은 읽기 전용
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
    var vs = versionListOf(r);
    var latestLabel = vs.length ? String(vs[0].label || vs[0].title || "버전 1") : String(r.version || "—");
    var badges = [];
    badges.push('<span class="art-stage stage-' + escAttr(isDel ? "trash" : st) + '">' + escHtml(isDel ? "🗑 휴지통" : STAGE_ICON_DOT[st] + " " + stageLabel(st)) + '</span>');
    if (isLocked(r)) badges.push('<span class="w2-mini-badge lock" data-testid="lock-badge">🔒 직원 자동 업데이트 잠금</span>');
    var cat = categoryOf(r);
    if (cat) badges.push('<span class="w2-mini-badge cat">' + escHtml(cat) + '</span>');
    if (isDel) badges.push('<span class="w2-mini-badge trash">🗑 휴지통 · 복구 가능</span>');
    var badgeBox = $("w2ModalBadges");
    if (badgeBox) badgeBox.innerHTML = badges.join("");
    var titleEl = $("w2ModalTitle");
    if (titleEl) titleEl.textContent = String(r.title || "(제목 없음)");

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

    if (!isDel) {
      html += '<div class="w2-modal-sec">' +
        '<div class="w2-sec-title">상태 이동 <span class="w2-sec-hint">대표님이 직접 바꾸면 직원 자동 업데이트가 잠겨요</span></div>' +
        '<div class="w2-state-grid">' +
          STAGE_KEYS.map(function (s) {
            return '<button type="button" class="w2-state-btn' + (st === s ? " current" : "") + '" data-w2-status="' + s + '"' + (st === s ? " disabled aria-disabled=\"true\"" : "") + '>' + escHtml(STAGE_LABEL[s]) + '</button>';
          }).join("") +
        '</div>' +
        '<div class="w2-lock-note">' + (isLocked(r)
          ? '🔒 직원 자동 업데이트 잠금 상태예요 (대표님 수동 변경). <button type="button" id="w2UnlockBtn" class="w2-link-btn" data-testid="unlock-btn">잠금 해제</button>'
          : '직원 자동 업데이트 허용 중 — 대표님이 상태를 바꾸면 잠금이 켜져요.') + '</div>' +
      '</div>';
    } else {
      html += '<div class="w2-modal-sec"><div class="w2-sec-title">휴지통</div>' +
        '<div class="w2-lock-note">🗑 휴지통에 있어요 — 복구하면 이전 상태(' + escHtml(stageLabel(st)) + ')로 돌아가요. 데이터는 지워지지 않았어요.</div></div>';
    }

    var undoLen = undoOf(r).length;
    html += '<div class="w2-modal-actions">' +
      '<button type="button" id="w2UndoBtn" class="w2-btn-outline" data-testid="undo-btn"' + (undoLen ? "" : " disabled") + '>↶ 되돌리기 (Undo)</button>' +
      (isDel
        ? '<button type="button" id="w2RestoreBtn" class="w2-btn-primary" data-testid="restore-btn">♻ 휴지통에서 복구</button>'
        : '<button type="button" id="w2TrashBtn" class="w2-btn-danger" data-testid="trash-btn">🗑 휴지통으로</button>') +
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
    if ($("addIdeaBtn")) $("addIdeaBtn").addEventListener("click", openIdeaModal);

    // ---- 작업 카드 클릭: 상세/상태 이동 모달 · 기존 카드 액션 버튼 ----
    var grid = $("artifactsGrid");
    if (grid) {
      grid.addEventListener("click", function (e) {
        var pv = e.target.closest ? e.target.closest("[data-art-preview-key]") : null;
        if (pv) {
          e.preventDefault();
          openPreviewFromButton(pv);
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

    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      var mbd = $("w2ModalBackdrop");
      if (mbd && !mbd.hidden) { closeModal(); return; }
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
    getWorkFilter: function () { return workFilter; }
  };
})();
