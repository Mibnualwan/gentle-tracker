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
  function isGarapan(p) { return p.category === "aktif" || p.category === "lama" || p.category === "parkir"; }
  // Antrean (permintaan user 27 Nov 2026): yang paling baru ditambahkan selalu paling atas
  function byNewest(a, b) {
    var ca = a.created_at || "";
    var cb = b.created_at || "";
    if (ca !== cb) return ca < cb ? 1 : -1;
    return (b.id || 0) - (a.id || 0);
  }
  function isSelesai(p) { return p.category === "selesai"; }
  function catLabel(c) { return { aktif: "Aktif", baru: "Baru/Antrean", antrean: "Antrean", parkir: "Parkir", selesai: "Selesai", lama: "Lama" }[c] || c; }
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
  var ALL_VIEWS = ["beranda", "antrean", "berlangsung", "garapan", "selesai", "deadlines", "checklist", "claims", "rejected", "detail", "profil", "notifikasi"];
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
    renderDeadlines(); renderChecklist(); renderClaims(); renderRejected();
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
  function renderBeranda() {
    var h = jakartaNow().getHours();
    var greet = h < 11 ? "Selamat pagi" : h < 15 ? "Selamat siang" : h < 19 ? "Selamat sore" : "Selamat malam";
    $("greeting-text").textContent = greet + ", gentle criminal";
    var queue = state.projects.filter(isQueue);
    var badge = $("badge-antrean");
    if (queue.length) { badge.textContent = queue.length > 99 ? "99+" : queue.length; badge.classList.remove("hidden"); } else { badge.classList.add("hidden"); }
    // Gabungan deadline: tabel deadlines (belum selesai) + deadline project (belum selesai)
    var merged = [];
    state.deadlines.forEach(function (d) { if (!d.done) merged.push({ title: d.title, date: d.date }); });
    state.projects.forEach(function (p) { if (p.deadline_date && p.category !== "selesai") merged.push({ title: p.name, date: p.deadline_date }); });
    merged.forEach(function (m) { m.n = daysLeft(m.date); });
    var upcoming = merged.filter(function (m) { return m.n !== null && m.n >= 0; }).sort(function (a, b) { return a.n - b.n; });
    var lateCount = merged.filter(function (m) { return m.n !== null && m.n < 0; }).length;
    // Hero poster: hitung mundur ke deadline terdekat
    if (state.offline) {
      $("hero-days").textContent = "OFFLINE";
      $("hero-dl").classList.add("hidden");
      $("greeting-sub").classList.remove("hidden");
      $("greeting-sub").textContent = "Mode offline — menampilkan data terakhir yang tersimpan di perangkat ini.";
    } else if (upcoming.length) {
      var near = upcoming[0];
      $("hero-days").textContent = near.n === 0 ? "HARI INI" : near.n + " HARI";
      $("hero-dl").classList.remove("hidden");
      $("greeting-sub").classList.add("hidden");
      $("hero-dl-name").textContent = near.title;
      $("hero-dl-chip").textContent = near.n === 0 ? "Tutup hari ini" : "Tutup " + fmtDate(near.date);
    } else {
      $("hero-days").textContent = "AMAN";
      $("hero-dl").classList.add("hidden");
      $("greeting-sub").classList.remove("hidden");
      $("greeting-sub").textContent = "Tidak ada deadline terbuka. Santai dulu.";
    }
    // Fokus Hari Ini: antrean user + deadline dengan sisa <=7 hari (termasuk yang terlambat)
    var focus = [];
    queue.forEach(function (p) { var n = daysLeft(p.deadline_date); if (n !== null && n <= 7) focus.push({ title: p.name, sub: focusNote(p.note || ""), projectId: p.id, handler: p.handler, n: n }); });
    state.deadlines.forEach(function (d) { if (d.done) return; var n = daysLeft(d.date); if (n !== null && n <= 7) focus.push({ title: d.title, sub: d.time_label || "", projectId: null, handler: null, n: n }); });
    focus.sort(function (a, b) { return a.n - b.n; });
    focus = focus.slice(0, 5);
    $("hero-sticker-num").textContent = focus.length;
    $("hero-sticker").classList.toggle("hidden", focus.length === 0);
    $("fokus-count").textContent = focus.length ? focus.length + " tugas" : "";
    $("fokus-list").innerHTML = focus.map(function (f) {
      var dayNum = f.n < 0 ? Math.abs(f.n) : f.n;
      var dayLbl = f.n < 0 ? "hari lewat" : f.n === 0 ? "hari ini" : "hari";
      var meta = f.sub || "";
      if (f.handler === "user") meta = meta ? meta + " · Giliranmu" : "Giliranmu";
      return '<div class="item focus-card"' + (f.projectId ? ' data-open="' + f.projectId + '"' : "") + '><div class="focus-main"><h3>' + esc(f.title) + "</h3>" +
        (meta ? '<p class="muted small">' + esc(meta) + "</p>" : "") +
        '</div><div class="day-box' + (f.n < 0 ? " late" : "") + '"><b>' + dayNum + "</b><span>" + dayLbl + "</span></div></div>";
    }).join("") || emptyState("Tidak ada tugas mendesak hari ini.");
    var doneCount = state.items.filter(function (i) { return state.checks[i.id]; }).length;
    $("summary").innerHTML =
      box(lateCount, "Terlambat", lateCount > 0 ? " late" : "") + box(doneCount, "Selesai hari ini", "") + box(queue.length, "Antrean", "");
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
    $("menu-checklist-sub").textContent = doneCount + "/" + state.items.length + " selesai hari ini";
    $("menu-deadline-sub").textContent = state.deadlines.filter(function (d) { return !d.done; }).length + " deadline terbuka";
    $("menu-claims-sub").textContent = state.claims.filter(function (c) { return c.status === "cek"; }).length + " perlu dicek";
    $("menu-rejected-sub").textContent = state.rejected.length + " entri dibuang";
  }
  function renderAntrean() {
    var all = state.projects.filter(function (p) { return p.category === "baru" || p.category === "antrean"; });
    var f = state.antreanFilter, q = state.antreanQuery;
    var list = all.filter(function (p) {
      if (f === "giliranmu" && !(p.handler === "user" || p.handler === "campuran")) return false;
      if (f === "thorfinn" && p.handler !== "thorfinn") return false;
      if (f === "urgent") { var n = daysLeft(p.deadline_date); if (n === null || n > 3) return false; }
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
      renderAntrean();
    });
  });
  document.querySelectorAll("#garapan-chips .chip").forEach(function (c) {
    c.addEventListener("click", function () {
      state.garapanFilter = c.getAttribute("data-gf");
      document.querySelectorAll("#garapan-chips .chip").forEach(function (x) { x.classList.toggle("active", x === c); });
      renderGarapan();
    });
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
