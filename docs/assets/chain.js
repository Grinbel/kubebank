/* sysbank — moteur des chaînes. Zéro dépendance.
 * Usage : un élément script type="application/json" class="chain-data" juste avant un div.chain-root
 * Données : format de content/<domaine>/chaines/<id>.yml (PLAN §3), converti en JSON par build.py.
 * Champs facultatifs reconnus en plus : lien.recit (phrase de narration), noeud.voir_options et
 * panne.diagnostic_options ([{o, d}] : option et explication), panne.aval (liste explicite de ce
 * qui ne se produit plus ; sinon tout ce qui suit la casse dans le temps).
 */
(function () {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  var NODE_TYPES = {
    source: 'source', config: 'configuration', geste: 'geste', objet: 'objet',
    acteur: 'acteur', externe: 'externe', paquet: 'paquet'
  };
  var LINK_TYPES = [
    ['envoie', 'envoie'], ['repond', 'répond'], ['lit', 'lit'], ['cree', 'crée'],
    ['declenche', 'déclenche'], ['encapsule', 'encapsule'], ['configure', 'configure']
  ];
  var LINK_LABEL = {};
  LINK_TYPES.forEach(function (t) { LINK_LABEL[t[0]] = t[1]; });
  var DASH = {
    envoie: '', repond: '8 5', lit: '1.5 4.5', cree: '14 4', declenche: '10 4 2 4',
    encapsule: '', configure: '2 3'
  };
  var uid = 0;

  function h(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (attrs[k] == null || attrs[k] === false) continue;
      if (k === 'text') e.textContent = attrs[k];
      else if (k === 'class') e.className = attrs[k];
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), attrs[k]);
      else e.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    }
    (kids || []).forEach(function (c) {
      if (c == null) return;
      e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return e;
  }
  function s(tag, attrs) {
    var e = document.createElementNS(NS, tag);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }
  function swatch(type) {
    var v = s('svg', { width: 30, height: 10, viewBox: '0 0 30 10', 'aria-hidden': 'true' });
    var l = s('line', { x1: 1, y1: 5, x2: 29, y2: 5, 'class': 'ch-edge', 'data-type': type });
    v.appendChild(l);
    return v;
  }

  function render(root, data) {
    if (root.__chain) root.__chain.destroy();
    root.innerHTML = '';
    root.classList.add('chain-root');
    var id = 'ch' + (++uid);
    var nodes = {}, order = [];
    (data.noeuds || []).forEach(function (n) { nodes[n.id] = n; order.push(n.id); });
    var links = (data.liens || []).map(function (l, i) {
      return { i: i, de: l.de, a: l.a, type: l.type || 'envoie', label: l.label || '', etape: +l.etape || 0, recit: l.recit || '' };
    }).filter(function (l) { return nodes[l.de] && nodes[l.a]; });
    var steps = Array.from(new Set(links.map(function (l) { return l.etape; }))).sort(function (a, b) { return a - b; });
    var usedTypes = LINK_TYPES.filter(function (t) { return links.some(function (l) { return l.type === t[0]; }); });
    var pannes = data.pannes || [];

    var st = { sel: null, scope: 'voisins', types: new Set(usedTypes.map(function (t) { return t[0]; })), step: -1, panne: null, labels: 'auto', playing: null };

    /* ---------- Barre d'outils ---------- */
    function seg(name, opts, cur, onpick) {
      var wrap = h('div', { class: 'ch-seg', role: 'group', 'aria-label': name });
      opts.forEach(function (o) {
        var b = h('button', { type: 'button', 'aria-pressed': String(o[0] === cur), text: o[1], 'data-v': o[0] });
        b.addEventListener('click', function () {
          wrap.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
          onpick(o[0]);
        });
        wrap.appendChild(b);
      });
      return wrap;
    }
    var scopeSeg = seg('Portée de la sélection', [['voisins', 'Voisins directs'], ['chaine', 'Chaîne complète']], st.scope, function (v) { st.scope = v; apply(); });
    var labelSeg = seg('Étiquettes des traits', [['auto', 'Numéros'], ['toutes', 'Textes']], st.labels, function (v) { st.labels = v; apply(); layoutPills(); });
    var chips = h('div', { class: 'ch-group', role: 'group', 'aria-label': 'Filtrer par type de lien' }, [h('span', { class: 'ch-lbl', text: 'Liens' })]);
    usedTypes.forEach(function (t) {
      var c = h('button', { type: 'button', class: 'ch-chip', 'aria-pressed': 'true', title: 'Afficher ou masquer les liens « ' + t[1] + ' »' }, [swatch(t[0]), t[1]]);
      c.addEventListener('click', function () {
        if (st.types.has(t[0])) st.types.delete(t[0]); else st.types.add(t[0]);
        c.setAttribute('aria-pressed', String(st.types.has(t[0])));
        apply(); layoutPills();
      });
      chips.appendChild(c);
    });
    var panneSel = h('select', { class: 'ch-select', 'aria-label': 'Choisir une panne' }, [h('option', { value: '', text: 'Aucune : la chaîne fonctionne' })]);
    pannes.forEach(function (p) { panneSel.appendChild(h('option', { value: p.id, text: p.titre })); });
    panneSel.addEventListener('change', function () { setPanne(panneSel.value || null); });

    var bar = h('div', { class: 'ch-bar' }, [
      h('div', { class: 'ch-group' }, [h('span', { class: 'ch-lbl', text: 'Clic' }), scopeSeg]),
      chips,
      h('div', { class: 'ch-group' }, [h('span', { class: 'ch-lbl', text: 'Traits' }), labelSeg]),
      pannes.length ? h('div', { class: 'ch-group' }, [h('label', { class: 'ch-lbl', for: id + '-p', text: 'Mode panne' }), panneSel]) : null
    ]);
    panneSel.id = id + '-p';

    /* ---------- Lecteur ---------- */
    var bPrev = h('button', { type: 'button', class: 'ch-btn', 'aria-label': 'Étape précédente', text: '◀ Préc.' });
    var bPlay = h('button', { type: 'button', class: 'ch-btn primary', text: '▶ Lecture' });
    var bNext = h('button', { type: 'button', class: 'ch-btn', 'aria-label': 'Étape suivante', text: 'Suiv. ▶' });
    var bStop = h('button', { type: 'button', class: 'ch-btn', text: 'Tout voir', title: 'Quitter la lecture pas à pas' });
    var count = h('span', { class: 'ch-count', 'aria-hidden': 'true' });
    var narr = h('div', { class: 'ch-narr', 'aria-live': 'polite' });
    var prog = h('i');
    bPrev.addEventListener('click', function () { stopPlay(); go(st.step - 1); });
    bNext.addEventListener('click', function () { stopPlay(); go(st.step + 1); });
    bStop.addEventListener('click', function () { stopPlay(); go(-1); });
    bPlay.addEventListener('click', function () { if (st.playing) stopPlay(); else startPlay(); });
    var player = h('div', { class: 'ch-player', role: 'group', 'aria-label': 'Lecture pas à pas' }, [
      h('div', { class: 'ch-ctrl' }, [bPrev, bPlay, bNext, count, bStop]), narr,
      h('div', { class: 'ch-progress', 'aria-hidden': 'true' }, [prog])
    ]);

    /* ---------- Planche ---------- */
    var cols = data.colonnes || [];
    var colIdx = {};
    cols.forEach(function (c, i) { colIdx[c.id] = i; });
    var canvas = h('div', { class: 'ch-canvas' });
    canvas.style.gridTemplateColumns = 'repeat(' + cols.length + ', minmax(200px, 1fr))';
    canvas.style.minWidth = (cols.length * 200 + (cols.length - 1) * 76 + 40) + 'px';
    var svg = s('svg', { 'class': 'ch-wires', 'aria-hidden': 'true' });
    var defs = s('defs', {});
    function marker(name, color) {
      var m = s('marker', { id: id + '-m-' + name, viewBox: '0 0 10 10', refX: 8.5, refY: 5, markerWidth: 6.5, markerHeight: 6.5, orient: 'auto-start-reverse', markerUnits: 'strokeWidth' });
      var p = s('path', { d: 'M0 0 10 5 0 10z' });
      p.style.fill = color;
      m.appendChild(p); defs.appendChild(m);
    }
    LINK_TYPES.forEach(function (t) { marker(t[0], 'var(--ch-' + t[0] + ')'); });
    marker('broken', 'var(--ch-broken)'); marker('down', 'var(--ch-down)');
    svg.appendChild(defs);
    canvas.appendChild(svg);
    var els = {};
    var colEls = [];
    cols.forEach(function (c) {
      var col = h('div', { class: 'ch-col', role: 'list', 'aria-label': c.titre }, [
        h('div', { class: 'ch-colhead', 'aria-hidden': 'true' }, [c.titre, c.sous_titre ? h('small', { text: c.sous_titre }) : null])
      ]);
      order.filter(function (k) { return nodes[k].col === c.id; }).forEach(function (k) {
        var n = nodes[k];
        var b = h('button', {
          type: 'button', class: 'ch-node', 'data-type': n.type, 'data-id': k, role: 'listitem',
          'aria-pressed': 'false', 'aria-label': (NODE_TYPES[n.type] || n.type) + ' : ' + n.titre + (n.sous ? ', ' + n.sous : '')
        }, [
          h('span', { class: 'ch-nhd' }, [h('span', { class: 'ch-nt', text: n.titre }), h('span', { class: 'ch-ntype', text: NODE_TYPES[n.type] || n.type })]),
          n.sous ? h('span', { class: 'ch-nsub', text: n.sous }) : null,
          (n.lignes && n.lignes.length) ? h('span', { class: 'ch-rows' }, n.lignes.map(function (r) {
            return h('span', { class: 'ch-row' }, [r.k ? h('span', { class: 'k', text: r.k }) : null, h('span', { class: 'v', text: r.v })]);
          })) : null
        ]);
        b.addEventListener('click', function (e) { e.stopPropagation(); select(st.sel === k ? null : k); });
        col.appendChild(b);
        els[k] = b;
      });
      canvas.appendChild(col);
      colEls.push(col);
    });
    canvas.addEventListener('click', function () { select(null); });
    links.forEach(function (l) {
      l.path = s('path', { 'class': 'ch-edge', 'data-type': l.type, 'marker-end': 'url(#' + id + '-m-' + l.type + ')' });
      svg.appendChild(l.path);
      l.pill = h('div', { class: 'ch-pill', 'aria-hidden': 'true' }, [h('span', { class: 'n', text: String(l.etape) }), h('span', { class: 't', text: l.label })]);
      l.pill.style.setProperty('--lc', 'var(--ch-' + l.type + ')');
      canvas.appendChild(l.pill);
    });
    var board = h('div', { class: 'ch-board', tabindex: '-1' }, [canvas]);

    /* ---------- Panneaux ---------- */
    var detail = h('section', { class: 'ch-panel', 'aria-live': 'polite', 'aria-label': 'Détail du nœud' });
    var pannePanel = h('section', { class: 'ch-panel ch-panne', hidden: true, 'aria-live': 'polite', 'aria-label': 'Panne choisie' });
    var help = h('p', { class: 'ch-help' }, [
      'Clavier : ', h('kbd', { text: 'Tab' }), ' passe d\'un nœud à l\'autre, ', h('kbd', { text: 'Entrée' }),
      ' isole sa chaîne, ', h('kbd', { text: 'Échap' }), ' rétablit tout, ', h('kbd', { text: '←' }), ' ', h('kbd', { text: '→' }),
      ' parcourent les étapes.'
    ]);
    /* La planche défile à l'horizontale quand la chaîne est plus large que la page : un dégradé
     * sur le bord indique qu'il reste des colonnes à voir, de chaque côté. */
    var boardWrap = h('div', { class: 'ch-board-w' }, [board]);
    function edges() {
      var max = board.scrollWidth - board.clientWidth;
      boardWrap.classList.toggle('more-right', board.scrollLeft < max - 2);
      boardWrap.classList.toggle('more-left', board.scrollLeft > 2);
    }
    board.addEventListener('scroll', edges, { passive: true });
    window.addEventListener('resize', edges);
    root.appendChild(bar); root.appendChild(player); root.appendChild(boardWrap); root.appendChild(help);
    requestAnimationFrame(edges);
    root.appendChild(h('div', { class: 'ch-panels' }, [detail, pannePanel]));

    /* ---------- Logique ---------- */
    function visible(l) { return st.types.has(l.type); }
    function chainOf(k) {
      var on = new Set([k]), lk = new Set();
      var vis = links.filter(visible);
      if (st.scope === 'voisins') {
        vis.forEach(function (l) { if (l.de === k || l.a === k) { lk.add(l); on.add(l.de); on.add(l.a); } });
        return { nodes: on, links: lk };
      }
      // Chaîne complète, cohérente dans le temps : vers l'aval, on ne suit que des liens d'étape
      // croissante ; vers l'amont, que des liens d'étape décroissante.
      var down = {}; down[k] = -Infinity;
      var up = {}; up[k] = Infinity;
      var changed = true;
      while (changed) {
        changed = false;
        vis.forEach(function (l) {
          if (l.de in down && l.etape > down[l.de]) {
            lk.add(l);
            if (!(l.a in down) || l.etape < down[l.a]) { down[l.a] = l.etape; changed = true; }
          }
          if (l.a in up && l.etape < up[l.a]) {
            lk.add(l);
            if (!(l.de in up) || l.etape > up[l.de]) { up[l.de] = l.etape; changed = true; }
          }
        });
      }
      Object.keys(down).forEach(function (x) { on.add(x); });
      Object.keys(up).forEach(function (x) { on.add(x); });
      return { nodes: on, links: lk };
    }
    function parseRefs(list) {
      var r = { nodes: new Set(), links: new Set() };
      (list || []).forEach(function (ref) {
        var m = /^noeud:(.+)$/.exec(ref);
        if (m) { r.nodes.add(m[1]); return; }
        m = /^lien:(.+)>(.+)$/.exec(ref);
        if (m) links.forEach(function (l) { if (l.de === m[1] && l.a === m[2]) r.links.add(l); });
      });
      return r;
    }
    function panneState(p) {
      var br = parseRefs(p.casse);
      var t = Infinity;
      br.links.forEach(function (l) { t = Math.min(t, l.etape); });
      br.nodes.forEach(function (k) {
        links.forEach(function (l) { if (l.de === k || l.a === k) t = Math.min(t, l.etape); });
      });
      var dn;
      if (p.aval) dn = parseRefs(p.aval);
      else {
        dn = { nodes: new Set(), links: new Set() };
        var before = new Set();
        links.forEach(function (l) {
          if (br.links.has(l)) return;
          if (l.etape > t) dn.links.add(l);
          else { before.add(l.de); before.add(l.a); }
        });
        dn.links.forEach(function (l) {
          [l.de, l.a].forEach(function (k) { if (!before.has(k) && !br.nodes.has(k)) dn.nodes.add(k); });
        });
      }
      // Un lien qui part d'un nœud cassé est cassé aussi.
      links.forEach(function (l) { if (br.nodes.has(l.de) && !dn.links.has(l)) { br.links.add(l); } });
      br.links.forEach(function (l) { dn.links.delete(l); });
      return { br: br, dn: dn };
    }

    function apply() {
      var focus = st.sel ? chainOf(st.sel) : null;
      var cur = st.step >= 0 ? steps[st.step] : null;
      var pz = st.panne ? panneState(st.panne) : null;
      var stepNodes = {};
      if (cur != null) links.forEach(function (l) {
        if (!visible(l)) return;
        var cls = l.etape < cur ? 'past' : l.etape === cur ? 'cur' : 'ghost';
        [l.de, l.a].forEach(function (k) {
          var rank = { ghost: 0, past: 1, cur: 2 };
          if (!stepNodes[k] || rank[cls] > rank[stepNodes[k]]) stepNodes[k] = cls;
        });
      });
      order.forEach(function (k) {
        var e = els[k], c = e.classList;
        ['is-sel', 'is-dim', 'is-ghost', 'is-cur', 'is-past', 'is-broken', 'is-down'].forEach(function (x) { c.remove(x); });
        if (st.sel === k) c.add('is-sel');
        e.setAttribute('aria-pressed', String(st.sel === k));
        if (pz && pz.br.nodes.has(k)) c.add('is-broken');
        else if (pz && pz.dn.nodes.has(k)) c.add('is-down');
        else if (cur != null) c.add('is-' + (stepNodes[k] || 'ghost'));
        if (focus && !focus.nodes.has(k)) c.add('is-dim');
      });
      links.forEach(function (l) {
        var cls = [];
        if (!visible(l)) cls.push('is-off');
        else if (pz && pz.br.links.has(l)) cls.push('is-broken');
        else if (pz && pz.dn.links.has(l)) cls.push('is-down');
        else if (cur != null) cls.push(l.etape < cur ? 'is-past' : l.etape === cur ? 'is-cur' : 'is-ghost');
        if (focus && cls.indexOf('is-off') < 0) cls.push(focus.links.has(l) ? 'is-hi' : 'is-dim');
        l.path.setAttribute('class', 'ch-edge ' + cls.join(' '));
        var mk = cls.indexOf('is-broken') >= 0 ? 'broken' : cls.indexOf('is-down') >= 0 ? 'down' : l.type;
        l.path.setAttribute('marker-end', 'url(#' + id + '-m-' + mk + ')');
        var full = st.labels === 'toutes' || cls.indexOf('is-hi') >= 0 || cls.indexOf('is-cur') >= 0 || cls.indexOf('is-broken') >= 0;
        l.pill.className = 'ch-pill ' + cls.join(' ') + (full ? '' : ' is-short');
        l.pill.title = l.label;
      });
      // Lecteur
      var n = steps.length;
      count.textContent = st.step >= 0 ? 'Étape ' + (st.step + 1) + ' / ' + n : n + ' étapes';
      prog.style.width = (st.step >= 0 ? ((st.step + 1) / n) * 100 : 0) + '%';
      bPrev.disabled = st.step <= 0;
      bNext.disabled = st.step >= n - 1;
      bStop.disabled = st.step < 0;
      narr.innerHTML = '';
      if (cur == null) {
        narr.appendChild(h('span', { class: 'ch-narr-line', text: 'Appuie sur Lecture ou Suiv. pour dérouler la chaîne dans l\'ordre réel des événements. Clique un nœud pour isoler ce qui l\'alimente et ce qu\'il déclenche.' }));
      } else {
        links.filter(function (l) { return l.etape === cur; }).forEach(function (l) {
          narr.appendChild(h('div', { class: 'ch-narr-line' }, [
            h('b', { text: nodes[l.de].titre + ' → ' + nodes[l.a].titre }), ' (' + LINK_LABEL[l.type] + ') : ',
            l.recit || l.label
          ]));
        });
      }
    }

    function select(k) {
      st.sel = k;
      apply(); layoutPills();
      showDetail(k);
    }
    function go(i) {
      st.step = Math.max(-1, Math.min(steps.length - 1, i));
      apply(); layoutPills();
      if (st.step >= 0) {
        // Ramène l'étape courante dans la zone visible sur petit écran.
        var l = links.filter(function (x) { return x.etape === steps[st.step]; })[0];
        if (l) {
          var a = els[l.de].parentNode.offsetLeft, b = els[l.a].parentNode.offsetLeft, w = board.clientWidth;
          var mid = (a + b) / 2 + 100;
          if (mid < board.scrollLeft + 40 || mid > board.scrollLeft + w - 40) board.scrollTo({ left: Math.max(0, mid - w / 2), behavior: 'smooth' });
        }
      }
    }
    function startPlay() {
      if (st.step >= steps.length - 1) go(-1);
      bPlay.textContent = '❚❚ Pause';
      go(st.step + 1);
      st.playing = setInterval(function () {
        if (st.step >= steps.length - 1) { stopPlay(); return; }
        go(st.step + 1);
      }, 2600);
    }
    function stopPlay() {
      if (st.playing) clearInterval(st.playing);
      st.playing = null;
      bPlay.textContent = '▶ Lecture';
    }
    function setPanne(pid) {
      st.panne = pannes.filter(function (p) { return p.id === pid; })[0] || null;
      if (panneSel.value !== (pid || '')) panneSel.value = pid || '';
      apply(); layoutPills();
      pannePanel.innerHTML = '';
      pannePanel.hidden = !st.panne;
      if (!st.panne) return;
      var p = st.panne;
      reveal(p);
      pannePanel.appendChild(h('h3', {}, [h('span', { class: 'ch-tag', style: 'color:var(--ch-broken)', text: 'panne' }), p.titre]));
      pannePanel.appendChild(h('p', { class: 'ch-hint', text: 'En rouge : ce qui casse. En gris barré : ce qui ne se produit plus ensuite.' }));
      pannePanel.appendChild(h('h4', { text: 'Symptôme' }));
      pannePanel.appendChild(h('div', { class: 'ch-sym', text: p.symptome }));
      if (p.diagnostic) {
        pannePanel.appendChild(h('h4', { text: 'Commande de diagnostic' }));
        pannePanel.appendChild(h('pre', { text: p.diagnostic }));
        optsList(pannePanel, p.diagnostic_options);
      }
      if (p.explication) {
        pannePanel.appendChild(h('h4', { text: 'Explication' }));
        pannePanel.appendChild(h('p', { text: p.explication }));
      }
    }
    function reveal(p) {
      // Fait défiler la planche jusqu'au premier élément cassé (utile sur mobile).
      var r = parseRefs(p.casse), k = null;
      r.nodes.forEach(function (x) { if (!k) k = x; });
      if (!k) r.links.forEach(function (l) { if (!k) k = l.a; });
      if (!k || !els[k]) return;
      var x = els[k].parentNode.offsetLeft, w = board.clientWidth;
      if (x < board.scrollLeft || x + 200 > board.scrollLeft + w) board.scrollTo({ left: Math.max(0, x - 40), behavior: 'auto' });
    }
    function optsList(parent, opts) {
      if (!opts || !opts.length) return;
      parent.appendChild(h('ul', { class: 'ch-opts' }, opts.map(function (o) {
        return h('li', {}, [h('code', { text: o.o }), ' : ' + o.d]);
      })));
    }
    function showDetail(k) {
      detail.innerHTML = '';
      if (!k) {
        detail.appendChild(h('h3', { text: data.titre || 'Chaîne' }));
        if (data.resume) detail.appendChild(h('p', { text: data.resume }));
        detail.appendChild(h('p', { class: 'ch-hint', text: 'Clique un nœud pour voir ses détails, la commande qui permet de l\'observer et les liens qui y entrent ou en sortent.' }));
        return;
      }
      var n = nodes[k];
      detail.appendChild(h('h3', {}, [h('span', { class: 'ch-tag', style: 'color:var(--ch-' + n.type + ')', text: NODE_TYPES[n.type] || n.type }), n.titre]));
      if (n.sous) detail.appendChild(h('p', { class: 'ch-hint', text: n.sous }));
      if (n.lignes && n.lignes.length) {
        var dl = h('dl');
        n.lignes.forEach(function (r) { dl.appendChild(h('dt', { text: r.k || '' })); dl.appendChild(h('dd', { text: r.v })); });
        detail.appendChild(dl);
      }
      if (n.voir) {
        detail.appendChild(h('h4', { text: 'Voir ce nœud' }));
        detail.appendChild(h('pre', { text: n.voir }));
        optsList(detail, n.voir_options);
      }
      function linkList(title, arr, other) {
        if (!arr.length) return;
        detail.appendChild(h('h4', { text: title }));
        detail.appendChild(h('ul', { class: 'ch-links' }, arr.map(function (l) {
          var o = l[other];
          return h('li', {}, [h('span', { class: 'n', text: '#' + l.etape }), swatch(l.type),
            h('span', {}, [h('button', { type: 'button', text: nodes[o].titre, onclick: function (e) { e.stopPropagation(); select(o); els[o].focus({ preventScroll: false }); } }), ' : ' + l.label])]);
        })));
      }
      var sorted = links.slice().sort(function (a, b) { return a.etape - b.etape; });
      linkList('Ce qui y entre', sorted.filter(function (l) { return l.a === k; }), 'de');
      linkList('Ce qui en sort', sorted.filter(function (l) { return l.de === k; }), 'a');
    }

    /* ---------- Dessin des traits ---------- */
    function rel(e) {
      var r = e.getBoundingClientRect(), c = canvas.getBoundingClientRect();
      return { l: r.left - c.left, t: r.top - c.top, r: r.right - c.left, b: r.bottom - c.top, w: r.width, h: r.height };
    }
    function draw() { edges();
      if (!root.isConnected || !canvas.offsetWidth) return;
      var R = {};
      order.forEach(function (k) { if (els[k]) R[k] = rel(els[k]); });
      // Côté d'attache de chaque bout
      var ports = {};
      function port(k, side, l, end) { var key = k + '|' + side; (ports[key] = ports[key] || []).push({ l: l, end: end }); }
      links.forEach(function (l) {
        var ca = colIdx[nodes[l.de].col], cb = colIdx[nodes[l.a].col];
        if (ca < cb) { l.sa = 'r'; l.sb = 'l'; }
        else if (ca > cb) { l.sa = 'l'; l.sb = 'r'; }
        else { l.sa = 'r'; l.sb = 'r'; }
        port(l.de, l.sa, l, 'a'); port(l.a, l.sb, l, 'b');
      });
      // Répartit les points d'attache sur la hauteur, triés selon la hauteur de l'autre bout
      Object.keys(ports).forEach(function (key) {
        var k = key.split('|')[0], r = R[k], arr = ports[key];
        arr.sort(function (p, q) {
          var po = R[p.end === 'a' ? p.l.a : p.l.de], qo = R[q.end === 'a' ? q.l.a : q.l.de];
          return (po.t + po.h / 2) - (qo.t + qo.h / 2) || p.l.etape - q.l.etape;
        });
        var top = r.t + Math.min(18, r.h / 3), span = Math.max(0, Math.min(r.h - 36, arr.length * 16));
        var start = top + Math.max(0, (Math.min(r.h, 120) - 36 - span) / 2);
        arr.forEach(function (p, i) {
          var y = arr.length === 1 ? r.t + Math.min(r.h / 2, 34) : start + (span * i) / (arr.length - 1);
          p.l[p.end === 'a' ? 'ya' : 'yb'] = y;
        });
      });
      links.forEach(function (l) {
        var A = R[l.de], B = R[l.a];
        var x1 = l.sa === 'r' ? A.r : A.l, x2 = l.sb === 'r' ? B.r : B.l, y1 = l.ya, y2 = l.yb, d, mx, my;
        var ca = colIdx[nodes[l.de].col], cb = colIdx[nodes[l.a].col];
        if (l.sa === l.sb) {
          var bulge = 34 + Math.min(40, Math.abs(y2 - y1) * 0.12);
          d = 'M' + x1 + ' ' + y1 + ' C' + (x1 + bulge) + ' ' + y1 + ' ' + (x2 + bulge) + ' ' + y2 + ' ' + (x2 + 3) + ' ' + y2;
          mx = x1 + bulge * 0.75; my = (y1 + y2) / 2;
        } else {
          var dir = x2 >= x1 ? 1 : -1, dx = Math.max(40, Math.abs(x2 - x1) * 0.45) * dir;
          var ex = x2 - 3 * dir;
          d = 'M' + x1 + ' ' + y1 + ' C' + (x1 + dx) + ' ' + y1 + ' ' + (ex - dx) + ' ' + y2 + ' ' + ex + ' ' + y2;
          // Étiquette dans la gouttière qui suit la source : jamais posée sur un nœud.
          var tx = x1 + dir * Math.min(38, Math.abs(ex - x1) / 2), lo = 0, hi = 1, tt = 0.5;
          for (var it = 0; it < 22; it++) {
            tt = (lo + hi) / 2;
            var bx = bez(x1, x1 + dx, ex - dx, ex, tt);
            if ((bx - tx) * dir < 0) lo = tt; else hi = tt;
          }
          mx = tx; my = bez(y1, y1, y2, y2, tt);
          // Une courbe qui passe sous une carte (autre que ses deux bouts) est remplacée par un
          // tracé orthogonal : gouttière après la source, traversée à une hauteur libre dans
          // toutes les colonnes intermédiaires, gouttière avant la cible.
          if (courbeCroise(R, l, x1, dx, ex, y1, y2)) {
            var o = contourne(R, l, ca, cb, x1, ex, y1, y2, dir);
            if (o) { d = o.d; mx = o.mx; my = o.my; }
          }
        }
        l.anchor = (l.sa === l.sb || x2 >= x1) ? 1 : -1;
        l.path.setAttribute('d', d);
        l.mx = mx; l.my = my;
      });
      layoutPills();
    }
    function dedans(x, y, r, m) { return x > r.l + m && x < r.r - m && y > r.t + m && y < r.b - m; }
    function courbeCroise(R, l, x1, dx, ex, y1, y2) {
      for (var i = 1; i < 80; i++) {
        var t = i / 80, x = bez(x1, x1 + dx, ex - dx, ex, t), y = bez(y1, y1, y2, y2, t);
        for (var k in R) if (k !== l.de && k !== l.a && dedans(x, y, R[k], -4)) return true; // halo de 4 px : une courbe qui frôle une carte est aussi déviée
      }
      return false;
    }
    function contourne(R, l, ca, cb, x1, ex, y1, y2, dir) {
      var C = colEls.map(rel);
      // Hauteur libre dans la colonne ci : hors de toute carte, à 8 px près.
      var tetes = colEls.map(function (e) { var hd = e.querySelector('.ch-colhead'); return hd ? rel(hd).b : C[0].t; });
      var libre = function (ci, y) {
        if (y < tetes[ci] + 8) return false; // jamais sur le titre d'une colonne
        return order.every(function (k) { return colIdx[nodes[k].col] !== ci || !R[k] || y <= R[k].t - 8 || y >= R[k].b + 8; });
      };
      // Milieu de l'espace entre la colonne ci et sa voisine, dans le sens donné.
      var gutter = function (ci, sens) {
        var a = C[ci], b = C[ci + sens];
        if (!b) return sens > 0 ? a.r + 14 : a.l - 14;
        return sens > 0 ? (a.r + b.l) / 2 : (b.r + a.l) / 2;
      };
      var gA = gutter(ca, dir), gB = gutter(cb, -dir), inter = [];
      for (var ci = ca + dir; ci !== cb; ci += dir) inter.push(ci);
      var cand = [y1, y2];
      inter.forEach(function (ci) {
        order.forEach(function (k) { if (colIdx[nodes[k].col] === ci && R[k]) cand.push(R[k].t - 14, R[k].b + 14); });
      });
      var best = null;
      cand.forEach(function (y) {
        if (y < 4 || !inter.every(function (ci) { return libre(ci, y); })) return;
        var cout = Math.abs(y - y1) + Math.abs(y - y2);
        if (best === null || cout < best.c) best = { y: y, c: cout };
      });
      if (!best) return null; // aucune hauteur libre : la courbe d'origine est gardée
      var yc = best.y, pts = [[x1, y1], [gA, y1], [gA, yc], [gB, yc], [gB, y2], [ex, y2]], p2 = [pts[0]];
      // Sommets confondus ou alignés retirés.
      for (var i = 1; i < pts.length; i++) {
        var q = pts[i], pr = p2[p2.length - 1];
        if (Math.abs(q[0] - pr[0]) < 0.5 && Math.abs(q[1] - pr[1]) < 0.5) continue;
        if (p2.length >= 2) {
          var pp = p2[p2.length - 2];
          if ((Math.abs(pp[0] - pr[0]) < 0.5 && Math.abs(pr[0] - q[0]) < 0.5) || (Math.abs(pp[1] - pr[1]) < 0.5 && Math.abs(pr[1] - q[1]) < 0.5)) { p2[p2.length - 1] = q; continue; }
        }
        p2.push(q);
      }
      // Coins arrondis (rayon 10 px au plus).
      var d = 'M' + p2[0][0] + ' ' + p2[0][1];
      for (var j = 1; j < p2.length - 1; j++) {
        var P = p2[j], a = p2[j - 1], b = p2[j + 1];
        var la = Math.hypot(P[0] - a[0], P[1] - a[1]), lb = Math.hypot(b[0] - P[0], b[1] - P[1]), r = Math.min(10, la / 2, lb / 2);
        d += ' L' + (P[0] + (a[0] - P[0]) * r / la) + ' ' + (P[1] + (a[1] - P[1]) * r / la) +
             ' Q' + P[0] + ' ' + P[1] + ' ' + (P[0] + (b[0] - P[0]) * r / lb) + ' ' + (P[1] + (b[1] - P[1]) * r / lb);
      }
      d += ' L' + p2[p2.length - 1][0] + ' ' + p2[p2.length - 1][1];
      return { d: d, mx: x1 + dir * Math.min(38, Math.abs(gA - x1) / 2), my: y1 };
    }
    function bez(a, b, c, d, t) { var u = 1 - t; return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d; }
    function layoutPills() {
      // Place les étiquettes puis écarte celles qui se chevauchent.
      var vis = links.filter(function (l) { return l.mx != null && visible(l); });
      vis.forEach(function (l) { l.pill.style.top = l.my + 'px'; l.pill.style.left = '0px'; });
      var boxes = vis.map(function (l) {
        var w = l.pill.offsetWidth;
        return { l: l, w: w, h: l.pill.offsetHeight, x: l.mx + l.anchor * (w / 2 - 11), y: l.my };
      });
      boxes.sort(function (a, b) { return a.y - b.y; });
      for (var pass = 0; pass < 4; pass++) {
        for (var i = 0; i < boxes.length; i++) for (var j = 0; j < i; j++) {
          var a = boxes[i], b = boxes[j];
          if (Math.abs(a.x - b.x) < (a.w + b.w) / 2 + 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + 2) {
            a.y = b.y + (a.h + b.h) / 2 + 3;
          }
        }
      }
      boxes.forEach(function (b) { b.l.pill.style.top = b.y + 'px'; b.l.pill.style.left = b.x + 'px'; });
    }

    /* ---------- Clavier ---------- */
    function onKey(e) {
      if (e.key === 'Escape') {
        if (st.sel || st.panne || st.step >= 0) { e.preventDefault(); stopPlay(); st.step = -1; setPanne(null); select(null); }
        return;
      }
      var t = e.target;
      if (t.tagName === 'SELECT' || t.tagName === 'INPUT') return;
      if (e.key === 'ArrowRight' && (t.closest('.ch-player') || t.closest('.ch-board') || t.classList.contains('ch-node'))) { e.preventDefault(); stopPlay(); go(st.step + 1); }
      if (e.key === 'ArrowLeft' && (t.closest('.ch-player') || t.closest('.ch-board') || t.classList.contains('ch-node'))) { e.preventDefault(); stopPlay(); go(st.step - 1); }
    }
    root.addEventListener('keydown', onKey);

    var ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(function () { draw(); }) : null;
    if (ro) ro.observe(canvas);
    window.addEventListener('resize', draw);
    window.addEventListener('beforeprint', draw);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(draw);
    if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', draw);

    apply(); showDetail(null); draw();
    requestAnimationFrame(draw);

    var api = {
      select: select, step: go, panne: setPanne, redraw: draw,
      destroy: function () {
        stopPlay();
        if (ro) ro.disconnect();
        window.removeEventListener('resize', draw);
        window.removeEventListener('beforeprint', draw);
        root.removeEventListener('keydown', onKey);
      }
    };
    root.__chain = api;
    return api;
  }

  function dataFor(el) {
    var sc = el.querySelector('script.chain-data');
    if (!sc) {
      var p = el.previousElementSibling;
      while (p && !(p.tagName === 'SCRIPT' && p.classList.contains('chain-data'))) {
        if (p.classList && p.classList.contains('chain-root')) { p = null; break; }
        p = p.previousElementSibling;
      }
      sc = p;
    }
    if (!sc) return null;
    try { return JSON.parse(sc.textContent); } catch (e) { console.error('chain.js : JSON invalide', e); return null; }
  }
  function init() {
    document.querySelectorAll('.chain-root').forEach(function (el) {
      if (el.__chain) return;
      var d = dataFor(el);
      if (d) render(el, d);
    });
  }
  window.SysChain = { render: render, init: init };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
