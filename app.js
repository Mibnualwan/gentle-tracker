// Gentle Tracker — logika utama (Supabase Auth + Postgres), UI aplikasi mobile-first
(function () {
  "use strict";
  var cfg = window.TRACKER_CONFIG || {};
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };
  function jakartaNow() { return new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Jakarta" })); }
  function jakartaToday() {
    var parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
    var m = {};
    parts.forEach(function (p) { m[p.type] = p.value; });
    return m.year + "-" + m.month + "-" + m.day;
  }
  function daysLeft(dateStr) {
    if (!dateStr) return null;
    var a = new Date(jakartaToday() + "T00:00:00");
    var b = new Date(dateStr + "T00:00:00");
    return Math.round((b - a) / 86400000);
  }
  function relLabel(n) {
    if (n === null) return "";
    return n < 0 ? "lewat " + (-n) + " hari" : n === 0 ? "hari ini" : n + " hari lagi";
  }
  function fmtDate(dateStr) {
    if (!dateStr) return "-";
    try {
      return new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric" }).format(new Date(dateStr + "T00:00:00"));
    } catch (e) { return dateStr; }
  }

  var splashShownAt = Date.now();
  function hideSplash() {
    var s = $("splash");
    if (!s || s.classList.contains("done")) return;
    var wait = Math.max(0, 1000 - (Date.now() - splashShownAt));
    setTimeout(function () {
      s.classList.add("done");
      setTimeout(function () { if (s.parentNode) s.parentNode.removeChild(s); }, 550);
    }, wait);
  }

  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
    $("setup-screen").classList.remove("hidden");
    hideSplash();
    return;
  }
  var sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  var state = { user: null, projects: [], deadlines: [], claims: [], items: [], checks: {}, rejected: [], signup: false, view: "beranda", lastMain: "beranda", detailId: null, offline: false, antreanFilter: "semua", antreanQuery: "", garapanFilter: "" };

  // ---------- Pengelompokan tampilan (dari kolom category + handler yang sudah ada) ----------
  function isQueue(p) { return (p.category === "baru" || p.category === "antrean") && (p.handler === "user" || p.handler === "campuran"); }
  function isBaru(p) { return p.category === "baru"; }
  // Airdrop Baru: yang paling baru diupdate (hari/tanggal terbaru) selalu paling atas
  function byUpdated(a, b) {
    var ua = a.updated_at || a.created_at || "";
    var ub = b.updated_at || b.created_at || "";
    if (ua !== ub) return ua < ub ? 1 : -1;
    return (a.sort_order || 0) - (b.sort_order || 0);
  }
  function isGarapan(p) { return p.category === "aktif" || p.category === "lama" || p.category === "parkir" || p.category === "menunggu"; }
  // Antrean (permintaan user 27 Nov 2026): yang paling baru ditambahkan selalu paling atas
  function byNewest(a, b) {
    var ca = a.created_at || "";
    var cb = b.created_at || "";
    if (ca !== cb) return ca < cb ? 1 : -1;
    return (b.id || 0) - (a.id || 0);
  }
  function isSelesai(p) { return p.category === "selesai"; }
  function catLabel(c) { return { aktif: "Aktif", baru: "Baru/Antrean", antrean: "Antrean", parkir: "Parkir", selesai: "Selesai", lama: "Lama", menunggu: "Menunggu Hasil" }[c] || c; }
  function byDeadline(a, b) {
    var da = a.deadline_date ? daysLeft(a.deadline_date) : null;
    var db = b.deadline_date ? daysLeft(b.deadline_date) : null;
    if (da === null && db === null) return (a.sort_order || 0) - (b.sort_order || 0);
    if (da === null) return 1;
    if (db === null) return -1;
    return da - db;
  }
  // Prioritas antrean/garapan (permintaan user 23 Nov 2026): yang BELUM terlewat dulu
  // (deadline terdekat), tanpa deadline di tengah, yang sudah lewat tenggelam ke bawah.
  function byPriority(a, b) {
    var da = a.deadline_date ? daysLeft(a.deadline_date) : null;
    var db = b.deadline_date ? daysLeft(b.deadline_date) : null;
    var ga = da === null ? 1 : da < 0 ? 2 : 0;
    var gb = db === null ? 1 : db < 0 ? 2 : 0;
    if (ga !== gb) return ga - gb;
    if (ga === 0) return (da - db) || ((a.sort_order || 0) - (b.sort_order || 0));
    if (ga === 2) return (db - da) || ((a.sort_order || 0) - (b.sort_order || 0));
    return (a.sort_order || 0) - (b.sort_order || 0);
  }

  // ---------- AUTH ----------
  function showAuth() { $("auth-screen").classList.remove("hidden"); $("app-screen").classList.add("hidden"); hideSplash(); }
  function showApp() { $("auth-screen").classList.add("hidden"); $("app-screen").classList.remove("hidden"); hideSplash(); }
  $("auth-toggle").addEventListener("click", function (e) {
    e.preventDefault();
    state.signup = !state.signup;
    $("auth-submit").textContent = state.signup ? "Daftar" : "Masuk";
    $("auth-toggle").textContent = state.signup ? "Sudah punya akun? Masuk" : "Daftar dulu";
    $("auth-error").textContent = "";
  });
  $("auth-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var email = $("auth-email").value.trim(), pw = $("auth-password").value;
    $("auth-error").textContent = "";
    var p = state.signup
      ? sb.auth.signUp({ email: email, password: pw })
      : sb.auth.signInWithPassword({ email: email, password: pw });
    p.then(function (res) {
      if (res.error) { $("auth-error").textContent = res.error.message; return; }
      if (state.signup && !res.data.session) {
        $("auth-error").textContent = "Pendaftaran terkirim. Cek email untuk konfirmasi, lalu masuk.";
      }
    });
  });
  // ---------- DRAWER (menu hamburger) ----------
  function openDrawer() { $("drawer").classList.add("open"); $("drawer").setAttribute("aria-hidden", "false"); $("drawer-backdrop").classList.remove("hidden"); }
  function closeDrawer() { $("drawer").classList.remove("open"); $("drawer").setAttribute("aria-hidden", "true"); $("drawer-backdrop").classList.add("hidden"); }
  $("menu-btn").addEventListener("click", openDrawer);
  $("drawer-backdrop").addEventListener("click", closeDrawer);
  $("drawer-refresh").addEventListener("click", function () { closeDrawer(); loadAll(); });
  $("drawer-logout").addEventListener("click", function () { sb.auth.signOut(); });
  document.querySelectorAll("#drawer .drawer-item[data-goto]").forEach(function (b) { b.addEventListener("click", closeDrawer); });
  document.querySelectorAll("[data-back]").forEach(function (b) { b.addEventListener("click", function () { showView(state.lastMain); }); });

  sb.auth.onAuthStateChange(function (_evt, session) {
    state.user = session && session.user ? session.user : null;
    if (state.user) {
      $("user-email").textContent = state.user.email;
      $("drawer-email").textContent = state.user.email;
      $("profil-email").textContent = state.user.email;
      showApp(); loadAll();
    } else { showAuth(); }
  });

  // ---------- LOAD (+ cache lokal untuk offline) ----------
  var CACHE_KEY = "gentle-tracker-cache-v1";
  function saveCache() {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        projects: state.projects, deadlines: state.deadlines, claims: state.claims,
        items: state.items, checks: state.checks, rejected: state.rejected, at: Date.now()
      }));
    } catch (e) {}
  }
  function loadCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return false;
      var c = JSON.parse(raw);
      state.projects = c.projects || []; state.deadlines = c.deadlines || []; state.claims = c.claims || [];
      state.items = c.items || []; state.checks = c.checks || {}; state.rejected = c.rejected || [];
      return true;
    } catch (e) { return false; }
  }
  function loadAll() {
    var today = jakartaToday();
    try {
      $("today-label").textContent = new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date());
    } catch (e) { $("today-label").textContent = today + " (WIB)"; }
    Promise.all([
      sb.from("projects").select("*").eq("archived", false).order("sort_order").order("created_at"),
      sb.from("deadlines").select("*").order("date"),
      sb.from("claims").select("*").order("deadline_date", { nullsFirst: false }),
      sb.from("checklist_items").select("*").eq("active", true).order("sort_order"),
      sb.from("checklist_checks").select("*").eq("check_date", today),
      sb.from("rejected").select("*").order("name")
    ]).then(function (rs) {
      var names = ["projects", "deadlines", "claims", "items", "checks", "rejected"];
      for (var i = 0; i < rs.length; i++) {
        if (rs[i].error) {
          if (loadCache()) { state.offline = true; renderAll(); return; }
          alert("Gagal memuat " + names[i] + ": " + rs[i].error.message); return;
        }
      }
      state.projects = rs[0].data; state.deadlines = rs[1].data; state.claims = rs[2].data;
      state.items = rs[3].data; state.rejected = rs[5].data;
      state.checks = {};
      rs[4].data.forEach(function (c) { state.checks[c.item_id] = c.done; });
      state.offline = false;
      saveCache();
      renderAll();
    }).catch(function () {
      if (loadCache()) { state.offline = true; renderAll(); }
    });
  }

  // ---------- NAVIGASI ----------
  var ALL_VIEWS = ["beranda", "antrean", "berlangsung", "garapan", "selesai", "deadlines", "checklist", "claims", "rejected", "detail", "profil", "notifikasi", "kalender", "baru"];
  var MAIN_VIEWS = ["beranda", "antrean", "garapan", "selesai"];
  var scrollMem = {};
  var NAV_KEY = "gt-nav-v1";
  var bootNav = null;
  try { bootNav = JSON.parse(sessionStorage.getItem(NAV_KEY) || "null"); } catch (e) {}
  function saveNav() {
    try { sessionStorage.setItem(NAV_KEY, JSON.stringify({ view: state.lastMain, scroll: scrollMem })); } catch (e) {}
  }
  function showView(v) {
    if (state.view !== v) scrollMem[state.view] = window.scrollY || 0;
    state.view = v;
    if (MAIN_VIEWS.indexOf(v) >= 0) state.lastMain = v;
    ALL_VIEWS.forEach(function (x) { $("view-" + x).classList.toggle("hidden", x !== v); });
    // Tombol nav aktif mengikuti view utama terakhir (sub-view/detail tetap menyorot induknya)
    document.querySelectorAll("#main-tabs button").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-tab") === state.lastMain);
    });
    $("fab-add").style.display = (v === "detail") ? "none" : "";
    // Tiap sesi utama mengingat posisi gulirnya sendiri: kembali ke sesi tidak lagi
    // terpental ke atas, dan menekan sesi yang sama tidak mengalihkan ke sesi lain.
    window.scrollTo(0, MAIN_VIEWS.indexOf(v) >= 0 ? (scrollMem[v] || 0) : 0);
    saveNav();
  }
  var scrollTick = false;
  window.addEventListener("scroll", function () {
    if (scrollTick) return;
    scrollTick = true;
    requestAnimationFrame(function () {
      scrollMem[state.view] = window.scrollY || 0;
      saveNav();
      scrollTick = false;
    });
  }, { passive: true });
  document.querySelectorAll("#main-tabs button").forEach(function (btn) {
    btn.addEventListener("click", function () { showView(btn.getAttribute("data-tab")); });
  });
  document.addEventListener("click", function (e) {
    var g = e.target.closest("[data-goto]");
    if (g) { showView(g.getAttribute("data-goto")); }
  });
  $("detail-back").addEventListener("click", function () { showView(state.lastMain); });

  // ---------- RENDER ----------
  var bootDone = false;
  function renderAll() {
    var y = window.scrollY || 0;
    renderBeranda(); renderAntrean(); renderBerlangsung(); renderGarapan(); renderSelesai();
    renderDeadlines(); renderChecklist(); renderClaims(); renderRejected(); renderKalender(); renderBaru();
    if (state.view === "detail" && state.detailId) renderDetail(state.detailId);
    if (!bootDone) {
      bootDone = true;
      // Setelah refresh/reload: pulihkan sesi + posisi gulir terakhir, jangan mulai dari Beranda atas
      if (bootNav) {
        if (bootNav.scroll) { for (var k in bootNav.scroll) scrollMem[k] = bootNav.scroll[k]; }
        if (bootNav.view && MAIN_VIEWS.indexOf(bootNav.view) >= 0 && bootNav.view !== state.view) { showView(bootNav.view); return; }
        if (bootNav.scroll && bootNav.scroll[state.view]) { window.scrollTo(0, bootNav.scroll[state.view]); return; }
      }
    }
    // Render ulang (mis. tombol refresh) tidak lagi melempar tampilan ke atas
    if (y) requestAnimationFrame(function () { window.scrollTo(0, y); });
  }
  function emptyState(msg) {
    return '<div class="empty-state"><img src="assets/mascot.webp?v=5" alt=""><p>' + esc(msg) + "</p></div>";
  }
  function deadlineBadge(dateStr) {
    var n = daysLeft(dateStr);
    if (n === null) return "";
    var cls = n < 0 ? "urgent" : n <= 3 ? "urgent" : n <= 7 ? "soon" : "";
    return '<span class="badge ' + cls + '">' + esc(fmtDate(dateStr)) + " · " + esc(relLabel(n)) + "</span>";
  }
  // Catatan panjang dipecah jadi paragraf pendek supaya enak dibaca di halaman detail:
  // pecah pada penanda UPDATE/KOREKSI/dll, lalu per ±2 kalimat bila masih terlalu panjang.
  function noteHtml(text) {
    if (!text) return "";
    var t = esc(text).replace(/\s+(UPDATE|KOREKSI|PERHATIAN|CATATAN|HASIL|STATUS)\b[:\s]+/g, "\n$1 ");
    var parts = t.split(/\n+/).map(function (s) { return s.trim(); }).filter(function (s) { return s; });
    var out = [];
    parts.forEach(function (p) {
      if (p.length <= 240) { out.push(p); return; }
      var sents = p.match(/[^.!?]+(?:[.!?]+["']?\s*|$)/g) || [p];
      var buf = "";
      sents.forEach(function (s) {
        if (buf && (buf + s).length > 240) { out.push(buf.trim()); buf = ""; }
        buf += s;
      });
      if (buf.trim()) out.push(buf.trim());
    });
    return out.map(function (p) {
      var m = p.match(/^(UPDATE|KOREKSI|PERHATIAN|CATATAN|HASIL|STATUS)\b[:\s]*/);
      if (m) return "<p><b>" + m[1] + "</b> " + p.slice(m[0].length) + "</p>";
      return "<p>" + p + "</p>";
    }).join("");
  }
  // Pratinjau catatan di kartu: potong ±150 huruf lalu akhiri "...." — teks lengkapnya di detail
  function cardNote(note) {
    var t = String(note || "");
    t = t.replace(/^\s*ANTREAN (USER|THORFINN)\s*[\u2014\u2013-]\s*/i, "");
    t = t.replace(/^\s*sweep\s*#?\d+\s*[:\uFF1A]\s*/i, "");
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  function focusNote(note) {
    var t = cardNote(note).replace(/^SELESAI DIKERJAKAN USER[^:]*:\s*/i, "");
    return previewText(t.charAt(0).toUpperCase() + t.slice(1), 80);
  }
  function previewText(text, max) {
    var t = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
    if (t.length <= max) return t;
    var cut = t.slice(0, max);
    var sp = cut.lastIndexOf(" ");
    if (sp > max * 0.6) cut = cut.slice(0, sp);
    return cut + " ....";
  }
  // Saldo seperti "53.568 KYB" dipecah jadi angka besar + satuan (kartu Garapan gaya poster)
  function splitBalance(b) {
    var m = String(b == null ? "" : b).match(/^\s*([\d][\d.,]*)\s*(.*)$/);
    if (!m) return null;
    return { num: m[1], unit: m[2] || "" };
  }
  function projectCard(p, opts) {
    opts = opts || {};
    var balHtml = "";
    if (p.balance && opts.bigbal) {
      var sb2 = splitBalance(p.balance);
      if (sb2) balHtml = '<div class="balance-big-wrap"><div class="balance-big">' + esc(sb2.num) + "</div>" + (sb2.unit ? '<div class="balance-unit">' + esc(sb2.unit) + "</div>" : "") + "</div>";
    }
    var badges = '<span class="badge">' + esc(catLabel(p.category)) + '</span>' +
      '<span class="badge' + (p.handler === "user" ? " handler-user" : "") + '">' + esc(p.handler === "user" ? "giliranmu" : p.handler) + "</span>" +
      (p.deadline_date ? deadlineBadge(p.deadline_date) : "") +
      (opts.updated && p.updated_at ? '<span class="badge">Update ' + esc(fmtDate(String(p.updated_at).slice(0, 10))) + "</span>" : "") +
      (opts.added && p.created_at ? '<span class="badge">Masuk ' + esc(fmtDate(String(p.created_at).slice(0, 10))) + "</span>" : "");
    var noteHtml = (opts.note && p.note) ? '<p class="muted small note-preview">' + esc(previewText(cardNote(p.note), 150)) + "</p>" : "";
    var arrow = (opts.arrow && p.link) ? '<button type="button" class="pcard-arrow" data-link="' + esc(p.link) + '" aria-label="Buka link resmi">&#8599;</button>' : "";
    var linkBtn = (opts.link && p.link) ? '<button type="button" class="link-btn" data-link="' + esc(p.link) + '">Buka link resmi &#8599;</button>' : "";
    if (balHtml) {
      // Garapan: saldo besar tetap di kolom kanan (gaya poster)
      var head = '<div class="pcard-head"><h3>' + esc(p.name) + "</h3></div>";
      var main = '<div class="pcard-main">' + head + noteHtml + badges + "</div>";
      return '<div class="pcard" data-open="' + p.id + '"><div class="pcard-flex">' + main + balHtml + arrow + "</div>" +
        (linkBtn ? "<br>" + linkBtn : "") + "</div>";
    }
    // Kartu standar: judul lebar penuh, chip saldo di baris lencana, panah di baris bawah
    var chip = p.balance ? '<span class="balance-chip">' + esc(p.balance) + "</span>" : "";
    var foot = (arrow || linkBtn) ? '<div class="pcard-foot">' + linkBtn + arrow + "</div>" : "";
    return '<div class="pcard" data-open="' + p.id + '"><h3 class="pcard-title">' + esc(p.name) + '</h3><div class="pcard-badges">' + badges + chip + "</div>" + noteHtml + foot + "</div>";
  }
  // ---------- BERANDA BARU (v36 — desain gabungan disetujui user 8 Des 2026) ----------
  var giliranIdx = 0, rotIdx = 0, rotTimer = null, cdTimer = null, cdTarget = null;
  var HARI_ID = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
  var BULAN_ID = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
  function dlWhen(n, dateStr) {
    if (n === 0) return "Tutup hari ini — " + fmtDate(dateStr);
    if (n === 1) return "Tutup besok — " + fmtDate(dateStr);
    return "Tutup " + fmtDate(dateStr) + " (" + n + " hari lagi)";
  }
  function cdTargetFor(m) {
    var hm = /(\d{1,2})[:.](\d{2})/.exec(m.time_label || "");
    var t = new Date(m.date + "T00:00:00+07:00");
    t.setHours(hm ? Number(hm[1]) : 23, hm ? Number(hm[2]) : 59, 59, 0);
    return t;
  }
  function cdTick() {
    var el = $("cd-timer"); if (!el || !cdTarget) return;
    var ms = cdTarget.getTime() - Date.now();
    if (ms <= 0) { el.textContent = "SUDAH TIBA"; return; }
    var s = Math.floor(ms / 1000), dd = Math.floor(s / 86400); s -= dd * 86400;
    var hh = Math.floor(s / 3600); s -= hh * 3600;
    var mm = Math.floor(s / 60), ss = s - mm * 60;
    function p2(x) { return (x < 10 ? "0" : "") + x; }
    el.textContent = (dd > 0 ? dd + " hari " : "") + p2(hh) + " : " + p2(mm) + " : " + p2(ss);
  }
  function giliranList() {
    return state.projects.filter(function (p) {
      if (!isQueue(p)) return false;
      var n = daysLeft(p.deadline_date);
      return n !== null && n >= 0 && n <= 3;
    }).sort(byPriority);
  }
  function giliranShow() {
    var list = giliranList();
    if (!list.length) {
      $("giliran-title").textContent = "Tidak ada yang mendesak";
      $("giliran-sub").textContent = "Tidak ada antreanmu yang tutup dalam 3 hari ke depan. Santai dulu.";
      $("giliran-open").classList.add("hidden");
      $("giliran-skip").classList.add("hidden");
      return;
    }
    if (giliranIdx >= list.length) giliranIdx = 0;
    var p = list[giliranIdx], n = daysLeft(p.deadline_date);
    $("giliran-title").textContent = p.name;
    $("giliran-sub").textContent = dlWhen(n, p.deadline_date) + (list.length > 1 ? " · " + list.length + " item mendesak" : "");
    $("giliran-open").classList.remove("hidden");
    $("giliran-open").textContent = p.link ? "Buka quest" : "Lihat detail";
    $("giliran-skip").classList.toggle("hidden", list.length < 2);
  }
  function rotItems() {
    return state.projects.filter(function (p) {
      if (p.category === "selesai" || p.category === "parkir") return false;
      if (p.handler === "user" || p.handler === "campuran") return p.category === "baru" || p.category === "antrean";
      if (p.handler === "thorfinn") return p.category === "baru" || p.category === "antrean" || p.category === "aktif";
      return false;
    }).sort(byPriority).slice(0, 8);
  }
  function rotShow() {
    var list = rotItems(); if (!list.length) return;
    if (rotIdx >= list.length) rotIdx = 0;
    var p = list[rotIdx];
    var body = $("rot-body"); if (!body) return;
    body.classList.remove("rot-in"); void body.offsetWidth; body.classList.add("rot-in");
    $("rot-title").textContent = (rotIdx + 1) + " · " + p.name;
    var n = daysLeft(p.deadline_date);
    var who = p.handler === "thorfinn" ? "Giliran Thorfinn" : "Giliranmu";
    var when = n === null ? "tanpa deadline" : n < 0 ? "sudah lewat " + Math.abs(n) + " hari" : dlWhen(n, p.deadline_date).toLowerCase();
    $("rot-sub").textContent = who + " · " + when;
    $("rot-count").textContent = (rotIdx + 1) + " dari " + list.length + " antrean teratas";
    $("rot-dots").innerHTML = list.map(function (_, i) { return '<span class="rot-dot' + (i === rotIdx ? " on" : "") + '"></span>'; }).join("");
    var bar = $("rot-bar");
    bar.style.transition = "none"; bar.style.width = "0%";
    void bar.offsetWidth;
    bar.style.transition = "width 4s linear"; bar.style.width = "100%";
    $("rot-card").setAttribute("data-rotid", p.id);
  }
  function rotStart() {
    if (rotTimer) clearInterval(rotTimer);
    rotShow();
    rotTimer = setInterval(function () {
      if (state.view !== "beranda") return;
      var list = rotItems(); if (!list.length) return;
      rotIdx = (rotIdx + 1) % list.length; rotShow();
    }, 4000);
  }
  function renderBeranda() {
    var now = jakartaNow(), h = now.getHours();
    var greet = h < 11 ? "Selamat pagi" : h < 15 ? "Selamat siang" : h < 19 ? "Selamat sore" : "Selamat malam";
    $("greeting-text").textContent = greet + ", gentle criminal";
    $("greeting-date").textContent = HARI_ID[now.getDay()] + ", " + now.getDate() + " " + BULAN_ID[now.getMonth()] + " " + now.getFullYear();
    var queue = state.projects.filter(isQueue);
    var badge = $("badge-antrean");
    if (queue.length) { badge.textContent = queue.length > 99 ? "99+" : queue.length; badge.classList.remove("hidden"); } else { badge.classList.add("hidden"); }
    // Gabungan deadline: tabel deadlines (belum selesai) + deadline project (belum selesai)
    var merged = [];
    state.deadlines.forEach(function (d) { if (!d.done) merged.push({ title: d.title, date: d.date, time_label: d.time_label || null }); });
    state.projects.forEach(function (p) { if (p.deadline_date && p.category !== "selesai") merged.push({ title: p.name, date: p.deadline_date, time_label: null }); });
    merged.forEach(function (m) { m.n = daysLeft(m.date); });
    var upcoming = merged.filter(function (m) { return m.n !== null && m.n >= 0; }).sort(function (a, b) { return a.n - b.n; });
    var lateCount = merged.filter(function (m) { return m.n !== null && m.n < 0; }).length;
    var todayCount = merged.filter(function (m) { return m.n === 0; }).length;
    $("home-today-chip").textContent = todayCount ? todayCount + " tugas hari ini" : "Tidak ada deadline hari ini";
    // Giliranmu — paling mendesak
    giliranShow();
    // Deadline terdekat — hitung mundur berjalan
    if (cdTimer) { clearInterval(cdTimer); cdTimer = null; }
    cdTarget = null;
    if (upcoming.length) {
      var near = upcoming[0];
      cdTarget = cdTargetFor(near);
      $("cd-name").textContent = near.title;
      $("cd-sub").textContent = "Tutup " + fmtDate(near.date) + (near.time_label ? " · " + esc(near.time_label) : "") + (state.offline ? " · data terakhir (offline)" : "");
      cdTick(); cdTimer = setInterval(cdTick, 1000);
    } else if (state.offline) {
      $("cd-name").textContent = "Mode offline";
      $("cd-timer").textContent = "-- : -- : --";
      $("cd-sub").textContent = "Menampilkan data terakhir yang tersimpan di perangkat ini.";
    } else {
      $("cd-name").textContent = "Tidak ada deadline";
      $("cd-timer").textContent = "AMAN";
      $("cd-sub").textContent = "Tidak ada deadline terbuka. Santai dulu.";
    }
    // Antrean berikutnya — kartu berputar
    rotStart();
    // Rutinitas hari ini: status dari updated_at project (zona Jakarta) + check-in harian
    var today = jakartaToday();
    function jktDay(iso) { return iso ? new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }) : ""; }
    function proj(id) { return state.projects.filter(function (p) { return p.id === id; })[0]; }
    function rutCircle(p, label, pendingLabel, warnPending) {
      var done = p && jktDay(p.updated_at) === today;
      var cls = done ? "rut-circle done" : warnPending ? "rut-circle warn" : "rut-circle time";
      var txt = done ? "\u2713" : warnPending ? "!" : pendingLabel;
      return '<div class="rut-item"><div class="' + cls + '">' + txt + '</div><span>' + label + "</span></div>";
    }
    var doneCount = state.items.filter(function (i) { return state.checks[i.id]; }).length;
    var chkDone = state.items.length > 0 && doneCount >= state.items.length;
    $("rut-row").innerHTML =
      rutCircle(proj(2), "Asentum", "07:46", false) +
      rutCircle(proj(280), "SL Labs", "Harian", false) +
      rutCircle(proj(3), "Syqora", "!", true) +
      rutCircle(proj(7), "Qyro", "21:02", false) +
      '<div class="rut-item"><div class="rut-circle' + (chkDone ? " done" : " time") + '">' + (chkDone ? "\u2713" : doneCount + "/" + state.items.length) + '</div><span>Check-in</span></div>';
    // Statistik kecil: deadline <=3 hari / antrean Thorfinn / antreanmu / item mati
    var near3 = merged.filter(function (m) { return m.n !== null && m.n >= 0 && m.n <= 3; }).length;
    var thorfCount = state.projects.filter(function (p) { return p.handler === "thorfinn" && p.category !== "selesai"; }).length;
    $("summary").innerHTML =
      box(near3, "Deadline \u22643 hari", near3 > 0 ? " late" : "") + box(thorfCount, "Antrean Thorfinn", "") + box(queue.length, "Antreanmu", "") + box(lateCount, "Item mati", lateCount > 0 ? " late" : "");
    // Selanjutnya minggu ini: kartu per hari (maks 3 hari), hanya deadline yang masih hidup
    var byDay = {};
    upcoming.forEach(function (m) { if (m.n >= 1 && m.n <= 7) { (byDay[m.date] = byDay[m.date] || []).push(m); } });
    var dayKeys = Object.keys(byDay).sort().slice(0, 3);
    $("week-row").innerHTML = dayKeys.map(function (ds) {
      var d = new Date(ds + "T00:00:00"), n = daysLeft(ds);
      var cls = n <= 1 ? "wk-amber" : n <= 3 ? "wk-teal" : "wk-blue";
      var items = byDay[ds].slice(0, 3).map(function (m) {
        var t = /(\d{1,2})[:.](\d{2})/.exec(m.time_label || "");
        var short = m.title.split(" — ")[0].split(" – ")[0];
        if (short.length > 42) short = short.slice(0, 42) + "…";
        return '<span class="wk-item">' + esc((t ? t[1].replace(".", ":") + " " : "") + short) + "</span>";
      }).join("");
      return '<div class="week-card ' + cls + '"><div class="week-day">' + HARI_ID[d.getDay()] + " " + d.getDate() + '</div><div class="week-items">' + items + "</div></div>";
    }).join("") || emptyState("Tidak ada deadline dalam 7 hari ke depan.");
    // Notifikasi: deadline terlambat + <=3 hari ke depan
    var notifs = merged.filter(function (m) { return m.n !== null && m.n <= 3; }).sort(function (a, b) { return a.n - b.n; });
    var nb = $("notif-badge");
    if (notifs.length) { nb.textContent = notifs.length > 99 ? "99+" : notifs.length; nb.classList.remove("hidden"); } else { nb.classList.add("hidden"); }
    $("notif-list").innerHTML = notifs.map(function (m) {
      var dayNum = m.n < 0 ? Math.abs(m.n) : m.n;
      var dayLbl = m.n < 0 ? "hari lewat" : m.n === 0 ? "hari ini" : "hari lagi";
      var sub = m.n < 0 ? "Sudah lewat " + Math.abs(m.n) + " hari — " + fmtDate(m.date) : m.n === 0 ? "Tutup hari ini — " + fmtDate(m.date) : "Tutup " + fmtDate(m.date);
      return '<div class="item focus-card"><div class="focus-main"><h3>' + esc(m.title) + '</h3><p class="muted small">' + esc(sub) + '</p></div><div class="day-box' + (m.n < 0 ? " late" : "") + '"><b>' + dayNum + "</b><span>" + dayLbl + "</span></div></div>";
    }).join("") || emptyState("Tidak ada notifikasi mendesak. Deadline <=3 hari dan yang terlambat akan muncul di sini.");
    // Profil: statistik ringkas
    $("profil-stats").innerHTML =
      pbox(state.projects.filter(function (p) { return p.category === "aktif"; }).length, "Garapan aktif") +
      pbox(queue.length, "Antrean") +
      pbox(state.projects.filter(function (p) { return p.category === "selesai"; }).length, "Selesai") +
      pbox(state.claims.length, "Klaim dicek");
    function pbox(v, l) { return '<div class="summary-box"><b>' + esc(v) + "</b><span>" + esc(l) + "</span></div>"; }
    function box(v, l, cls) { return '<div class="summary-box' + cls + '"><b>' + esc(v) + "</b><span>" + esc(l) + "</span></div>"; }
    $("menu-kalender-sub").textContent = BULAN_ID[now.getMonth()] + " " + now.getFullYear();
    var weekAgoMs = Date.now() - 7 * 24 * 3600 * 1000;
    $("menu-baru-sub").textContent = state.projects.filter(function (p) { return p.created_at && new Date(p.created_at).getTime() >= weekAgoMs; }).length + " project baru";
    $("menu-klaimbuka-sub").textContent = state.claims.filter(function (c) { return c.status === "cek"; }).length + " klaim perlu dicek";
  }
  $("giliran-open").addEventListener("click", function () {
    var list = giliranList(); if (!list.length) return;
    var p = list[giliranIdx % list.length];
    if (p.link) window.open(p.link, "_blank"); else openDetail(p.id);
  });
  $("giliran-skip").addEventListener("click", function () {
    var list = giliranList(); if (list.length < 2) return;
    giliranIdx = (giliranIdx + 1) % list.length; giliranShow();
  });
  $("rot-card").addEventListener("click", function () {
    var id = $("rot-card").getAttribute("data-rotid");
    if (id) openDetail(Number(id));
  });

  // ---------- KALENDER DEADLINE + BARU MINGGU INI (v37) ----------
  var kalCursor = null, kalSel = null;
  function kalMerged() {
    var map = {};
    state.deadlines.forEach(function (d) { if (!d.done) (map[d.date] = map[d.date] || []).push({ title: d.title }); });
    state.projects.forEach(function (p) { if (p.deadline_date && p.category !== "selesai") (map[p.deadline_date] = map[p.deadline_date] || []).push({ title: p.name, id: p.id }); });
    return map;
  }
  function renderKalender() {
    var grid = $("kal-grid"); if (!grid) return;
    var now = jakartaNow();
    if (!kalCursor) kalCursor = new Date(now.getFullYear(), now.getMonth(), 1);
    if (!kalSel) kalSel = jakartaToday();
    var y = kalCursor.getFullYear(), mo = kalCursor.getMonth();
    $("kal-title").textContent = BULAN_ID[mo] + " " + y;
    var firstDow = new Date(y, mo, 1).getDay();
    var daysIn = new Date(y, mo + 1, 0).getDate();
    var todayStr = jakartaToday();
    var map = kalMerged();
    var html = "";
    for (var i = 0; i < firstDow; i++) html += '<div class="kal-day dim"></div>';
    for (var d = 1; d <= daysIn; d++) {
      var ds = y + "-" + (mo + 1 < 10 ? "0" : "") + (mo + 1) + "-" + (d < 10 ? "0" : "") + d;
      var cls = "kal-day" + (ds === todayStr ? " today" : "") + (ds === kalSel ? " sel" : "");
      html += '<div class="' + cls + '" data-kalday="' + ds + '">' + d + (map[ds] ? '<span class="kal-dot"></span>' : "") + "</div>";
    }
    grid.innerHTML = html;
    grid.querySelectorAll("[data-kalday]").forEach(function (el) {
      el.addEventListener("click", function () { kalSel = el.getAttribute("data-kalday"); renderKalender(); });
    });
    var items = map[kalSel] || [];
    var dd = new Date(kalSel + "T00:00:00");
    $("kal-list-title").textContent = "Deadline — " + HARI_ID[dd.getDay()] + " " + dd.getDate() + " " + BULAN_ID[dd.getMonth()];
    $("kal-list").innerHTML = items.map(function (m) {
      return '<div class="item focus-card"' + (m.id ? ' data-open="' + m.id + '"' : "") + '><div class="focus-main"><h3>' + esc(m.title) + '</h3><p class="muted small">Tutup ' + fmtDate(kalSel) + "</p></div></div>";
    }).join("") || emptyState("Tidak ada deadline di tanggal ini.");
  }
  function renderBaru() {
    var weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
    var list = state.projects.filter(function (p) { return p.created_at && new Date(p.created_at).getTime() >= weekAgo; })
      .sort(function (a, b) { return new Date(b.created_at) - new Date(a.created_at); });
    $("baru-sub").textContent = list.length + " project masuk dalam 7 hari terakhir";
    $("baru-list").innerHTML = list.map(function (p) { return projectCard(p, { note: true, arrow: true, link: true, added: true }); }).join("") || emptyState("Belum ada project baru minggu ini.");
  }
  $("kal-prev").addEventListener("click", function () { kalCursor = new Date(kalCursor.getFullYear(), kalCursor.getMonth() - 1, 1); renderKalender(); });
  $("kal-next").addEventListener("click", function () { kalCursor = new Date(kalCursor.getFullYear(), kalCursor.getMonth() + 1, 1); renderKalender(); });
  $("menu-random").addEventListener("click", function () {
    var q = state.projects.filter(isQueue);
    if (!q.length) return;
    var p = q[Math.floor(Math.random() * q.length)];
    openDetail(p.id);
  });
  function taskText(p) { return ((p.name || "") + " " + (p.note || "") + " " + (p.requirements || "")).toLowerCase(); }
  function needTag(p, tag) {
    var r = (p.requirements || "").toLowerCase(), m = /kebutuhan:([^·]*)/.exec(r);
    if (m) return m[1].indexOf(tag) >= 0;
    return null;
  }
  function needWallet(p) { var t = needTag(p, "wallet"); return t !== null ? t : /connect wallet|walletconnect|connect\/sign|sign wallet|hubungkan wallet|konek wallet|connect \+ sign/.test(taskText(p)); }
  function needX(p) { var t = needTag(p, "x"); return t !== null ? t : /follow @|repost|posting di x|tugas x|quest x|twitter|x\.com|akun x/.test(taskText(p)); }
  function needGmail(p) { var t = needTag(p, "gmail"); return t !== null ? t : /gmail|email|otp|magic link/.test(taskText(p)); }
  var FILTER_LABELS = { semua: "Semua", urgent: "Urgent", giliranmu: "Giliranmu", thorfinn: "Thorfinn", wallet: "Antrean Wallet", x: "Antrean X", gmail: "Antrean Gmail" };
  function renderAntrean() {
    var all = state.projects.filter(function (p) { return p.category === "baru" || p.category === "antrean"; });
    var f = state.antreanFilter, q = state.antreanQuery;
    var list = all.filter(function (p) {
      if (f === "giliranmu" && !(p.handler === "user" || p.handler === "campuran")) return false;
      if (f === "thorfinn" && p.handler !== "thorfinn") return false;
      if (f === "urgent") { var n = daysLeft(p.deadline_date); if (n === null || n > 3) return false; }
      if (f === "wallet" && !needWallet(p)) return false;
      if (f === "x" && !needX(p)) return false;
      if (f === "gmail" && !needGmail(p)) return false;
      if (q && (p.name + " " + (p.note || "")).toLowerCase().indexOf(q) < 0) return false;
      return true;
    }).sort(byNewest);
    $("antrean-sub").textContent = all.length + " project menunggumu";
    $("antrean-giant").textContent = all.length;
    // Kelompok: yang masuk minggu ini dulu, lalu yang lebih lama — di dalam kelompok tetap paling baru di atas
    var weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
    var html = "", lastGroup = null;
    list.forEach(function (p) {
      var g = (p.created_at && new Date(p.created_at).getTime() >= weekAgo) ? "Minggu Ini" : "Lebih Lama";
      if (g !== lastGroup) {
        html += '<div class="group-row"><span class="g-title">' + g + "</span>" + (lastGroup === null ? '<span class="g-sort">Paling baru dulu</span>' : "") + "</div>";
        lastGroup = g;
      }
      html += projectCard(p, { note: true, arrow: true, added: true });
    });
    var isF = state.antreanFilter && state.antreanFilter !== "semua";
    $("filter-badge").classList.toggle("hidden", !isF);
    $("filter-active").classList.toggle("hidden", !isF);
    if (isF) $("filter-active-name").textContent = FILTER_LABELS[state.antreanFilter] || state.antreanFilter;
    document.querySelectorAll("#antrean-chips .chip").forEach(function (x) { if (x.getAttribute("data-af")) x.classList.toggle("active", x.getAttribute("data-af") === state.antreanFilter); });
    $("antrean-list").innerHTML = html || emptyState("Antrean kosong — semua sudah beres atau sedang digarap Thorfinn.");
  }
  // Antrean Berlangsung: antrean live saat ini — giliran user yang mendesak/baru masuk
  // + semua garapan aktif Thorfinn, urut prioritas deadline. Selesai otomatis hilang.
  function renderBerlangsung() {
    var weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
    var mine = state.projects.filter(function (p) {
      if (!isQueue(p)) return false;
      var n = daysLeft(p.deadline_date);
      if (n !== null && n <= 7) return true;
      return p.created_at && new Date(p.created_at).getTime() >= weekAgo;
    }).sort(byPriority);
    var thorf = state.projects.filter(function (p) {
      return p.handler === "thorfinn" && p.category !== "selesai";
    }).sort(byPriority);
    var urgent = state.projects.filter(function (p) {
      if (p.category === "selesai") return false;
      var n = daysLeft(p.deadline_date);
      return n !== null && n <= 3;
    }).length;
    function lbox(v, l) { return '<div class="summary-box"><b>' + esc(v) + "</b><span>" + esc(l) + "</span></div>"; }
    $("live-summary").innerHTML = lbox(mine.length, "Giliranmu") + lbox(thorf.length, "Giliran Thorfinn") + lbox(urgent, "Deadline \u22643 hari");
    $("live-user-count").textContent = mine.length ? mine.length + " project" : "";
    $("live-thorfinn-count").textContent = thorf.length ? thorf.length + " project" : "";
    var CAP = 8;
    var userHtml = mine.slice(0, CAP).map(function (p) { return projectCard(p, { note: true, arrow: true, link: true, added: true }); }).join("");
    if (mine.length > CAP) userHtml += '<p class="muted small center">+ ' + (mine.length - CAP) + " lainnya — lihat halaman Antrean</p>";
    $("live-user-list").innerHTML = userHtml || emptyState("Tidak ada antreanmu yang sedang berlangsung.");
    var thorfHtml = thorf.slice(0, CAP).map(function (p) { return projectCard(p, { note: true, arrow: true, link: true }); }).join("");
    if (thorf.length > CAP) thorfHtml += '<p class="muted small center">+ ' + (thorf.length - CAP) + " lainnya — lihat filter Thorfinn di Garapan</p>";
    $("live-thorfinn-list").innerHTML = thorfHtml || emptyState("Tidak ada garapan Thorfinn yang sedang berjalan.");
  }
  function renderGarapan() {
    var q = ($("project-search").value || "").toLowerCase();
    var f = state.garapanFilter;
    var baruMode = f === "baru";
    var list = state.projects.filter(function (p) {
      if (baruMode) { if (!isBaru(p)) return false; }
      else if (f === "selesai") { if (!isSelesai(p)) return false; }
      else if (f === "thorfinn") { if (!isGarapan(p) || p.handler !== "thorfinn") return false; }
      else if (f === "giliranmu") { if (!isGarapan(p) || !(p.handler === "user" || p.handler === "campuran")) return false; }
      else {
        if (!isGarapan(p)) return false;
        if (f && p.category !== f) return false;
      }
      if (q && (p.name + " " + (p.note || "")).toLowerCase().indexOf(q) < 0) return false;
      return true;
    }).sort(baruMode ? byUpdated : byPriority);
    $("garapan-sub").textContent = list.length + (f === "selesai" ? " project selesai" : " project aktif");
    var gLabels = { aktif: "Aktif", thorfinn: "Thorfinn", giliranmu: "Giliranmu", lama: "Lama", baru: "Baru", parkir: "Parkir", menunggu: "Menunggu Hasil", selesai: "Selesai" };
    $("gfilter-badge").classList.toggle("hidden", !f);
    $("gfilter-active").classList.toggle("hidden", !f);
    if (f) $("gfilter-active-name").textContent = gLabels[f] || f;
    $("garapan-giant").textContent = list.length;
    $("garapan-list").innerHTML = list.map(function (p) { return projectCard(p, { note: true, updated: baruMode, bigbal: true }); }).join("") ||
      emptyState(baruMode ? "Belum ada airdrop baru yang belum digarap." : "Tidak ada project yang cocok.");
  }
  function renderSelesai() {
    var list = state.projects.filter(isSelesai).sort(byDeadline);
    $("selesai-count").textContent = list.length + " project selesai";
    $("selesai-list").innerHTML = list.map(function (p) { return projectCard(p, { note: true }); }).join("") ||
      emptyState("Belum ada project yang selesai.");
  }
  function renderDeadlines() {
    var html = "";
    state.deadlines.forEach(function (d) {
      var n = daysLeft(d.date);
      html += '<div class="item' + (d.done ? " done" : "") + '"><div class="row"><div><h3>' + esc(d.title) + "</h3>" +
        '<span class="badge">' + esc(fmtDate(d.date)) + (d.time_label ? " " + esc(d.time_label) : "") + "</span>" +
        (n !== null ? '<span class="badge' + (!d.done && n <= 3 && n >= 0 ? " urgent" : !d.done && n <= 7 ? " soon" : "") + '">' + esc(relLabel(n)) + "</span>" : "") +
        (d.note ? '<p class="muted small">' + esc(d.note) + "</p>" : "") +
        '</div><div class="inline"><button type="button" data-act="ddone" data-id="' + d.id + '">' + (d.done ? "Buka lagi" : "Tandai selesai") + "</button>" +
        '<button type="button" class="danger" data-act="ddel" data-id="' + d.id + '">Hapus</button></div></div></div>';
    });
    $("deadline-list").innerHTML = html || emptyState("Belum ada deadline.");
  }
  var groupLabel = { thorfinn: "Dipegang Thorfinn", aplikasi: "Aplikasi", extension: "Extension", berkala: "Berkala / Bulanan" };
  function renderChecklist() {
    var doneCount = state.items.filter(function (i) { return state.checks[i.id]; }).length;
    $("checklist-progress").textContent = "Progres hari ini: " + doneCount + " dari " + state.items.length + " selesai.";
    var allBtn = $("checkin-all-btn");
    if (allBtn) {
      var left = state.items.length - doneCount;
      allBtn.classList.toggle("hidden", left === 0);
      allBtn.textContent = "Check in semua (" + left + " tersisa)";
    }
    var html = "", lastGroup = null;
    state.items.forEach(function (i) {
      if (i.group_name !== lastGroup) { html += '<div class="group-head">' + esc(groupLabel[i.group_name] || i.group_name) + "</div>"; lastGroup = i.group_name; }
      html += '<div class="item check-row"><input type="checkbox" data-act="check" data-id="' + i.id + '"' + (state.checks[i.id] ? " checked" : "") + ">" +
        "<div><b>" + esc(i.name) + '</b> <span class="badge">' + esc(i.handler) + "</span>" +
        (i.schedule_note ? '<div class="muted small">' + esc(i.schedule_note) + "</div>" : "") + "</div></div>";
    });
    $("checklist-list").innerHTML = html || emptyState("Belum ada item checklist.");
  }
  function renderClaims() {
    var label = { cek: "Cek dulu", sudah_klaim: "Sudah klaim", tidak_berlaku: "Tidak berlaku" };
    var html = "";
    state.claims.forEach(function (c) {
      html += '<div class="item"><div class="row"><div><h3>' + esc(c.name) + "</h3>" +
        (c.deadline_date ? '<span class="badge">deadline ' + esc(fmtDate(c.deadline_date)) + "</span>" : "") +
        '<span class="badge">' + esc(label[c.status] || c.status) + "</span>" +
        (c.note ? '<p class="muted small">' + esc(c.note) + "</p>" : "") +
        '</div><select data-act="claim" data-id="' + c.id + '">' +
        Object.keys(label).map(function (k) { return '<option value="' + k + '"' + (c.status === k ? " selected" : "") + ">" + label[k] + "</option>"; }).join("") +
        "</select></div></div>";
    });
    $("claim-list").innerHTML = html || emptyState("Belum ada item klaim.");
  }
  function renderRejected() {
    var q = ($("rejected-search").value || "").toLowerCase();
    var html = "";
    state.rejected.forEach(function (r) {
      if (q && (r.name + " " + r.reason).toLowerCase().indexOf(q) < 0) return;
      html += '<div class="item"><h3>' + esc(r.name) + '</h3><p class="muted small">' + esc(r.reason) + "</p></div>";
    });
    $("rejected-list").innerHTML = html || emptyState("Tidak ada entri.");
  }

  // ---------- DETAIL PROJECT ----------
  function renderDetail(id) {
    var p = state.projects.filter(function (x) { return x.id === id; })[0];
    if (!p) { showView(state.lastMain); return; }
    state.detailId = id;
    var n = daysLeft(p.deadline_date);
    var rows = "";
    function kv(k, v) { if (v === null || v === undefined || v === "") return ""; return '<div class="kv-row"><span>' + esc(k) + "</span><span>" + v + "</span></div>"; }
    rows += kv("Kategori", esc(catLabel(p.category)));
    rows += kv("Penanggung jawab", esc(p.handler === "user" ? "User (giliranmu)" : p.handler));
    rows += kv("Deadline", p.deadline_date ? esc(fmtDate(p.deadline_date)) + (n !== null ? " (" + esc(relLabel(n)) + ")" : "") : "");
    rows += kv("Terakhir diubah", p.updated_at ? esc(String(p.updated_at).slice(0, 10)) : "");
    $("detail-body").innerHTML =
      '<div class="detail-hero"><img src="assets/mascot.webp?v=5" alt=""><div><h3>' + esc(p.name) + "</h3>" +
      '<span class="badge">' + esc(catLabel(p.category)) + '</span><span class="badge">' + esc(p.handler) + "</span>" +
      (p.deadline_date ? deadlineBadge(p.deadline_date) : "") + "</div></div>" +
      '<div class="kv"><div class="kv-row"><span>Saldo / poin</span><span class="inline"><input id="detail-balance" style="width:150px;margin:0" value="' + esc(p.balance) + '" placeholder="saldo/poin">' +
      '<button type="button" data-act="balance" data-id="' + p.id + '">Simpan</button></span></div>' + rows + "</div>" +
      (p.note ? '<div class="callout"><b>Catatan / cara garap</b>' + noteHtml(p.note) + "</div>" : "") +
      (p.requirements ? '<div class="callout"><b>Syarat</b>' + noteHtml(p.requirements) + "</div>" : "") +
      '<div class="detail-actions">' +
      (p.link ? '<button type="button" class="primary" data-link="' + esc(p.link) + '">Buka link resmi &#8599;</button>' : "") +
      '<button type="button" data-act="edit" data-id="' + p.id + '">Edit project</button>' +
      '<button type="button" class="danger" data-act="archive" data-id="' + p.id + '">Arsipkan project</button></div>';
  }
  function openDetail(id) { renderDetail(id); showView("detail"); }

  // ---------- MODAL TAMBAH/EDIT ----------
  function openModal(p) {
    $("pm-title").textContent = p ? "Edit Project" : "Tambah Project";
    $("pf-id").value = p ? p.id : "";
    $("pf-name").value = p ? p.name : "";
    $("pf-category").value = p ? p.category : "baru";
    $("pf-handler").value = p ? p.handler : "user";
    $("pf-balance").value = p ? p.balance : "";
    $("pf-deadline").value = p && p.deadline_date ? p.deadline_date : "";
    $("pf-link").value = p && p.link ? p.link : "";
    $("pf-note").value = p ? p.note : "";
    $("pf-requirements").value = p ? p.requirements : "";
    $("project-modal").classList.remove("hidden");
  }
  function closeModal() { $("project-modal").classList.add("hidden"); }
  $("fab-add").addEventListener("click", function () { openModal(null); });
  $("pm-close").addEventListener("click", closeModal);
  $("project-modal").addEventListener("click", function (e) { if (e.target === this) closeModal(); });
  $("project-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var id = $("pf-id").value;
    var payload = {
      name: $("pf-name").value.trim(), category: $("pf-category").value, handler: $("pf-handler").value,
      balance: $("pf-balance").value.trim(), deadline_date: $("pf-deadline").value || null,
      link: $("pf-link").value.trim() || null, note: $("pf-note").value.trim(),
      requirements: $("pf-requirements").value.trim(), updated_at: new Date().toISOString()
    };
    var req = id ? sb.from("projects").update(payload).eq("id", Number(id)) : sb.from("projects").insert(payload);
    req.then(function (r) { if (r.error) alert(r.error.message); else { closeModal(); loadAll(); } });
  });

  // ---------- ACTIONS ----------
  document.addEventListener("click", function (e) {
    var linkBtn = e.target.closest("[data-link]");
    if (linkBtn) { window.open(linkBtn.getAttribute("data-link"), "_blank", "noopener"); return; }
    var card = e.target.closest("[data-open]");
    if (card && !e.target.closest("button,select,input,a")) { openDetail(Number(card.getAttribute("data-open"))); return; }
    var b = e.target.closest("[data-act]");
    if (!b) return;
    var id = Number(b.getAttribute("data-id")), act = b.getAttribute("data-act");
    if (act === "balance") {
      var p = state.projects.filter(function (x) { return x.id === id; })[0];
      var nv = $("detail-balance").value.trim();
      if (!p || nv === p.balance) return;
      sb.from("projects").update({ balance: nv, updated_at: new Date().toISOString() }).eq("id", id).then(function (r) {
        if (r.error) return alert(r.error.message);
        sb.from("balance_history").insert({ project_id: id, project_name: p.name, old_balance: p.balance, new_balance: nv }).then(loadAll);
      });
    }
    if (act === "edit") {
      var p2 = state.projects.filter(function (x) { return x.id === id; })[0];
      if (p2) openModal(p2);
    }
    if (act === "archive" && confirm("Arsipkan project ini?")) {
      sb.from("projects").update({ archived: true }).eq("id", id).then(function () { showView(state.lastMain); loadAll(); });
    }
    if (act === "ddone") {
      var d = state.deadlines.filter(function (x) { return x.id === id; })[0];
      sb.from("deadlines").update({ done: !d.done, updated_at: new Date().toISOString() }).eq("id", id).then(loadAll);
    }
    if (act === "ddel" && confirm("Hapus deadline ini?")) {
      sb.from("deadlines").delete().eq("id", id).then(loadAll);
    }
  });
  document.addEventListener("change", function (e) {
    var el = e.target.closest("[data-act]");
    if (!el) return;
    var id = Number(el.getAttribute("data-id")), act = el.getAttribute("data-act");
    if (act === "claim") sb.from("claims").update({ status: el.value, updated_at: new Date().toISOString() }).eq("id", id).then(loadAll);
    if (act === "check") {
      sb.from("checklist_checks").upsert({ item_id: id, check_date: jakartaToday(), done: el.checked, updated_at: new Date().toISOString() }, { onConflict: "item_id,check_date" })
        .then(function (r) { if (r.error) alert(r.error.message); else { state.checks[id] = el.checked; saveCache(); renderBeranda(); renderChecklist(); } });
    }
  });
  $("checkin-all-btn").addEventListener("click", function () {
    var rows = state.items.filter(function (i) { return !state.checks[i.id]; }).map(function (i) {
      return { item_id: i.id, check_date: jakartaToday(), done: true, updated_at: new Date().toISOString() };
    });
    if (!rows.length) return;
    sb.from("checklist_checks").upsert(rows, { onConflict: "item_id,check_date" }).then(function (r) {
      if (r.error) { alert(r.error.message); return; }
      rows.forEach(function (row) { state.checks[row.item_id] = true; });
      saveCache(); renderBeranda(); renderChecklist();
    });
  });
  $("project-search").addEventListener("input", renderGarapan);
  $("antrean-search").addEventListener("input", function () { state.antreanQuery = this.value.toLowerCase(); renderAntrean(); });
  document.querySelectorAll("#antrean-chips .chip").forEach(function (c) {
    c.addEventListener("click", function () {
      if (!c.getAttribute("data-af")) { showView("berlangsung"); return; }
      state.antreanFilter = c.getAttribute("data-af");
      document.querySelectorAll("#antrean-chips .chip").forEach(function (x) { x.classList.toggle("active", x === c); });
      $("filter-panel").classList.add("hidden");
      renderAntrean();
    });
  });
  $("filter-btn").addEventListener("click", function () { $("filter-panel").classList.toggle("hidden"); });
  $("filter-clear").addEventListener("click", function () { state.antreanFilter = "semua"; renderAntrean(); });
  document.querySelectorAll("#garapan-chips .chip").forEach(function (c) {
    c.addEventListener("click", function () {
      state.garapanFilter = c.getAttribute("data-gf");
      document.querySelectorAll("#garapan-chips .chip").forEach(function (x) { x.classList.toggle("active", x === c); });
      $("gfilter-panel").classList.add("hidden");
      renderGarapan();
    });
  });
  $("gfilter-btn").addEventListener("click", function () { $("gfilter-panel").classList.toggle("hidden"); });
  $("gfilter-clear").addEventListener("click", function () {
    state.garapanFilter = "";
    document.querySelectorAll("#garapan-chips .chip").forEach(function (x) { x.classList.toggle("active", x.getAttribute("data-gf") === ""); });
    renderGarapan();
  });
  $("rejected-search").addEventListener("input", renderRejected);
  $("deadline-form").addEventListener("submit", function (e) {
    e.preventDefault();
    sb.from("deadlines").insert({
      title: $("df-title").value.trim(), date: $("df-date").value,
      time_label: $("df-time").value.trim() || null, note: $("df-note").value.trim()
    }).then(function (r) { if (r.error) alert(r.error.message); else { e.target.reset(); loadAll(); } });
  });
  $("rejected-form").addEventListener("submit", function (e) {
    e.preventDefault();
    sb.from("rejected").insert({ name: $("rf-name").value.trim(), reason: $("rf-reason").value.trim() })
      .then(function (r) { if (r.error) alert(r.error.message); else { e.target.reset(); loadAll(); } });
  });
})();
