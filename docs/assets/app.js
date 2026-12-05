(function () {
  "use strict";

  var header = document.querySelector("header.top");
  var ARTIFACT = !!header && header.getAttribute("data-mode") === "artifact";
  var INDEX = [];
  try { INDEX = JSON.parse(document.getElementById("kb-index").textContent); } catch (e) { INDEX = []; }
  var BY_ID = {};
  INDEX.forEach(function (q) { BY_ID[q.id] = q; });

  /* ------------------------------------------------------------ notes et révision */
  var KEY = "sysbank:v1:notes";
  var OLD_KEY = "kubebank:v1:notes"; // ancien nom du site : les notes sont reprises une fois
  try {
    if (localStorage.getItem(KEY) === null && localStorage.getItem(OLD_KEY) !== null) {
      localStorage.setItem(KEY, localStorage.getItem(OLD_KEY));
    }
    if (localStorage.getItem("sysbank:theme") === null && localStorage.getItem("kubebank:theme") !== null) {
      localStorage.setItem("sysbank:theme", localStorage.getItem("kubebank:theme"));
    }
  } catch (e) { /* stockage indisponible */ }
  var DAY = 86400000;
  var INTERVALS = [0, 1, 3, 7, 16, 35]; // jours avant la prochaine révision, par boîte
  var notes = {};
  try { notes = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { notes = {}; }

  function today() { return Math.floor(Date.now() / DAY); }
  function persist() { try { localStorage.setItem(KEY, JSON.stringify(notes)); } catch (e) { /* stockage indisponible */ } }

  function grade(id, g) {
    var n = notes[id] || { box: 0 };
    if (g === "ko") n.box = 1;
    else if (g === "mid") n.box = Math.max(1, n.box || 1);
    else n.box = Math.min(5, Math.max(2, (n.box || 0) + 1));
    var wait = g === "mid" ? Math.min(3, INTERVALS[n.box]) : INTERVALS[n.box];
    n.due = today() + wait;
    n.last = g;
    notes[id] = n;
    persist();
    return wait;
  }

  function statusOf(id) {
    var n = notes[id];
    if (!n) return "new";
    if (n.due <= today()) return "due";
    return n.last === "ok" ? "ok" : "wait";
  }

  function inDays(d) {
    if (d <= 0) return "aujourd'hui";
    if (d === 1) return "demain";
    return "dans " + d + " jours";
  }

  function hrefOf(id) {
    var q = BY_ID[id];
    if (!q) return "#";
    return q.h || (ARTIFACT ? "#q-" + id : q.c + ".html#q-" + id);
  }

  function paint(root) {
    root = root || document;
    root.querySelectorAll("[data-qid]").forEach(function (el) {
      var id = el.getAttribute("data-qid");
      var st = statusOf(id);
      el.setAttribute("data-status", st);
      var txt = el.querySelector("[data-status-text]");
      if (txt && notes[id]) {
        txt.textContent = st === "due" ? "à revoir aujourd'hui"
          : (st === "ok" ? "acquise, revient " : "revient ") + inDays(notes[id].due - today());
      }
      el.querySelectorAll("[data-grade]").forEach(function (b) {
        b.setAttribute("aria-pressed", String(!!notes[id] && notes[id].last === b.getAttribute("data-grade")));
      });
    });
    root.querySelectorAll("[data-toc]").forEach(function (a) {
      a.setAttribute("data-status", statusOf(a.getAttribute("data-toc")));
    });
    document.querySelectorAll("[data-progress], [data-progress-long]").forEach(function (el) {
      var page = el.getAttribute("data-progress") || el.getAttribute("data-progress-long");
      var total = Number(el.getAttribute("data-total")) || 0;
      var ok = INDEX.filter(function (q) { return q.c === page && notes[q.id] && notes[q.id].last === "ok"; }).length;
      if (el.hasAttribute("data-progress")) el.textContent = ok + "/" + total;
      else if (ok > 0) el.textContent = ok + " acquise" + (ok > 1 ? "s" : "") + " sur " + total + " questions";
    });
    document.querySelectorAll("[data-progress-dom]").forEach(function (el) {
      var d = el.getAttribute("data-progress-dom");
      var total = Number(el.getAttribute("data-total")) || 0;
      var ok = INDEX.filter(function (q) { return q.d === d && notes[q.id] && notes[q.id].last === "ok"; }).length;
      var bar = el.querySelector(".bar i");
      if (bar) bar.style.width = (total ? 100 * ok / total : 0) + "%";
      var txt = el.querySelector(".txt");
      if (txt) txt.textContent = ok + " acquise" + (ok > 1 ? "s" : "") + " sur " + total;
    });
    document.querySelectorAll('[data-kb="review"]').forEach(paintReview);
  }

  function domainOf(node) {
    var m = node && node.closest ? node.closest("[data-domain]") : null;
    return m ? m.getAttribute("data-domain") : "";
  }

  function paintReview(box) {
    var dom = domainOf(box);
    var mine = INDEX.filter(function (q) { return !dom || q.d === dom; });
    var due = mine.filter(function (q) { return statusOf(q.id) === "due"; })
      .sort(function (a, b) { return notes[a.id].due - notes[b.id].due || a.n - b.n; });
    var noted = mine.filter(function (q) { return notes[q.id]; }).length;
    if (!noted) return;
    box.textContent = "";
    var h = document.createElement("h3");
    box.appendChild(h);
    if (!due.length) {
      h.textContent = "Rien à revoir aujourd'hui";
      var p = document.createElement("p");
      p.className = "empty";
      p.textContent = noted + " question" + (noted > 1 ? "s notées" : " notée") + ". La prochaine révision arrivera ici d'elle-même.";
      box.appendChild(p);
      return;
    }
    h.textContent = due.length + " question" + (due.length > 1 ? "s" : "") + " à retravailler";
    var ul = document.createElement("ul");
    due.slice(0, 12).forEach(function (q) {
      var li = document.createElement("li");
      var num = document.createElement("span");
      num.className = "count";
      num.textContent = q.num;
      var a = document.createElement("a");
      a.href = hrefOf(q.id);
      a.textContent = q.t;
      li.appendChild(num);
      li.appendChild(a);
      ul.appendChild(li);
    });
    box.appendChild(ul);
    if (due.length > 12) {
      var more = document.createElement("p");
      more.className = "empty";
      more.textContent = "Et " + (due.length - 12) + " autres, visibles dans « Toutes les questions » avec le filtre « À revoir ».";
      box.appendChild(more);
    }
  }

  document.addEventListener("click", function (ev) {
    var t = ev.target;
    if (!(t instanceof Element)) return;

    var g = t.closest("[data-grade]");
    if (g && !g.closest('[data-kb="simu-stage"]')) {
      var rate = g.closest("[data-rate]");
      var id = rate.getAttribute("data-rate");
      var wait = grade(id, g.getAttribute("data-grade"));
      paint();
      var said = rate.querySelector("[data-said]");
      if (said) said.textContent = "Noté. Cette question revient " + inDays(wait) + ".";
      return;
    }

    var copy = t.closest("[data-copy]");
    if (copy) {
      var pre = copy.closest(".code").querySelector("pre");
      var done = function () {
        copy.textContent = "copié";
        setTimeout(function () { copy.textContent = "copier"; }, 1400);
      };
      var select = function () {
        var r = document.createRange();
        r.selectNodeContents(pre);
        var s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
        copy.textContent = "sélectionné";
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(pre.textContent).then(done, select);
      } else { select(); }
      return;
    }

    var all = t.closest("[data-open-all]");
    if (all) {
      var page = all.closest("main") || document;
      var list = page.querySelectorAll("details.q-answer");
      var open = all.getAttribute("data-open") !== "1";
      list.forEach(function (d) { d.open = open; });
      all.setAttribute("data-open", open ? "1" : "0");
      all.textContent = open ? "Tout replier" : "Tout déplier";
      return;
    }

    var chip = t.closest("[data-level-chip]");
    if (chip) {
      chip.setAttribute("aria-pressed", String(chip.getAttribute("aria-pressed") !== "true"));
      filterRank();
    }
  });

  /* ------------------------------------------------------------------------ thème */
  var themeBtn = document.getElementById("kb-theme");
  if (themeBtn) {
    themeBtn.addEventListener("click", function () {
      var root = document.documentElement;
      var cur = root.getAttribute("data-theme") ||
        (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
      var next = cur === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try { localStorage.setItem("sysbank:theme", next); } catch (e) { /* stockage indisponible */ }
    });
  }

  /* ------------------------------------------------ navigation de la page unique */
  function markNav(page, dom) {
    var key = page;
    if (/^c-/.test(page)) key = "accueil";
    if (/^e-/.test(page)) key = "entretiens";
    if (/^chaine-/.test(page)) key = "chaines";
    if (/^ep-/.test(page)) key = "parcours";
    var scope = document;
    if (ARTIFACT) {
      document.querySelectorAll("[data-subnav]").forEach(function (row) {
        row.hidden = row.getAttribute("data-subnav") !== dom;
      });
      document.querySelectorAll("[data-tab]").forEach(function (a) {
        if (a.getAttribute("data-tab") === dom) a.setAttribute("aria-current", "page");
        else a.removeAttribute("aria-current");
      });
      scope = document.querySelector('[data-subnav="' + dom + '"]');
      if (!scope) return;
    }
    scope.querySelectorAll("[data-nav]").forEach(function (a) {
      if (a.getAttribute("data-nav") === key) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
  }

  function route() {
    var name = decodeURIComponent((location.hash || "").slice(1)) || "accueil";
    var el = document.getElementById(name);
    // Route interne d'un simulateur (#/m/… pour le réseau, #/linux/… pour Linux) : la page
    // reste celle du labo qui la déclare (data-labo-route), le simulateur fait le reste.
    var labo = null;
    if (!el && name.charAt(0) === "/") {
      document.querySelectorAll("[data-labo-route]").forEach(function (r) {
        if (!labo && name.indexOf(r.getAttribute("data-labo-route")) === 0) labo = r.closest("main.page");
      });
    }
    var page = labo || (el ? el.closest("main.page") : null);
    if (!page) { page = document.getElementById("accueil"); el = page; }
    var venue = page.hidden;
    document.querySelectorAll("main.page").forEach(function (m) { m.hidden = m !== page; });
    markNav(page.getAttribute("data-page"), page.getAttribute("data-domain"));
    // Arrivée dans un labo depuis une autre page (renvoi d'un épisode) : on repart du haut.
    if (labo) { if (venue) window.scrollTo(0, 0); return; }
    if (el === page) window.scrollTo(0, 0);
    else el.scrollIntoView();
  }

  if (ARTIFACT) {
    window.addEventListener("hashchange", route);
    route();
  } else {
    var main = document.querySelector("main.page");
    if (main) markNav(main.getAttribute("data-page"), main.getAttribute("data-domain"));
  }

  /* ------------------------------------------------- filtres de la liste générale */
  function filterRank() {
    document.querySelectorAll('[data-kb="rank"]').forEach(filterOne);
  }

  function filterOne(list) {
    var scope = list.closest("main") || document;
    var pick = function (k) { return scope.querySelector('[data-kb="' + k + '"]'); };
    var words = (pick("search").value || "").toLowerCase().split(/\s+/).filter(Boolean);
    var levels = [];
    scope.querySelectorAll('[data-level-chip][aria-pressed="true"]').forEach(function (c) {
      levels.push(c.getAttribute("data-level-chip"));
    });
    var chapter = pick("chapter").value;
    var status = pick("status").value;
    var shown = 0;
    list.querySelectorAll("li").forEach(function (li) {
      var text = li.getAttribute("data-text");
      var st = statusOf(li.getAttribute("data-qid"));
      var ok = words.every(function (w) { return text.indexOf(w) >= 0; }) &&
        (!levels.length || levels.indexOf(li.getAttribute("data-level")) >= 0) &&
        (!chapter || li.getAttribute("data-chapter") === chapter) &&
        (!status || st === status || (status === "ok" && st === "ok"));
      li.hidden = !ok;
      if (ok) shown++;
    });
    pick("count").textContent = shown + " question" + (shown > 1 ? "s" : "");
  }
  document.querySelectorAll('[data-kb="search"], [data-kb="chapter"], [data-kb="status"]').forEach(function (el) {
    el.addEventListener("input", filterRank);
  });

  /* ------------------------------------------------------------------ simulateur */
  var docs = {};
  function questionNode(id) {
    var local = document.getElementById("q-" + id);
    if (local) return Promise.resolve(local);
    var page = BY_ID[id].c + ".html";
    if (!docs[page]) {
      docs[page] = fetch(page).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.text();
      }).then(function (t) { return new DOMParser().parseFromString(t, "text/html"); });
    }
    return docs[page].then(function (d) { return d.getElementById("q-" + id); });
  }

  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var x = a[i]; a[i] = a[j]; a[j] = x;
    }
    return a;
  }

  function draw(profile, count, chapter, dom) {
    var range = profile === "mid" ? [1, 3] : profile === "senior" ? [3, 5] : [1, 5];
    var pool = shuffle(INDEX.filter(function (q) {
      return q.n >= range[0] && q.n <= range[1] && (!chapter || q.c === chapter) && (!dom || q.d === dom);
    }));
    var picked = [], used = {};
    // Un tour par niveau croissant, en changeant de chapitre tant que c'est possible.
    var levels = [];
    for (var n = range[0]; n <= range[1]; n++) levels.push(n);
    var guard = 0;
    while (picked.length < Math.min(count, pool.length) && guard++ < 400) {
      var lv = levels[picked.length % levels.length];
      var cand = pool.filter(function (q) { return picked.indexOf(q) < 0 && q.n === lv; });
      if (!cand.length) cand = pool.filter(function (q) { return picked.indexOf(q) < 0; });
      cand.sort(function (a, b) { return (used[a.c] || 0) - (used[b.c] || 0); });
      var q = cand[0];
      picked.push(q);
      used[q.c] = (used[q.c] || 0) + 1;
    }
    return picked.sort(function (a, b) { return a.n - b.n; });
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  document.querySelectorAll('[data-kb="simu-form"]').forEach(function (simuForm) {
    var scope = simuForm.closest("main") || document;
    var pick = function (k) { return scope.querySelector('[data-kb="' + k + '"]'); };
    var stage = pick("simu-stage");
    var session = null;
    var ticker = null;

    simuForm.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var list = draw(pick("simu-profile").value, Number(pick("simu-count").value),
        pick("simu-chapter").value, domainOf(simuForm));
      if (!list.length) return;
      session = { list: list, i: 0, grades: {}, time: Number(pick("simu-time").value) };
      simuForm.hidden = true;
      stage.hidden = false;
      ask();
    });

    function ask() {
      clearInterval(ticker);
      var q = session.list[session.i];
      stage.textContent = "";
      var bar = el("div", "simu-bar");
      bar.appendChild(el("span", null, "Question " + (session.i + 1) + " sur " + session.list.length + " · " + q.ct + " · niveau " + q.n));
      var timer = el("span", "timer", "");
      bar.appendChild(timer);
      stage.appendChild(bar);
      var track = el("div", "simu-track");
      var fill = el("i");
      fill.style.width = (100 * session.i / session.list.length) + "%";
      track.appendChild(fill);
      stage.appendChild(track);
      stage.appendChild(el("h2", "simu-q", q.t));
      stage.appendChild(el("p", "lead", "Réponds à voix haute comme devant le jury, puis compare."));
      var reveal = el("button", "btn primary", "Voir la réponse");
      reveal.type = "button";
      var row = el("div");
      row.appendChild(reveal);
      stage.appendChild(row);
      if (session.time) {
        var left = session.time;
        var show = function () {
          var m = Math.floor(Math.abs(left) / 60), s = Math.abs(left) % 60;
          timer.textContent = (left < 0 ? "+" : "") + m + ":" + (s < 10 ? "0" : "") + s;
          timer.className = "timer" + (left < 0 ? " over" : "");
        };
        show();
        ticker = setInterval(function () { left--; show(); }, 1000);
      }
      reveal.addEventListener("click", function () {
        clearInterval(ticker);
        reveal.disabled = true;
        reveal.textContent = "Chargement…";
        questionNode(q.id).then(function (node) {
          row.remove();
          var body = node.querySelector(".q-body").cloneNode(true);
          var rate = body.querySelector("[data-rate]");
          if (rate) rate.remove();
          stage.appendChild(body);
          var r = el("div", "rate");
          r.appendChild(el("span", null, "Ta réponse à voix haute :"));
          [["ko", "À revoir"], ["mid", "Presque"], ["ok", "Je savais"]].forEach(function (g) {
            var b = el("button", "btn", g[1]);
            b.type = "button";
            b.setAttribute("data-grade", g[0]);
            b.addEventListener("click", function () {
              session.grades[q.id] = g[0];
              grade(q.id, g[0]);
              session.i++;
              if (session.i < session.list.length) ask(); else finish();
              stage.scrollIntoView();
            });
            r.appendChild(b);
          });
          stage.appendChild(r);
        }).catch(function () {
          reveal.disabled = false;
          reveal.textContent = "Réponse indisponible hors ligne, réessayer";
        });
      });
    }

    function finish() {
      clearInterval(ticker);
      stage.textContent = "";
      var counts = { ok: 0, mid: 0, ko: 0 };
      session.list.forEach(function (q) { counts[session.grades[q.id]]++; });
      var wrap = el("div", "bilan");
      wrap.appendChild(el("h2", "simu-q", "Bilan de l'entretien"));
      var dl = el("dl", "facts");
      [["Je savais", counts.ok], ["Presque", counts.mid], ["À revoir", counts.ko]].forEach(function (p) {
        var d = el("div");
        d.appendChild(el("dt", null, p[0]));
        d.appendChild(el("dd", null, String(p[1])));
        dl.appendChild(d);
      });
      wrap.appendChild(dl);
      var weak = session.list.filter(function (q) { return session.grades[q.id] !== "ok"; });
      if (weak.length) {
        var box = el("div", "review");
        box.appendChild(el("h3", null, "À retravailler en priorité"));
        var ul = el("ul");
        weak.forEach(function (q) {
          var li = el("li");
          li.appendChild(el("span", "count", q.num));
          var a = el("a", null, q.t);
          a.href = hrefOf(q.id);
          li.appendChild(a);
          ul.appendChild(li);
        });
        box.appendChild(ul);
        wrap.appendChild(box);
      } else {
        wrap.appendChild(el("p", "lead", "Aucune hésitation sur cette série. Monte d'un niveau ou allonge la série."));
      }
      var again = el("button", "btn primary", "Nouvel entretien");
      again.type = "button";
      again.addEventListener("click", function () {
        stage.hidden = true;
        simuForm.hidden = false;
      });
      var row = el("div");
      row.appendChild(again);
      wrap.appendChild(row);
      stage.appendChild(wrap);
      paint();
    }
  });

  paint();
  filterRank();
})();
