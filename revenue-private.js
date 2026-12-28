/* ===== Wasabi AI Room 수익 탭 (대표님 전용 · 비공개) =====
   - 기존 비공개 보드·산출물과 같은 Firebase auth(wasabi-ai-room-test) 인증 상태를 공유한다.
   - 대표님 계정(chows74@gmail.com)으로 로그인했을 때만 금액 영역을 보여준다.
     비인증 · 뷰어 · 관리자(티파) 계정에는 수익 금액을 표시하지 않는다.
   - 플랫폼 정산이 연결되기 전 항목은 0원이 아니라 "미연결/미확인"으로 표시한다. */
(function () {
  "use strict";

  var CEO_EMAIL = "chows74@gmail.com";

  var auth = null, db = null, opts = {};
  var user = null, role = "none";
  var bound = false;

  function $(id) { return document.getElementById(id); }

  function roleForEmail(email) {
    var em = String(email || "").toLowerCase();
    if (em === CEO_EMAIL) return "ceo";
    return email ? "other" : "none";
  }

  function showNotice(text) {
    var el = $("revenueLoginNotice");
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ""; return; }
    el.textContent = text;
    el.hidden = false;
  }

  function refreshUi() {
    var gate = $("revenueGate");
    var content = $("revenueContent");
    var denied = $("revenueDenied");
    var isCeo = !!user && role === "ceo";
    if (gate) gate.hidden = !!user;
    if (content) content.hidden = !isCeo;
    if (denied) denied.hidden = !(user && !isCeo);
    if (user) {
      if ($("revenueUserEmail")) $("revenueUserEmail").textContent = user.email || "";
      if ($("revenueDeniedEmail")) $("revenueDeniedEmail").textContent = user.email || "";
      if ($("revenueRoleTag")) $("revenueRoleTag").textContent = isCeo ? "대표님" : "";
    }
    showNotice("");
  }

  function handleAuth(u) {
    user = u || null;
    role = user ? roleForEmail(user.email) : "none";
    refreshUi();
  }

  function bindUi() {
    if (bound) return;
    bound = true;

    var googleBtn = $("revenueGoogleBtn");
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
            console.error("revenue google login error:", err);
            showNotice("로그인에 실패했어요: " + (err && err.message ? err.message : err));
          }
        } finally {
          googleBtn.disabled = false;
        }
      });
    }

    function logout() { if (auth) auth.signOut(); }
    var rb = $("revenueLogoutBtn");
    if (rb) rb.addEventListener("click", logout);
    var db2 = $("revenueDeniedLogoutBtn");
    if (db2) db2.addEventListener("click", logout);
  }

  function init(options) {
    opts = options || {};
    auth = opts.auth || null;
    db = opts.db || null;
    bindUi();
    if (!auth) {
      console.error("WasabiRevenue.init: auth missing");
      return false;
    }
    auth.onAuthStateChanged(handleAuth);
    return true;
  }

  window.WasabiRevenue = {
    init: init,
    refresh: refreshUi,
    getRole: function () { return role; }
  };
})();
