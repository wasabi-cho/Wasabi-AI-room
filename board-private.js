/* ===== Wasabi AI Room 비공개 보드 (wasabi-ai-room-test) 공용 스크립트 ===== */
(function () {
  "use strict";

  var CEO_EMAIL = "chows74@gmail.com";
  var TIFA_EMAIL = "tifa@wasabi-room.local";
  var VIEWER_EMAILS = ["bbosongi@wasabi-room.local", "dot@wasabi-room.local"];

  var COLUMNS = [
    { key: "in_progress", label: "진행 중" },
    { key: "launched", label: "출시·운영" },
    { key: "planned", label: "계획 중" },
    { key: "hold", label: "보류" },
    { key: "done", label: "종료·미채택" }
  ];
  var OWNER_CLASS = { "티파": "owner-tifa", "뽀송이": "owner-bbosongi", "완두콩": "owner-dot", "미니": "owner-gemini", "쨈": "owner-jjam", "덱이": "owner-deki", "클로씨": "owner-claude" };
  var RESULT_LABEL = { completed: "완료", dropped: "미채택" };
  var ZERO_SUMMARY = { week: 0, month: 0, quarter: 0, year: 0, net_total: 0 };
  var STATUS_KEYS = ["planned", "in_progress", "launched", "hold", "done"];
  var OWNERS = ["티파", "뽀송이", "완두콩", "미니", "쨈", "덱이", "클로씨"];
  var DURATIONS = ["단기 (1~3일)", "중기 (4~14일)", "장기 (15일+)"];
  var DIFFICULTIES = ["상", "중", "하"];

  // 편집 권한: 대표님(Google 로그인) + 티파(관리자)만. 뽀송이·완두콩 뷰어는 읽기 전용.
  function isEditor() { return role === "ceo" || role === "tifa"; }

  var auth = null, db = null, opts = {};
  var user = null, role = "none";
  var cards = null;                 // null = 아직 불러오지 않음
  var revSummary = null, revEntries = null;
  var listeners = [];
  var openCardIds = new Set();
  var revenueFilter = false;
  var bound = false;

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

  function roleForEmail(email) {
    var em = String(email || "").toLowerCase();
    if (em === CEO_EMAIL) return "ceo";
    if (em === TIFA_EMAIL) return "tifa";
    if (VIEWER_EMAILS.indexOf(em) !== -1) return "viewer";
    return "none";
  }

  function fmtWon(n) {
    var v = Math.round(Number(n) || 0);
    return (v < 0 ? "-" : "") + Math.abs(v).toLocaleString("ko-KR") + "원";
  }

  function todayKst() {
    var k = new Date(Date.now() + 9 * 3600 * 1000);
    return k.getUTCFullYear() + "-" + String(k.getUTCMonth() + 1).padStart(2, "0") + "-" + String(k.getUTCDate()).padStart(2, "0");
  }

  function showLoginNotice(text) {
    var el = $("boardLoginNotice");
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ""; return; }
    el.textContent = text;
    el.hidden = false;
  }

  // ===================== 수익 집계 =====================
  function computeSummary(entries) {
    var now = Date.now();
    var KST = 9 * 3600 * 1000;
    var k = new Date(now + KST);
    var y = k.getUTCFullYear(), m = k.getUTCMonth(), d = k.getUTCDate();
    var startOfDay = Date.UTC(y, m, d) - KST;
    var dow = k.getUTCDay(); // 0=일
    var daysFromMon = (dow + 6) % 7;
    var weekStart = startOfDay - daysFromMon * 86400000;
    var monthStart = Date.UTC(y, m, 1) - KST;
    var quarterStart = Date.UTC(y, Math.floor(m / 3) * 3, 1) - KST;
    var yearStart = Date.UTC(y, 0, 1) - KST;
    var w = 0, mo = 0, q = 0, yy = 0, total = 0;
    var vals = entries && typeof entries === "object" ? Object.keys(entries) : [];
    for (var i = 0; i < vals.length; i++) {
      var e = entries[vals[i]];
      if (!e || e.type !== "net") continue;
      var amt = Number(e.amount) || 0;
      var t = typeof e.ts === "number" ? e.ts
        : (e.date ? new Date(e.date + "T00:00:00+09:00").getTime() : (e.createdAt || 0));
      if (t >= weekStart) w += amt;
      if (t >= monthStart) mo += amt;
      if (t >= quarterStart) q += amt;
      if (t >= yearStart) yy += amt;
      total += amt;
    }
    return { week: w, month: mo, quarter: q, year: yy, net_total: total };
  }

  async function recalcRevenueSummary() {
    var snap = await db.ref("revenue/entries").once("value");
    var summary = computeSummary(snap.val() || {});
    await db.ref("revenue/summary").set(summary);
    return summary;
  }

  function renderRevenue() {
    var s = revSummary || ZERO_SUMMARY;
    if ($("revWeek")) $("revWeek").textContent = fmtWon(s.week);
    if ($("revMonth")) $("revMonth").textContent = fmtWon(s.month);
    if ($("revQuarter")) $("revQuarter").textContent = fmtWon(s.quarter);
    if ($("revYear")) $("revYear").textContent = fmtWon(s.year);
    if ($("revTotal")) $("revTotal").textContent = fmtWon(s.net_total);
    var fb = $("revFilterBtn");
    if (fb) {
      fb.classList.toggle("active", revenueFilter);
      fb.setAttribute("aria-pressed", revenueFilter ? "true" : "false");
    }
    renderRevenueRecent();
  }

  function renderRevenueRecent() {
    var box = $("revRecent");
    if (!box) return;
    var ids = revEntries ? Object.keys(revEntries) : [];
    if (!ids.length) {
      box.innerHTML = '<p class="rev-recent-title">최근 기록</p><p class="rev-help" style="margin:0;">아직 수익 기록이 없어요.</p>';
      return;
    }
    var list = ids.map(function (id) {
      return Object.assign({ id: id }, revEntries[id]);
    }).sort(function (a, b) {
      return (b.ts || b.createdAt || 0) - (a.ts || a.createdAt || 0);
    }).slice(0, 8);
    box.innerHTML = '<p class="rev-recent-title">최근 기록</p>' + list.map(function (e) {
      var d = e.date || (e.ts ? new Date(e.ts + 9 * 3600 * 1000).toISOString().slice(0, 10) : "");
      var typeLabel = e.type === "gross" ? "매출" : "실수령";
      return '<div class="rev-recent-row">' +
        '<span class="rr-date">' + escHtml(d) + '</span>' +
        '<span class="rr-type">' + typeLabel + '</span>' +
        '<span class="rr-note">' + escHtml(e.note || "") + '</span>' +
        '<span class="rr-amount">' + fmtWon(e.amount) + '</span>' +
        '<button type="button" class="rr-del" data-rev-del="' + escAttr(e.id) + '">삭제</button>' +
        '</div>';
    }).join("");
  }

  function toggleRevenueFilter() {
    revenueFilter = !revenueFilter;
    renderRevenue();
    renderBoard();
  }

  // ===================== 보드 렌더 =====================
  function isEarningCard(c) { return c && (c.status === "launched" || c.earning === true); }

  function cardsInColumn(status) {
    var map = cards || {};
    return Object.keys(map).map(function (id) {
      return Object.assign({ id: id }, map[id]);
    }).filter(function (c) { return c.status === status; })
      .sort(function (a, b) {
        return (a.order || 0) - (b.order || 0) || (a.createdAt || 0) - (b.createdAt || 0);
      });
  }

  function toggleCardOpen(cardId) {
    if (!cardId) return;
    if (openCardIds.has(cardId)) openCardIds.delete(cardId);
    else openCardIds.add(cardId);
    var isOpen = openCardIds.has(cardId);
    document.querySelectorAll("#boardGrid .board-card").forEach(function (el) {
      if (el.getAttribute("data-card-id") !== cardId) return;
      el.classList.toggle("open", isOpen);
      el.setAttribute("aria-expanded", isOpen ? "true" : "false");
    });
  }

  function ceoActionsHtml(c) {
    var id = escAttr(c.id);
    function b(action, label, cls) {
      return '<button type="button" class="card-action-btn ' + (cls || "") + '" data-card-action="' + action + '" data-card-id="' + id + '">' + label + '</button>';
    }
    var btns = [];
    if (c.status !== "planned" && c.status !== "done") btns.push(b("planned", "계획 중", "act-done"));
    if (c.status !== "in_progress") btns.push(b("in_progress", "승인→진행", "act-approve"));
    if (c.status !== "launched") btns.push(b("launched", "출시·운영", "act-launched"));
    if (c.status !== "hold") btns.push(b("hold", "보류", "act-hold"));
    if (c.status !== "done") btns.push(b("done", "미채택(종료)", "act-done"));
    if (c.status === "done") btns.push(b("planned", "계획 중으로 되돌리기", "act-approve"));
    btns.push(b("delete", "삭제", "act-delete"));
    return '<div class="card-actions">' + btns.join("") + '</div>';
  }

  function safeHttpUrl(u) {
    var s = String(u || "").trim();
    return /^https?:\/\//i.test(s) ? s : "";
  }

  // 카드에 저장된 링크 목록([{label, url}] · 문자열 · {키: url} 모두 허용)을 클릭 가능한 링크로 렌더
  function cardLinksHtml(c) {
    var raw = c && c.links;
    var list = [];
    if (Array.isArray(raw)) list = raw;
    else if (typeof raw === "string") list = [raw];
    else if (raw && typeof raw === "object") {
      list = Object.keys(raw).map(function (k) {
        var v = raw[k];
        return (v && typeof v === "object") ? Object.assign({ label: k }, v) : { label: k, url: v };
      });
    }
    var items = [];
    list.forEach(function (l) {
      var url = safeHttpUrl(typeof l === "string" ? l : (l && l.url));
      if (!url) return;
      var label = (l && typeof l === "object" && l.label) ? String(l.label) : url;
      items.push('<a class="board-link" href="' + escAttr(url) + '" target="_blank" rel="noopener noreferrer">' + escHtml(label) + ' ↗</a>');
    });
    if (!items.length) return "";
    return '<div class="detail-row"><span class="detail-label">링크</span><span class="detail-text board-links">' + items.join("") + '</span></div>';
  }

  function cardHtml(c, colKey) {
    var id = c.id;
    var ownerCls = OWNER_CLASS[c.owner] || "";
    var title = escHtml(String(c.title || "(제목 없음)"));
    var owner = escHtml(String(c.owner || "미정"));
    var next = c.next ? escHtml(String(c.next)) : "미정";
    var duration = c.duration ? escHtml(String(c.duration)) : "미정";
    var price = c.price ? escHtml(String(c.price)) : "미정";
    var difficulty = c.difficulty ? escHtml(String(c.difficulty)) : "미정";
    var ceoTodo = c.ceo_todo ? escHtml(String(c.ceo_todo)) : "미정";
    var sum = (c.summary && typeof c.summary === "object") ? c.summary
      : (typeof c.summary === "string" ? { what: c.summary } : {});
    var what = escHtml(String(sum.what || "—"));
    var firstCheck = escHtml(String(sum.firstCheck || "—"));
    var linksHtml = cardLinksHtml(c);
    var isOpen = openCardIds.has(id);
    var resultHtml = colKey === "done"
      ? '<div class="card-result ' + (c.result === "dropped" ? "dropped" : "completed") + '">' +
        RESULT_LABEL[c.result === "dropped" ? "dropped" : "completed"] + '</div>'
      : "";
    var actionsHtml = isEditor() ? ceoActionsHtml(c) : "";
    return '<div class="board-card' + (isOpen ? " open" : "") + '" data-card-id="' + escAttr(id) + '" role="button" tabindex="0" aria-expanded="' + (isOpen ? "true" : "false") + '">' +
      '<div class="card-title-row">' +
        '<div class="card-title">' + title + '</div>' +
        '<span class="card-caret" aria-hidden="true">▾</span>' +
      '</div>' +
      '<div class="card-owner ' + ownerCls + '">담당 · ' + owner + '</div>' +
      '<div class="card-firstline">' + duration + ' · ' + price + ' · 난이도 ' + difficulty + '</div>' +
      resultHtml +
      '<div class="card-next"><span class="next-label">다음 할 일</span>' + next + '</div>' +
      '<div class="card-detail">' +
        '<div class="card-detail-inner">' +
          '<div class="card-detail-body">' +
            '<div class="detail-row"><span class="detail-label">무엇을 만드는지</span><span class="detail-text">' + what + '</span></div>' +
            linksHtml +
            '<div class="detail-row"><span class="detail-label">첫 검증</span><span class="detail-text">' + firstCheck + '</span></div>' +
            '<div class="detail-row"><span class="detail-label">다음 할 일</span><span class="detail-text">' + next + '</span></div>' +
            '<div class="detail-row"><span class="detail-label">예상 기간</span><span class="detail-text">' + duration + '</span></div>' +
            '<div class="detail-row"><span class="detail-label">예상 판매가</span><span class="detail-text">' + price + '</span></div>' +
            '<div class="detail-row"><span class="detail-label">난이도</span><span class="detail-text">' + difficulty + '</span></div>' +
            '<div class="detail-row"><span class="detail-label">대표님이 직접 할 일</span><span class="detail-text">' + ceoTodo + '</span></div>' +
            actionsHtml +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function renderBoard() {
    var grid = $("boardGrid");
    if (!grid) return;
    if (!user || role === "none") { grid.innerHTML = ""; return; }
    if (cards === null) {
      grid.innerHTML = '<div class="board-empty">보드를 불러오는 중…</div>';
      return;
    }
    var cols = revenueFilter ? [{ key: "launched", label: "수익 중" }] : COLUMNS;
    grid.innerHTML = cols.map(function (col) {
      var list = cardsInColumn(col.key);
      if (revenueFilter) list = list.filter(isEarningCard);
      var cardsHtml = list.length
        ? list.map(function (c) { return cardHtml(c, col.key); }).join("")
        : '<div class="board-empty">' +
          (revenueFilter ? "수익 중인 카드가 없어요"
            : (col.key === "done" ? "아직 종료된 카드가 없어요" : "카드 없음")) + '</div>';
      return '<section class="board-col col-' + col.key + '" data-status="' + col.key + '" data-label="' + escAttr(col.label) + '">' +
        '<div class="board-col-head">' +
          '<span class="board-col-title"><span class="col-dot"></span>' + escHtml(col.label) + '</span>' +
          '<span class="board-count">' + list.length + '</span>' +
        '</div>' +
        cardsHtml +
      '</section>';
    }).join("");
  }

  // ===================== 인증 상태 & 데이터 리스너 =====================
  function detachListeners() {
    listeners.forEach(function (off) {
      try { off(); } catch (e) {}
    });
    listeners = [];
  }

  function attachListeners() {
    var cardsRef = db.ref("board/cards");
    var cardsCb = cardsRef.on("value", function (snap) {
      cards = snap.val() || {};
      renderBoard();
    }, function (err) {
      console.error("board read error:", err);
      var grid = $("boardGrid");
      if (grid) grid.innerHTML = '<div class="board-empty">보드를 불러오지 못했어요. 권한을 확인해 주세요.</div>';
    });
    listeners.push(function () { cardsRef.off("value", cardsCb); });

    if (role === "ceo" || role === "tifa") {
      // /revenue 전체(산출물·게임 원본 등)를 내려받지 않고 수익 요약·기록만 구독한다.
      var revSumRef = db.ref("revenue/summary");
      var revSumCb = revSumRef.on("value", function (snap) {
        revSummary = snap.val() || Object.assign({}, ZERO_SUMMARY);
        renderRevenue();
        // 공방 리뉴얼 '대표님이 볼 것' 확정 수익과 같은 실제 상태를 공유한다.
        if (window.WasabiRoomRenewal && typeof window.WasabiRoomRenewal.setRevenueSummary === "function") {
          window.WasabiRoomRenewal.setRevenueSummary(revSummary);
        }
      }, function (err) {
        console.error("revenue summary read error:", err);
      });
      listeners.push(function () { revSumRef.off("value", revSumCb); });
      var revEntRef = db.ref("revenue/entries");
      var revEntCb = revEntRef.on("value", function (snap) {
        revEntries = snap.val() || {};
        renderRevenue();
      }, function (err) {
        console.error("revenue entries read error:", err);
      });
      listeners.push(function () { revEntRef.off("value", revEntCb); });
    }
  }

  function refreshUi() {
    var gate = $("boardGate");
    var content = $("boardContent");
    var denied = $("boardDenied");
    var hasGate = !!(gate && content);
    if (hasGate) {
      gate.hidden = !!user;
      content.hidden = !user || role === "none";
      if (denied) denied.hidden = !(user && role === "none");
    } else if (content) {
      content.hidden = !user || role === "none";
    }
    if (user) {
      if ($("boardUserEmail")) $("boardUserEmail").textContent = user.email || "";
      if ($("boardDeniedEmail")) $("boardDeniedEmail").textContent = user.email || "";
      if ($("boardEmailInput")) $("boardEmailInput").value = "";
      if ($("boardPasswordInput")) $("boardPasswordInput").value = "";
    }
    showLoginNotice("");
    if (!isEditor()) closeCardAddModal();
    if (!user) return;
    if (role === "none") return;

    var canSeeRevenue = (role === "ceo" || role === "tifa");
    if ($("revenueBar")) $("revenueBar").hidden = !canSeeRevenue;
    if ($("revAddBtn")) $("revAddBtn").hidden = role !== "ceo";
    if ($("cardAddBtn")) $("cardAddBtn").hidden = !isEditor();
    if ($("boardRoleTag")) {
      $("boardRoleTag").textContent = role === "ceo" ? "대표님" : (role === "tifa" ? "관리자 (티파)" : "뷰어 · 읽기 전용");
    }
    if ($("boardHint")) {
      $("boardHint").textContent = role === "ceo"
        ? "카드를 펼치면 상태 이동·삭제를 할 수 있고, ‘+ 새 카드 추가’로 새 안건을 등록해요"
        : (role === "tifa"
          ? "관리자 편집 모드 · ‘+ 새 카드 추가’와 상태 이동·삭제를 쓸 수 있어요"
          : "읽기 전용 보드예요");
    }
    renderRevenue();
    renderBoard();
  }

  function clearBoardDom() {
    var g = $("boardGrid");
    if (g) g.innerHTML = '<div class="board-empty">보드를 불러오는 중…</div>';
    revSummary = null; revEntries = null;
    renderRevenue();
    if (window.WasabiRoomRenewal && typeof window.WasabiRoomRenewal.setRevenueSummary === "function") {
      window.WasabiRoomRenewal.setRevenueSummary(null);
    }
  }

  function handleAuth(u) {
    detachListeners();
    user = u || null;
    if (!user) {
      role = "none";
      cards = null;
      clearBoardDom();
      refreshUi();
      return;
    }
    role = roleForEmail(user.email);
    cards = null;
    clearBoardDom();
    refreshUi();
    if (role === "none") return;
    attachListeners();
  }

  // ===================== 카드 액션 (편집 권한: 대표님·티파) =====================
  async function handleCardAction(id, action) {
    if (!isEditor() || !id || !db) return;
    if (action === "delete") {
      var c = (cards && cards[id]) || {};
      var name = c.title ? "'" + c.title + "' " : "";
      if (!window.confirm(name + "카드를 삭제할까요?\n삭제하면 되돌릴 수 없어요.")) return;
      try {
        await db.ref("board/cards/" + id).remove();
      } catch (err) {
        alert("삭제하지 못했어요: " + (err && err.message ? err.message : err));
      }
      return;
    }
    if (STATUS_KEYS.indexOf(action) === -1) return;
    var patch = { status: action, updatedAt: Date.now() };
    if (action === "done") patch.result = "dropped";
    else patch.result = null;
    try {
      await db.ref("board/cards/" + id).update(patch);
    } catch (err) {
      alert("상태를 바꾸지 못했어요: " + (err && err.message ? err.message : err));
    }
  }

  // ===================== 새 카드 추가 모달 (편집 권한: 대표님·티파) =====================
  function fillCardStatusOptions() {
    var sel = $("cardAddStatus");
    if (!sel || sel.options.length) return;
    sel.innerHTML = COLUMNS.map(function (col) {
      return '<option value="' + escAttr(col.key) + '">' + escHtml(col.label) + '</option>';
    }).join("");
  }

  function syncCardResultField() {
    var st = $("cardAddStatus");
    var f = $("cardAddResultField");
    if (st && f) f.hidden = st.value !== "done";
  }

  function showCardError(text) {
    var el = $("cardAddError");
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ""; return; }
    el.textContent = text;
    el.hidden = false;
  }

  function nextOrderInColumn(status) {
    var map = cards || {};
    var max = 0;
    Object.keys(map).forEach(function (id) {
      var c = map[id];
      if (c && c.status === status && typeof c.order === "number" && c.order > max) max = c.order;
    });
    return max + 1;
  }

  function openCardAddModal() {
    if (!isEditor()) return;
    var m = $("cardAddModal");
    if (!m) return;
    var form = $("cardAddForm");
    if (form) form.reset();
    showCardError("");
    fillCardStatusOptions();
    if ($("cardAddStatus")) $("cardAddStatus").value = "planned";
    if ($("cardAddOwner")) $("cardAddOwner").value = "티파";
    if ($("cardAddDifficulty")) $("cardAddDifficulty").value = "중";
    syncCardResultField();
    if (m.showModal) m.showModal(); else m.setAttribute("open", "");
    var titleEl = $("cardAddTitle");
    if (titleEl) setTimeout(function () { try { titleEl.focus(); } catch (e) {} }, 30);
  }

  function closeCardAddModal() {
    var m = $("cardAddModal");
    if (m && m.open && m.close) m.close();
  }

  function cardAddVal(id) {
    var el = $(id);
    return el ? String(el.value || "").trim() : "";
  }

  async function submitNewCard(e) {
    e.preventDefault();
    if (!isEditor() || !db) return;
    var title = cardAddVal("cardAddTitle");
    if (!title) {
      showCardError("카드 제목을 입력해 주세요.");
      if ($("cardAddTitle")) $("cardAddTitle").focus();
      return;
    }
    if (title.length > 80) {
      showCardError("카드 제목은 80자 이내로 입력해 주세요.");
      return;
    }
    var status = cardAddVal("cardAddStatus") || "planned";
    if (STATUS_KEYS.indexOf(status) === -1) {
      showCardError("컬럼/상태를 선택해 주세요.");
      return;
    }
    var owner = cardAddVal("cardAddOwner");
    if (OWNERS.indexOf(owner) === -1) owner = "티파";
    var difficulty = cardAddVal("cardAddDifficulty");
    if (DIFFICULTIES.indexOf(difficulty) === -1) difficulty = "중";
    var duration = cardAddVal("cardAddDuration");
    if (DURATIONS.indexOf(duration) === -1) duration = DURATIONS[0];
    var now = Date.now();
    var card = {
      title: title,
      owner: owner,
      status: status,
      order: nextOrderInColumn(status),
      next: cardAddVal("cardAddNext"),
      duration: duration,
      price: cardAddVal("cardAddPrice"),
      difficulty: difficulty,
      ceo_todo: cardAddVal("cardAddCeoTodo"),
      summary: { what: cardAddVal("cardAddWhat"), firstCheck: cardAddVal("cardAddFirstCheck") },
      createdAt: now,
      updatedAt: now
    };
    if (status === "done") {
      card.result = cardAddVal("cardAddResult") === "dropped" ? "dropped" : "completed";
    }
    var saveBtn = $("cardAddSaveBtn");
    if (saveBtn) saveBtn.disabled = true;
    showCardError("");
    try {
      await db.ref("board/cards").push(card);
      var form = $("cardAddForm");
      if (form) form.reset();
      closeCardAddModal();
    } catch (err) {
      showCardError("카드를 저장하지 못했어요: " + (err && err.message ? err.message : err));
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  // ===================== 수익 기록 모달 =====================
  function openRevenueModal() {
    if (role !== "ceo") return;
    var m = $("revenueModal");
    if (!m) return;
    if ($("revDate") && !$("revDate").value) $("revDate").value = todayKst();
    renderRevenueRecent();
    if (m.showModal) m.showModal(); else m.setAttribute("open", "");
  }

  async function submitRevenue(e) {
    e.preventDefault();
    if (role !== "ceo" || !db) return;
    var type = $("revType") && $("revType").value === "gross" ? "gross" : "net";
    var amountRaw = String($("revAmount").value || "").trim().replace(/,/g, "");
    var amount = Number(amountRaw);
    if (!amountRaw || !isFinite(amount) || amount === 0 || Math.floor(amount) !== amount) {
      alert("금액을 0이 아닌 정수(원)로 입력해 주세요. 환불은 마이너스(-)로 입력해요.");
      return;
    }
    var dateStr = $("revDate").value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) { alert("날짜를 입력해 주세요."); return; }
    var note = String($("revNote").value || "").trim();
    var ts = new Date(dateStr + "T00:00:00+09:00").getTime();
    if (!isFinite(ts)) { alert("날짜 형식이 올바르지 않아요."); return; }
    var saveBtn = $("revSaveBtn");
    if (saveBtn) saveBtn.disabled = true;
    try {
      await db.ref("revenue/entries").push({
        type: type, amount: amount, note: note, date: dateStr, ts: ts, createdAt: Date.now()
      });
      await recalcRevenueSummary();
      var form = $("revenueForm");
      if (form) form.reset();
      if ($("revType")) $("revType").value = "net";
      if ($("revDate")) $("revDate").value = todayKst();
      var m = $("revenueModal");
      if (m && m.close) m.close();
    } catch (err) {
      alert("수익 기록을 저장하지 못했어요: " + (err && err.message ? err.message : err));
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  async function deleteRevenueEntry(entryId) {
    if (role !== "ceo" || !entryId || !db) return;
    if (!window.confirm("이 수익 기록을 삭제할까요?")) return;
    try {
      await db.ref("revenue/entries/" + entryId).remove();
      await recalcRevenueSummary();
    } catch (err) {
      alert("삭제하지 못했어요: " + (err && err.message ? err.message : err));
    }
  }

  // ===================== UI 바인딩 =====================
  function bindUi() {
    if (bound) return;
    bound = true;

    fillCardStatusOptions();
    if ($("cardAddBtn")) $("cardAddBtn").addEventListener("click", openCardAddModal);
    if ($("cardAddForm")) $("cardAddForm").addEventListener("submit", submitNewCard);
    if ($("cardAddCancelBtn")) $("cardAddCancelBtn").addEventListener("click", closeCardAddModal);
    if ($("cardAddStatus")) $("cardAddStatus").addEventListener("change", syncCardResultField);
    if ($("cardAddTitle")) $("cardAddTitle").addEventListener("input", function () { showCardError(""); });

    var grid = $("boardGrid");
    if (grid) {
      grid.addEventListener("click", function (e) {
        var actionBtn = e.target.closest("[data-card-action]");
        if (actionBtn) {
          e.preventDefault();
          e.stopPropagation();
          handleCardAction(actionBtn.getAttribute("data-card-id"), actionBtn.getAttribute("data-card-action"));
          return;
        }
        if (e.target.closest("a.board-link")) return; // 링크는 카드 접힘 없이 바로 열기
        var cardEl = e.target.closest(".board-card");
        if (!cardEl) return;
        toggleCardOpen(cardEl.getAttribute("data-card-id"));
      });
      grid.addEventListener("keydown", function (e) {
        if (e.key !== "Enter" && e.key !== " ") return;
        if (e.target.closest("[data-card-action]")) return;
        if (e.target.closest("a.board-link")) return;
        var cardEl = e.target.closest(".board-card");
        if (!cardEl) return;
        e.preventDefault();
        toggleCardOpen(cardEl.getAttribute("data-card-id"));
      });
    }

    var googleBtn = $("boardGoogleBtn");
    if (googleBtn) {
      googleBtn.addEventListener("click", async function () {
        showLoginNotice("");
        googleBtn.disabled = true;
        try {
          var provider = new firebase.auth.GoogleAuthProvider();
          await auth.signInWithPopup(provider);
        } catch (err) {
          var code = err && err.code;
          if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
            showLoginNotice("인앱 브라우저에서는 Google 로그인 팝업이 차단될 수 있어요. Safari로 열어 다시 시도해 주세요!");
          } else if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
            // 사용자가 로그인 창을 닫음
          } else {
            console.error("board google login error:", err);
            showLoginNotice("로그인에 실패했어요: " + (err && err.message ? err.message : err));
          }
        } finally {
          googleBtn.disabled = false;
        }
      });
    }

    var emailForm = $("boardEmailForm");
    if (emailForm) {
      emailForm.addEventListener("submit", async function (e) {
        e.preventDefault();
        showLoginNotice("");
        var em = $("boardEmailInput").value.trim();
        var pw = $("boardPasswordInput").value;
        var btn = $("boardEmailBtn");
        if (btn) btn.disabled = true;
        try {
          await auth.signInWithEmailAndPassword(em, pw);
          $("boardPasswordInput").value = "";
        } catch (err) {
          console.error("board email login error:", err);
          showLoginNotice("이메일 로그인에 실패했어요: " + (err && err.message ? err.message : err));
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    function doLogout() {
      if (typeof opts.onLogout === "function") opts.onLogout();
      else if (auth) auth.signOut();
    }
    if ($("boardLogoutBtn")) $("boardLogoutBtn").addEventListener("click", doLogout);
    if ($("boardDeniedLogoutBtn")) $("boardDeniedLogoutBtn").addEventListener("click", doLogout);

    if ($("revFilterBtn")) $("revFilterBtn").addEventListener("click", toggleRevenueFilter);
    if ($("revAddBtn")) $("revAddBtn").addEventListener("click", openRevenueModal);
    if ($("revenueForm")) $("revenueForm").addEventListener("submit", submitRevenue);
    if ($("revCancelBtn")) $("revCancelBtn").addEventListener("click", function () {
      var m = $("revenueModal");
      if (m && m.close) m.close();
    });
    if ($("revRecent")) $("revRecent").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-rev-del]");
      if (!btn) return;
      deleteRevenueEntry(btn.getAttribute("data-rev-del"));
    });
  }

  function init(options) {
    opts = options || {};
    auth = opts.auth || null;
    db = opts.db || null;
    bindUi();
    if (!auth || !db) {
      console.error("WasabiBoard.init: auth/db missing");
      return false;
    }
    auth.onAuthStateChanged(handleAuth);
    return true;
  }

  window.WasabiBoard = {
    init: init,
    refresh: function () { refreshUi(); }
  };
})();
