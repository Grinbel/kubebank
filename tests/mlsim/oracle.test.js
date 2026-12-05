'use strict';
/* Rejoue verification/oracle-mlops.json sans conteneur : le moteur recalcule chaque cas du
 * harnais, et chaque sonde que l'oracle a trouvée identique à scikit-learn 1.9.1 / SciPy
 * 1.18.1 doit le rester, à la même tolérance. Le fichier garde un résumé de chaque valeur de
 * scikit-learn (la valeur pour un scalaire ; longueur et sommes pour une liste) ; une liste
 * d'entiers (prédictions, groupes, plis) se compare exactement, une liste de réels par sa
 * somme et sa somme des carrés à la tolérance près. L'issue de chaque objectif d'exercice
 * recalculée par l'oracle doit rester celle du moteur.
 *
 * Régénérer le fichier (Docker et l'image du labo présents ; conteneur jetable, --rm) :
 *   python3 tools/oracle_ml.py
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('./oracle-harness.js');

const data = JSON.parse(fs.readFileSync(path.join(__dirname, '../../verification/oracle-mlops.json'), 'utf8'));
const cas = harness.cas([]);
const parId = new Map(cas.map((c) => [c.id, c]));

function aplatir(v) { return Array.isArray(v) ? v.flatMap(aplatir) : [v]; }
function tolerance(t, n) {
  if (typeof t === 'string') return null;   /* relative : comparée sur la valeur */
  return (t || 0) * Math.max(1, n);
}

test('oracle ML : zéro divergence, aucun calcul en erreur, environnement du labo', () => {
  const r = data.resume;
  assert.equal(r.divergences, 0);
  assert.equal(r.objectifs_divergents, 0);
  assert.deepEqual(r.en_erreur, []);
  assert.equal(data.environnement['scikit-learn'], '1.9.1');
  assert.ok(r.sondes >= 300 && r.objectifs >= 50, r.sondes + ' sondes, ' + r.objectifs + ' objectifs');
  for (const f of ['donnees', 'scaler', 'decoupage', 'metriques', 'arbre', 'foret', 'logistique', 'knn', 'validation', 'clustering', 'derive', 'exercice'])
    assert.ok(data.cas.some((c) => c.famille === f), 'famille absente : ' + f);
});

test('oracle ML : questions prediction, tient-sur, colonnes-max, sans-fuite et seuil des exercices rejoués', () => {
  const types = new Set(data.cas.flatMap((c) => (c.objectifs || []).map((o) => o.type)));
  for (const t of ['prediction', 'tient-sur', 'colonnes-max', 'sans-fuite', 'test-min', 'vc-min', 'bloque-max'])
    assert.ok(types.has(t), 'objectif jamais rejoué : ' + t);
  /* L01 « lundi » : la question prediction (14 bots sur 181 avec scikit-learn) n'est plus non rejouable. */
  assert.ok(!data.resume.exercices_non_rejouables.some((x) => x.includes('lundi-les-bots-ralentissent')));
  assert.ok(!data.resume.exercices_non_rejouables.some((x) => x.includes('seuil-proba')));
});

test('oracle ML : table de déploiement relancée dans les images du labo, sans écart', () => {
  assert.equal(data.resume.compatibilite_divergentes, 0);
  assert.equal(data.compatibilite.length, require('./helpers.js').ML.exercise.compatibilite.length);
  data.compatibilite.forEach((e) => assert.deepEqual(e.ecarts, [], e.entrainement + ' → ' + JSON.stringify(e.service)));
});

for (const c of data.cas) {
  const src = parId.get(c.id);
  if (!src) continue;   /* cas d'un module YAML : rejoué par tools/oracle_ml.py seulement */
  test('oracle ' + c.id, () => {
    for (const k of c.calculs) {
      const moteur = src.moteur[k.id];
      assert.ok(moteur, c.id + '/' + k.id + ' : calcul absent du harnais');
      for (const s of k.sondes) {
        const where = c.id + '/' + k.id + '/' + s.sonde, v = moteur[s.sonde], r = s.reel;
        assert.equal(s.verdict, 'identique', where);
        if (s.pres_frontiere !== undefined) continue;   /* logistique : prédictions hors frontière, vérifiées par l'oracle */
        if ('valeur' in r) {
          if (typeof r.valeur === 'number' && typeof v === 'number') {
            const tol = typeof s.tolerance === 'string' ? Math.abs(r.valeur) * Number(s.tolerance.slice(4)) : s.tolerance;
            assert.ok(Math.abs(v - r.valeur) <= tol + 1e-300, where + ' : ' + v + ' au lieu de ' + r.valeur);
          } else assert.deepEqual(v, r.valeur, where);
          continue;
        }
        const a = aplatir(v);
        assert.equal(a.length, r.n, where + ' : longueur');
        if (r.entiers) {
          assert.equal(a.reduce((x, y) => x + Number(y), 0), r.somme, where + ' : somme');
          assert.equal(a.reduce((x, y, i) => x + (i + 1) * (Number(y) + 2), 0), r.ponderee, where + ' : somme pondérée');
        } else {
          const tol = tolerance(s.tolerance, r.n);
          const somme = a.reduce((x, y) => x + y, 0), carres = a.reduce((x, y) => x + y * y, 0);
          assert.ok(Math.abs(somme - r.somme) <= tol + 1e-9 * Math.abs(r.somme), where + ' : somme ' + somme + ' au lieu de ' + r.somme);
          assert.ok(Math.abs(carres - r.carres) <= 2 * tol * Math.sqrt(r.carres * r.n) + tol * tol * r.n + 1e-9 * Math.abs(r.carres), where + ' : somme des carrés');
        }
      }
    }
    for (const o of c.objectifs) {
      const m = (src.objectifs || []).find((x) => x.id === o.id);
      assert.ok(m, c.id + '/' + o.id + ' : objectif absent');
      assert.equal(m.moteur, o.oracle, c.id + '/' + o.id + ' : le moteur ne rend plus l\'issue que scikit-learn donne');
    }
  });
}
