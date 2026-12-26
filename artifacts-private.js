/* ===== Wasabi AI Room 공방 산출물 탭 (비공개 · 대표님/티파 전용) =====
   - 산출물 목록·링크는 공개 HTML/JS 에 하드코딩하지 않는다.
   - wasabi-ai-room-test 비공개 RTDB 의 기존 규칙에서 대표님(chows74@gmail.com)과
     티파(tifa@wasabi-room.local)만 읽기/쓰기가 허용된 /revenue 경로 아래
     (/revenue/artifacts)에 보관하고, 로그인 완료 후에만 불러온다.
   - 화면 구성·동작은 board-private.js 와 같은 패턴(같은 auth/db 인스턴스 공유). */
(function () {
  "use strict";

  var CEO_EMAIL = "chows74@gmail.com";
  var TIFA_EMAIL = "tifa@wasabi-room.local";
  var DATA_PATH = "revenue/artifacts";
  var PREVIEWS_PATH = DATA_PATH + "/previews";
  var FOLDER_URL = "https://github.com/wasabi-cho/last-parcel-work";
  var FOLDER_LABEL = "🐙 GitHub 작업 저장소 열기";
  var CHAT_DB_URL = "https://wasabi-ai-room-default-rtdb.firebaseio.com";

  var STAGES = [
    { key: "progress", label: "진행중" },
    { key: "confirm", label: "컨펌" },
    { key: "hold", label: "보류" },
    { key: "done", label: "완료" }
  ];
  var STAGE_LABEL = { progress: "진행중", confirm: "컨펌", done: "완료", hold: "보류" };
  var STAGE_ORDER = { progress: 0, confirm: 1, hold: 2, done: 3 };
  var STAGE_ICON_DOT = { progress: "🔵", confirm: "🟠", done: "🟢", hold: "⚪" };
  var MOVE_TOAST = {
    progress: "진행중으로 옮겼어요",
    confirm: "컨펌으로 옮겼어요",
    hold: "보류로 옮겼어요",
    done: "완료로 옮겼어요"
  };
  var REVISION_SAVED_TOAST = "수정 요청 저장 · 진행중으로 이동됨";
  var APPROVED_SAVED_TOAST = "✅ 승인 저장 · 진행중으로 이동됨";
  var NOTICE_FAIL_TOAST = "{action}은 저장됐지만 공방 알림은 못 올렸어요";

  var auth = null, db = null, opts = {};
  var user = null, role = "none";
  var items = null;      // null = 아직 불러오지 않음
  var meta = {};
  var stageFilter = "progress";
  var listeners = [];
  var bound = false;
  var previewCache = {};   // key -> { state: "loading"|"ok"|"error", dataUrl, caption, w, h }
  var lightboxEl = null;
  var toastEl = null;
  var toastTimer = null;
  var actionLocks = {};   // 승인·수정 요청 저장 중복 클릭 방지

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

  function fmtDate(ts) {
    var n = Number(ts) || 0;
    if (!n) return "";
    try {
      return new Date(n + 9 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, ".");
    } catch (e) { return ""; }
  }

  function stageOf(it) {
    var s = it && it.stage;
    return (s === "progress" || s === "done" || s === "hold" || s === "confirm") ? s : "confirm";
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
    toastTimer = setTimeout(function () { toastEl.classList.remove("show"); }, 1800);
  }
  function hideArtToast() {
    clearTimeout(toastTimer);
    if (toastEl) toastEl.classList.remove("show");
  }

  // ===================== 목록 =====================
  function itemsList() {
    var map = items || {};
    return Object.keys(map).map(function (id) {
      return Object.assign({ id: id }, map[id]);
    }).filter(function (it) { return it && typeof it === "object"; })
      .sort(function (a, b) {
        // 확인할 것(중간 컨펌)을 위로, 완료·보류는 아래로
        var sa = STAGE_ORDER[stageOf(a)], sb = STAGE_ORDER[stageOf(b)];
        if (sa !== sb) return sa - sb;
        return (a.order || 0) - (b.order || 0) || (a.createdAt || 0) - (b.createdAt || 0);
      });
  }

  function findItem(id) {
    var map = items || {};
    var it = map[id];
    return it && typeof it === "object" ? Object.assign({ id: id }, it) : null;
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
        escHtml(STAGE_ICON_DOT[k] + " " + STAGE_LABEL[k]) + '</button>';
    }).join("");
  }

  // 컨펌 승인·수정 요청은 컨펌받을 내용이 있는 confirm 카드(와 그 안의 confirm 최신 버전)에만 둔다.
  // confirm 이 아니면 승인/수정 요청 없이 상태 이동 버튼만 둔다.
  function editorHtml(c, review, verKey, verStage) {
    if (!isEditor()) return "";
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
          '<button type="button" class="card-action-btn act-delete" data-art-action="delete" data-art-id="' + id + '">삭제</button>' +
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

    // 단일 카드 중 비-confirm 카드: 상태 이동 버튼만 (+ 삭제)
    return '<div class="art-actions art-move-row">' + moveButtonsHtml(c, cardStage) + '</div>' +
      '<div class="art-actions art-card-actions">' +
        '<button type="button" class="card-action-btn act-delete" data-art-action="delete" data-art-id="' + id + '">삭제</button>' +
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

  function versionListOf(c) {
    return (c && Array.isArray(c.versions))
      ? c.versions.filter(function (v) { return v && typeof v === "object"; })
      : [];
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
          '<span class="art-stage stage-' + escAttr(vst) + '">' + escHtml(STAGE_ICON_DOT[vst] + " " + STAGE_LABEL[vst]) + '</span>' +
          dateHtml +
        '</span>' +
      '</summary>' +
      '<div class="art-ver-body">' + body + '</div>' +
    '</details>';
  }

  function cardHtml(c) {
    var st = stageOf(c);
    var icon = c.icon ? escHtml(String(c.icon)) : "📦";
    var title = escHtml(String(c.title || "(제목 없음)"));
    var detail = c.statusDetail ? '<span class="art-status-detail">' + escHtml(String(c.statusDetail)) + '</span>' : "";
    var versions = versionListOf(c);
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
      if (isEditor()) {
        if (st === "confirm" && stageOf(versions[0]) === "confirm") {
          // 컨펌 카드: 승인·수정 요청·보류·완료 버튼은 최신 버전 액션 영역 안에 있고, 카드 하단엔 삭제만
          editor = '<div class="art-actions art-card-actions">' +
            '<button type="button" class="card-action-btn act-delete" data-art-action="delete" data-art-id="' + escAttr(c.id) + '">프로젝트 삭제</button>' +
          '</div>';
        } else {
          // 비-confirm 프로젝트 카드: 상태 이동 버튼만 (+ 프로젝트 삭제)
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
    return '<article class="art-card stage-' + escAttr(st) + (versions.length ? " has-versions" : "") + '" data-art-id="' + escAttr(c.id) + '">' +
      '<div class="art-card-top">' +
        '<span class="art-icon" aria-hidden="true">' + icon + '</span>' +
        '<div class="art-title-wrap">' +
          '<h3 class="art-title">' + title + '</h3>' +
          '<div class="art-badges">' +
            '<span class="art-stage stage-' + escAttr(st) + '">' + escHtml(STAGE_ICON_DOT[st] + " " + STAGE_LABEL[st]) + '</span>' +
            detail +
          '</div>' +
        '</div>' +
      '</div>' +
      checkPoint +
      desc +
      linksHtml +
      versionsHtml +
      reviewBlock +
      editor +
    '</article>';
  }

  function renderFilter() {
    var box = $("artifactFilter");
    if (!box) return;
    var list = itemsList();
    var counts = { progress: 0, confirm: 0, hold: 0, done: 0 };
    list.forEach(function (it) { counts[stageOf(it)]++; });
    // 상단 필터는 진행중(기본) · 컨펌 · 보류 · 완료 4개 탭만 둔다 (전체 없음)
    box.innerHTML = STAGES.map(function (d) {
      var active = stageFilter === d.key;
      return '<button type="button" class="art-filter-btn' + (active ? " active" : "") + '" role="tab" aria-selected="' + (active ? "true" : "false") + '" data-stage-filter="' + escAttr(d.key) + '">' +
        escHtml(d.label) + ' <span class="art-filter-count">' + (counts[d.key] || 0) + '</span></button>';
    }).join("");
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

  function render() {
    var grid = $("artifactsGrid");
    var filterBox = $("artifactFilter");
    if (!grid) return;
    if (!user || role === "none") {
      grid.innerHTML = "";
      if (filterBox) filterBox.innerHTML = "";
      renderFolderBtn();
      return;
    }
    if (items === null) {
      grid.innerHTML = '<div class="board-empty">산출물을 불러오는 중…</div>';
      return;
    }
    renderFilter();
    renderFolderBtn();
    var all = itemsList();
    var list = all.filter(function (it) { return stageFilter === "all" || stageOf(it) === stageFilter; });
    if (list.length) {
      grid.innerHTML = list.map(cardHtml).join("");
    } else if (stageFilter === "progress" && all.length) {
      grid.innerHTML = '<div class="board-empty art-empty-progress">현재 작업 중인 항목이 없습니다.<br>컨펌 탭을 확인해 주세요.</div>';
    } else {
      grid.innerHTML = '<div class="board-empty">' + (all.length ? "이 상태의 산출물이 없어요" : "아직 등록된 산출물이 없어요") + '</div>';
    }
    hydratePreviews();
  }

  // ===================== 인증 상태 & 데이터 리스너 =====================
  function detachListeners() {
    listeners.forEach(function (off) { try { off(); } catch (e) {} });
    listeners = [];
  }

  function attachListeners() {
    // 이미지 미리보스(previews)는 목록 리스너에 딸려오지 않게 items·meta만 듣고, 미리보기는 지연 로드한다.
    var itemsRef = db.ref(DATA_PATH + "/items");
    var itemsCb = itemsRef.on("value", function (snap) {
      items = snap.val() || {};
      render();
    }, function (err) {
      console.error("artifacts read error:", err);
      var grid = $("artifactsGrid");
      if (grid) grid.innerHTML = '<div class="board-empty">산출물을 불러오지 못했어요. 권한을 확인해 주세요.</div>';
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
    if (grid) grid.innerHTML = '<div class="board-empty">산출물을 불러오는 중…</div>';
    var filterBox = $("artifactFilter");
    if (filterBox) filterBox.innerHTML = "";
    meta = {};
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
    if ($("artifactsRoleTag")) {
      $("artifactsRoleTag").hidden = !(user && role !== "none");
      $("artifactsRoleTag").textContent = role === "ceo" ? "대표님" : (role === "tifa" ? "관리자 (티파)" : "");
    }
    if ($("artifactsHint")) {
      $("artifactsHint").textContent = (user && isEditor())
        ? "컨펌 카드의 ‘승인’·‘수정 요청’은 진행중으로 옮겨요 · ‘보류’·‘완료’ 버튼으로 직접 옮길 수도 있어요"
        : "";
    }
    if (!isEditor()) closeAddModal();
    render();
  }

  function handleAuth(u) {
    detachListeners();
    user = u || null;
    if (!user) {
      role = "none";
      items = null;
      previewCache = {};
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

  // ===================== 카드 액션 (승인 · 수정 요청 · 삭제) =====================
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
        ? name + "프로젝트 카드를 삭제할까요?\n포함된 버전 " + vCount + "개가 모두 삭제되며 되돌릴 수 없어요."
        : name + "산출물을 삭제할까요?\n삭제하면 되돌릴 수 없어요.";
      if (!window.confirm(delMsg)) return;
      try { await ref.remove(); }
      catch (err) { alert("삭제하지 못했어요: " + (err && err.message ? err.message : err)); }
      return;
    }

    if (action === "move") {
      var next = String(nextStage || "");
      if (!STAGE_LABEL[next] || next === stageOf(it)) return;
      var nowM = Date.now();
      var upM = { stage: next, updatedAt: nowM };
      var mVersions = versionListOf(it);
      if (mVersions.length) upM["versions/0/stage"] = next;
      // 완료(승인) 카드를 수동으로 컨펌으로 되돌릴 때는 이전 승인 표시를 지워 다시 컨펌할 수 있게 한다
      if (next === "confirm") {
        if (it.review && typeof it.review === "object" && it.review.decision === "approved") upM.review = null;
        if (mVersions.length && mVersions[0].review && typeof mVersions[0].review === "object" && mVersions[0].review.decision === "approved") {
          upM["versions/0/review"] = null;
        }
      }
      try {
        await ref.update(upM);
        showArtToast(MOVE_TOAST[next] || (STAGE_LABEL[next] + "로 옮겼어요"));
      } catch (err) {
        alert("상태를 옮기지 못했어요: " + (err && err.message ? err.message : err));
      }
      return;
    }

    if (action === "approve") {
      if (actionLocks["approve:" + key]) return;
      actionLocks["approve:" + key] = true;
      try {
        var now = Date.now();
        var approved = { decision: "approved", comment: "", by: user.email || "", at: now };
        var upA = {};
        // 승인하면 카드를 컨펌 → 진행중으로 옮긴다 (완료는 ‘완료’ 버튼으로만)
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
        try {
          await ref.update(upA);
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
        try {
          await ref.update(upR);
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

  // ===================== 산출물 추가 모달 =====================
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
  function nextOrder() {
    var max = 0;
    itemsList().forEach(function (it) { if (typeof it.order === "number" && it.order > max) max = it.order; });
    return max + 1;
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
    if (!STAGE_LABEL[stage]) stage = "confirm";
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
      updatedAt: now
    };
    var saveBtn = $("artifactAddSaveBtn");
    if (saveBtn) saveBtn.disabled = true;
    showAddError("");
    try {
      await db.ref(DATA_PATH + "/items").push(item);
      var form = $("artifactAddForm");
      if (form) form.reset();
      closeAddModal();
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

    var filterBox = $("artifactFilter");
    if (filterBox) {
      filterBox.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-stage-filter]");
        if (!btn) return;
        stageFilter = btn.getAttribute("data-stage-filter") || "progress";
        render();
      });
    }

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
        if (!btn) return;
        e.preventDefault();
        handleAction(btn.getAttribute("data-art-id"), btn.getAttribute("data-art-action"), btn.getAttribute("data-art-ver") || "", btn.getAttribute("data-art-stage") || "");
      });
    }
  }

  function init(options) {
    opts = options || {};
    auth = opts.auth || null;
    db = opts.db || null;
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
    refresh: function () { refreshUi(); }
  };
})();
