// qtpy6web.js (qtpy6.web) : une application qtpy6 dans le navigateur, sous un Pyodide où Qt 6 et sa liaison Python (PyQt6 pour
// Pyodide-Qt, PySide6 sinon) sont liés en WebAssembly.
//
//   const py = await preparer(conteneur, { indexURL, archives, roues, env, sur_ligne });
//   py.pyimport("mon_application").demarrer();
//
// `conteneur` est l'élément où Qt dessine, son « écran » : il doit AVOIR SA TAILLE au moment de l'appel (Qt la prend au
// démarrage ; un élément en display:none donne une fenêtre de 0 px, préférer visibility:hidden). `indexURL` : le dossier
// de Pyodide-Qt (pyodide.mjs, pyodide.asm.wasm, python_stdlib.zip ; à côté de la page ou sur un autre hôte avec CORS).
// `archives` : [{url, dossier}], des zip dépaquetés dans le système de fichiers de Pyodide et mis dans sys.path (le code
// de l'application, qtpy6, ses données, ses polices : qtpy6.web.assembler les construit). `roues` : des roues
// WebAssembly (.whl) chargées par URL, pour les extensions compilées (le lock de Pyodide-Qt est vide : ni loadPackage("nom")
// ni micropip) ; une adresse qui FINIT par .whl, sans requête « ?v=… » : Pyodide y lit le nom du paquet (uriToPackageData),
// et répond « No known package with name » sinon. `env` : des variables d'environnement (QT_API : la liaison, celle du Pyodide chargé par défaut). `sur_ligne` : reçoit chaque ligne du
// journal (print), qui va aussi dans window.journal (ce que lit qtpy6.web.sonde) et la console. `progres(fraction)` : reçoit
// l'avancement de 0 à 1, en phases (`avancement`) : les octets reçus de chaque fichier (une copie de la réponse est lue à côté :
// celle que Pyodide reçoit reste intacte, et le navigateur garde son cache de code compilé), le moteur, le dépaquetage et les
// roues, puis `module`, s'il est donné : le module de l'application, importé en rendant la main à la page entre deux de ses
// modules (qtpy6.web.importer), pour que l'avancement reste vivant ; `py.pyimport(module)` le trouve ensuite tout prêt. Le total
// attendu : `tailles` ({nom: octets décompressés}, que la page connaît), compté dès le départ ; un fichier hors de `tailles` pèse
// son Content-Length (juste s'il n'est pas compressé) une fois commencé. L'avancement ne recule jamais. `jumeaux` : les noms
// (dernier segment de l'adresse) d'autres fichiers servis aussi compressés à côté (NOM.br et NOM.gz), comme pyodide.asm.wasm
// et python_stdlib.zip de Pyodide-Qt (hebergement/telecharger.sh) : voir `en_jumeau`. `qt` : les modules Qt à la demande
// (« Network » pour PySide6.QtNetwork : DEMANDE de pyodide-qt.mjs) que `module` importe dès son chargement, téléchargés et
// chargés avant son import, pendant le dépaquetage. Sinon chacun se charge à son premier import par une suspension JSPI
// (run_sync), que Safari peut refuser au démarrage : l'import échoue, la page ne s'ouvre pas (iOS 27.0.1, 25/11/2026).
const t0 = performance.now();
export const journal = [];
let ecouter = () => {};

// L'avancement de `preparer`, en quatre phases qui se suivent : les octets (des fichiers de `tailles`), le moteur (sa
// compilation et le démarrage de Python, les octets reçus), les archives et les roues, le module de l'application (`module`).
// Chacune a sur le cercle une part à la mesure de sa durée à la visite précédente (localStorage, DUREES à défaut) et y
// avance de 1 − (1 − r)·e^(−t/τ) : r, sa fraction réelle quand elle en a une (octets reçus, modules importés sur ceux de la
// dernière fois), t le temps passé dans la phase, τ sa durée attendue (triplée quand r existe : c'est lui qui mène). Ainsi
// l'avancement ne s'arrête jamais tant que la page vit, ralentit quand une phase dure plus que prévu, et ne recule jamais
// (demande de l'utilisateur, 04/10/2026 : « ne jamais s'arrêter complètement si des choses avancent »). `progres` est
// appelé toutes les 100 ms et à chaque fraction réelle.
const PHASES = ["octets", "moteur", "archives", "module"], DUREES = { octets: 8, moteur: 3, archives: 1, module: 3 };
const MEMOIRE = "qtpy6web.avancement";
function avancement(progres) {
  let memoire = {};
  try { memoire = JSON.parse(localStorage.getItem(MEMOIRE)) || {}; } catch {}  // stockage refusé (navigation privée…)
  const attendu = PHASES.map(p => Math.max(0.2, memoire.durees?.[p] ?? DUREES[p]));
  const total = attendu.reduce((a, b) => a + b), parts = attendu.map(d => d / total);
  const durees = {}, reels = PHASES.map(() => null);
  let courante = 0, depart = performance.now(), haut = 0;
  const maj = () => {
    const t = (performance.now() - depart) / 1000, r = reels[courante];
    const dans = 1 - (1 - (r ?? 0)) * Math.exp(-t / (attendu[courante] * (r === null ? 1 : 3)));
    haut = Math.max(haut, parts.slice(0, courante).reduce((a, b) => a + b, 0) + parts[courante] * Math.min(1, dans));
    progres(haut);
  };
  const minuterie = setInterval(maj, 100);
  const debut = nom => {
    const i = PHASES.indexOf(nom);
    if (i <= courante) return;
    durees[PHASES[courante]] = (performance.now() - depart) / 1000;
    PHASES.slice(courante + 1, i).forEach(p => durees[p] = 0);  // une phase sautée : son temps est dans la précédente
    [courante, depart] = [i, performance.now()];
    maj();
  };
  return {
    debut,
    reel: (nom, r) => { const i = PHASES.indexOf(nom); if (i === courante) { reels[i] = Math.min(1, r); maj(); } },
    fin: modules => {
      debut("module");
      durees.module = (performance.now() - depart) / 1000;
      clearInterval(minuterie);
      progres(1);
      try { localStorage.setItem(MEMOIRE, JSON.stringify({ durees, modules })); } catch {}
    },
    modules: memoire.modules,
  };
}

// Le canevas de chaque fenêtre Qt (qt-window-canvas) est créé avec willReadFrequently : tenu en mémoire et non sur la carte
// graphique, il reçoit l'image que Qt-WASM envoie à chaque peinture (putImageData) en 1,5 ms au lieu de 8,3 à 1800 px
// (Intel HD, mesuré par SmartTeacher le 02/10/2026). Les autres canevas (pdf.js) restent accélérés. ?lecture=0 dans
// l'adresse rend le comportement d'origine, pour comparer.
if (new URLSearchParams(location.search).get("lecture") !== "0") {
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(type, attrs) {
    return getContext.call(this, type, type === "2d" && this.classList.contains("qt-window-canvas")
                                        ? { ...attrs, willReadFrequently: true } : attrs);
  };
}

export function print(m) {
  const l = `${((performance.now() - t0) / 1000).toFixed(2)}s ${m}`;
  journal.push(l); console.log(l); ecouter(l);
  noter(String(m));
}

// La boîte noire : ce que la page a vécu, gardé dans localStorage à chaque seconde, pour diagnostiquer après coup un gel
// qu'on n'a pu quitter qu'en rechargeant la page (demande de l'utilisateur, 06/11/2026 : « des gels réguliers sur les
// navigateurs des élèves […] serait-il possible d'avoir un log ou autre pour pouvoir diagnostiquer et débuguer ? »). Elle
// note les lignes du journal (print), les erreurs JS et promesses rejetées, l'onglet caché ou montré, le plein écran,
// la page sans main rendue plus de SEUIL_GEL (le fil de la page bloqué : l'intervalle n'a pas pu tourner), et la boucle de
// Qt arrêtée alors que la page tourne (`battement_qt`, qu'un QTimer de qtpy6.boite_noire appelle), avec l'état des
// suspensions de `boucles_qt`. La visite suivante de la même page la lit (`boite_noire_precedente`) : `fin` nul et
// `vivant` ancien disent une page tuée sans pagehide, un fil bloqué jusqu'au bout. L'application décide où l'envoyer.
const BOITE = "qtpy6.boite_noire:" + location.pathname, SEUIL_GEL = 3000, LIGNES = 400, LONGUEUR = 1000;
const boite = { debut: Date.now(), vivant: Date.now(), qt: null, fin: null, cachee: false, figee: false, memoire: null,
                wasm: null, agent: navigator.userAgent, lignes: [] };
let boite_avant = null, boite_ouverte = false;
// Le module Emscripten de Pyodide (posé par `preparer`) : son tas et sa pile C, relevés à chaque seconde et à la mort
// (`etat_wasm`). « memory access out of bounds » 20 min après l'ouverture ([L-77] SmartTeacher) ne se distingue sinon ni d'un
// tas à sa limite ni d'une pile qui fuit (W744 : 16 octets par tour de pompe, morte à 45-54 min).
let module_wasm = null;
const ko = x => Math.round(x / 1024);
export function etat_wasm(M = module_wasm) {  // exportée pour tests/boite_noire_harnais.mjs
  if (!M || !M.HEAP8) return null;
  const e = { tas: Math.round(M.HEAP8.length / 1048576) };
  try {
    const base = M._emscripten_stack_get_base(), bout = M._emscripten_stack_get_end(), sp = M.stackSave();
    Object.assign(e, { pile: ko(base - sp), taille: ko(base - bout), sp });
  } catch { /* fonctions de pile absentes de ce module */ }
  return e;
}
const texte_wasm = (e, max) => e ? `tas WebAssembly ${e.tas} Mo${max ? ` (au plus ${max.tas})` : ""}` +
  (e.taille ? `, pile C ${e.pile} Ko${max ? ` (au plus ${max.pile})` : ""} sur ${e.taille} Ko` : "") : "";
// Une valeur de rejet ou d'erreur, nommée : son type (Error, PyProxy, fonction, texte…), son texte, et le haut de sa pile
// quand elle en a une. `${e.reason}` seul ne disait ni quelle promesse ni quelle valeur ([L-80] SmartTeacher, Safari 27).
function decrire(v) {
  let type = v === null ? "null" : typeof v;
  try {
    if (type === "object" || type === "function") type = "$$flags" in v ? `PyProxy ${v.type}` : v.constructor?.name || type;  // $$flags : un PyProxy, pas un Event (type "error")
  } catch { /* proxy détruit */ }
  let texte;
  try { texte = typeof v === "function" ? `${v.name || "anonyme"} : ${String(v).slice(0, 160)}` : String(v); }
  catch (e) { texte = `illisible (${e})`; }
  let pile = "";
  try { pile = String(v?.stack || "").split("\n").filter(l => l.trim() && !texte.includes(l.trim())).slice(0, 6).join(" ← "); }
  catch { /* proxy détruit */ }
  return `[${type}] ${texte}${pile ? ` ; pile : ${pile}` : ""}`;
}
// Une ligne identique à la précédente ne s'ajoute pas : la dernière compte ses répétitions. Une erreur répétée à chaque tour
// de pompe (100 par seconde) chassait sinon en 4 s les 400 lignes, et avec elles la cause (B1, 4 boîtes du 06-09/11 : 400 fois
// « pompe : Cannot read properties of undefined », la cause de la mort de Pyodide perdue).
let derniere = null, repetitions = 0, depuis = "";
function noter(m) {
  const h = new Date().toLocaleTimeString("fr-FR");
  // Trop long, le message perd son MILIEU, pas sa fin : la cause d'une erreur suit souvent un long chemin (« <sujet>.etat.json :
  // Error: chemin refusé : … », 80 lignes coupées avant la cause dans les boîtes du 23/11/2026, W968 SmartTeacher).
  if (m.length > LONGUEUR) m = m.slice(0, LONGUEUR / 2) + " … " + m.slice(-LONGUEUR / 2);
  if (m === derniere && boite.lignes.length) {
    repetitions++;
    boite.lignes[boite.lignes.length - 1] = `${h} ${m} (×${repetitions} depuis ${depuis})`;
    return;
  }
  derniere = m; repetitions = 1; depuis = h;
  boite.lignes.push(`${h} ${m}`);
  if (boite.lignes.length > LIGNES) boite.lignes.splice(0, boite.lignes.length - LIGNES);
}
function sceller() {
  try { localStorage.setItem(BOITE, JSON.stringify(boite)); } catch { /* stockage plein ou refusé : la boîte reste en mémoire */ }
}
// Un onglet caché ou une page mise en cache (pagehide puis pageshow persisted, retour arrière) ralentit ou fige ses
// intervalles et les QTimer : ce n'est pas un gel. L'état caché est donc pris à l'ÉVÉNEMENT, pas au tic suivant (la page
// est souvent figée avant lui, et le tic du retour voyait un onglet resté « visible » : 50 des 90 alertes des boîtes du
// 06-09/11, jusqu'à 596 s, n'étaient que le temps passé ailleurs), et la boucle de Qt a SEUIL_GEL depuis le retour pour battre.
export function ouvrir_boite_noire() {
  if (boite_ouverte) return;
  boite_ouverte = true;
  try { boite_avant = JSON.parse(localStorage.getItem(BOITE)); } catch { boite_avant = null; }
  let tic = performance.now(), visible = document.visibilityState === "visible", qt_muet = false, retour = Date.now();
  const absente = () => { visible = false; };
  const revenue = () => { retour = Date.now(); };
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" ? revenue() : absente());
  window.addEventListener("pagehide", absente);
  window.addEventListener("pageshow", e => {
    if (!e.persisted) return;
    absente(); revenue(); boite.fin = null; boite.figee = false;  // revenue du cache
    boite.cachee = document.visibilityState !== "visible";
    noter("page reprise du cache du navigateur");
  });
  setInterval(() => {
    const t = performance.now(), ecart = t - tic, vu = document.visibilityState === "visible";
    tic = t;
    if (ecart > SEUIL_GEL && vu && visible)
      noter(`gel de la page : ${(ecart / 1000).toFixed(1)} s sans main rendue`);
    const muet = vu && visible && boite.qt !== null && Date.now() - Math.max(boite.qt, retour) > SEUIL_GEL;
    if (muet && !qt_muet) {
      const s = suspension;
      noter(`la boucle de Qt ne tourne plus depuis ${((Date.now() - boite.qt) / 1000).toFixed(1)} s (page vivante ; ` +
            `suspendu=${s.suspendu} promettant=${s.promettant} tache=${s.tache} suspensions=${s.suspensions} refus=${s.refus})` +
            (s.detruit ? ` ; mort en détruisant ${s.detruit} (garde des destructions différées)` : ""));
    } else if (!muet && qt_muet) noter("la boucle de Qt tourne de nouveau");
    qt_muet = muet; visible = vu;
    boite.vivant = Date.now();
    memoire();
    sceller();
  }, 1000);
  window.addEventListener("error", e => noter(`erreur JS : ${e.message} (${e.filename}:${e.lineno})`));
  window.addEventListener("unhandledrejection", e => noter(`promesse rejetée : ${decrire(e.reason)}`));
  // `cachee` scellé à l'événement : un onglet caché peut être figé puis libéré par le navigateur (Chrome, Edge, Android)
  // sans pagehide ; la visite suivante ne doit pas le lire comme une page tuée (B4, 3 boîtes du 06-09/11/2026 : Qt battait
  // jusqu'à la dernière seconde, morte 0 à 40 s après « onglet caché »).
  document.addEventListener("visibilitychange", () => {
    boite.cachee = document.visibilityState !== "visible";
    noter(`onglet ${boite.cachee ? "caché" : "montré"}`);
    sceller();
  });
  // De quoi déboguer plus finement (demande de l'utilisateur, 10/11/2026) : la page figée puis libérée par le navigateur
  // (Page Lifecycle, Chrome/Edge/Android : « freeze », « resume », `wasDiscarded` au rechargement qui suit) prouve ce que
  // `cachee` ne fait que déduire ; le réseau perdu explique un envoi raté ; une tâche longue (Chrome/Edge) date un gel ; la
  // mémoire (Chrome/Edge) dit une page tuée faute de place.
  if (document.wasDiscarded) noter("page rechargée après avoir été libérée par le navigateur (wasDiscarded)");
  document.addEventListener("freeze", () => { boite.figee = true; noter("page figée par le navigateur"); sceller(); });
  document.addEventListener("resume", () => { boite.figee = false; noter("page reprise par le navigateur"); sceller(); });
  window.addEventListener("offline", () => noter("réseau perdu"));
  window.addEventListener("online", () => noter("réseau revenu"));
  try {
    new PerformanceObserver(l => { for (const e of l.getEntries()) if (e.duration > 1000)
      noter(`tâche longue : ${(e.duration / 1000).toFixed(1)} s`); }).observe({ type: "longtask", buffered: true });
  } catch { /* Firefox, Safari : pas de longtask */ }
  const memoire = () => {
    const w = etat_wasm();
    if (w) boite.wasm = { ...w, max: { tas: Math.max(w.tas, boite.wasm?.max.tas ?? 0), pile: Math.max(w.pile ?? 0, boite.wasm?.max.pile ?? 0) } };
    const m = performance.memory;
    if (!m) return;
    const mo = x => Math.round(x / 1048576);
    boite.memoire = { utilisee: mo(m.usedJSHeapSize), max: Math.max(mo(m.usedJSHeapSize), boite.memoire?.max ?? 0),
                      limite: mo(m.jsHeapSizeLimit) };
  };
  memoire();
  if (navigator.onLine === false) noter("page ouverte sans réseau");
  document.addEventListener("fullscreenchange", () => noter(document.fullscreenElement ? "plein écran" : "plein écran quitté"));
  window.addEventListener("blur", () => noter("page sans le focus"));
  window.addEventListener("focus", () => noter("page avec le focus"));
  window.addEventListener("pagehide", () => { boite.fin = Date.now(); noter("page quittée"); sceller(); });
  // ce que qtpy6.boite_noire appelle. Une ligne de l'application est scellée aussitôt : rare (un geste de l'élève, un
  // refus du stockage), elle précède souvent le travail qui bloque le fil et tue la page avant le tic suivant ([L-79]
  // SmartTeacher : morte 2 s après « feuille 1 : soumise », trois fois, sans rien de noté entre les deux).
  window.qtpy6BoiteNoire = { battement_qt, precedente: boite_noire_precedente, noter: m => { noter(String(m)); sceller(); } };
}

// Un battement de la boucle de Qt (un QTimer de qtpy6.boite_noire) : la boîte sait que Qt tourne encore.
export function battement_qt() { boite.qt = Date.now(); }

// La boîte de la visite précédente de cette page, en texte (null s'il n'y en a pas) : en tête, si la page a été quittée
// proprement (pagehide), fermée ou libérée pendant qu'elle était cachée, ou tuée, fil bloqué, et la dernière seconde où
// elle vivait.
export function boite_noire_precedente() {
  const b = boite_avant;
  if (!b || !Array.isArray(b.lignes)) return null;
  const h = t => t ? new Date(t).toLocaleString("fr-FR") : "?";
  return [`visite du ${h(b.debut)}, dernier signe de vie ${h(b.vivant)}, ` +
          (b.fin ? `page quittée ${h(b.fin)}`
                 : b.figee ? "page figée puis libérée par le navigateur (pas un gel)"
                 : b.cachee ? "page fermée ou libérée par le navigateur pendant qu'elle était cachée (pas un gel)"
                 : "page tuée sans être quittée (fil bloqué, onglet fermé de force ou plantage)"),
          `dernier battement de Qt : ${h(b.qt)}`, `navigateur : ${b.agent}`,
          ...(b.memoire ? [`mémoire JS : ${b.memoire.utilisee} Mo (au plus ${b.memoire.max}) sur ${b.memoire.limite} Mo`] : []),
          ...(b.wasm ? [`dernier relevé : ${texte_wasm(b.wasm, b.wasm.max)}`] : []),
          "", ...b.lignes].join("\n");
}

function telecharger(url) {
  return fetch(url).then(r => { if (!r.ok) throw new Error(`${url} : ${r.status}`); return r.arrayBuffer(); });
}

// Un fichier dont l'hôte sert des jumeaux compressés (NOM.br, NOM.gz) : le meilleur que le navigateur sait décompresser est
// demandé d'abord, décompressé dans la page en flux (DecompressionStream, qui ne retarde pas la compilation en flux du moteur).
// GitHub Pages ne compresse qu'en gzip, et pas tous les types (ni les .zip ni le JSON) : 11,3 Mo du moteur, 8,0 en Brotli, soit
// 0,5 s de moins à 50 Mbit/s (mesuré le 02/10/2026 sous Firefox). Brotli si le navigateur l'a (Firefox 155 ; pas Chromium 153,
// mesuré en ligne le 04/10/2026 : il téléchargeait 30 Mo au lieu de 13, dont la bibliothèque standard écrite sans compression
// pour Brotli, 9,8 Mo) ; sinon gzip, que tous ont. Rend undefined, d'où la demande du fichier lui-même, sans jumeau (en
// développement). Une réponse marquée DECOMPRESSE vient du service worker de la page (sw.js, `service_worker`), qui la range
// décompressée : la décompresser à chaque ouverture coûterait 0,15 à 0,3 s de calcul.
export const DECOMPRESSE = "X-Qtpy6-Decompresse";
const JUMEAU = [[".br", "brotli"], [".gz", "gzip"]].find(([, format]) => {
  try { new DecompressionStream(format); return true; } catch { return false; } });
async function en_jumeau(fetch_origine, adresse) {
  if (!JUMEAU) return;
  const [extension, format] = JUMEAU, jumeau = new URL(adresse);
  jumeau.pathname += extension;
  const reponse = await fetch_origine(jumeau).catch(() => undefined);
  if (!reponse?.ok) return;
  if (reponse.headers.has(DECOMPRESSE)) return reponse;
  return new Response(reponse.body.pipeThrough(new DecompressionStream(format)),  // application/wasm : compileStreaming l'exige
    { headers: { "Content-Type": adresse.pathname.endsWith(".wasm") ? "application/wasm" : "application/octet-stream" } });
}

// Le service worker de la page (js/sw.js, que qtpy6.web.construire.deposer met À CÔTÉ de la page : il ne contrôle que son
// dossier et ce qui est en dessous) : la visite suivante a, sans aucune requête, ce que la page lui a confié.
//   const garder = service_worker("./sw.js?v=…", { cache: "mon_appli", pyodide: "./pyodide-qt/" });
//   … une fois la page prête : garder(url => …)   (les adresses chargées, performance, que ce filtre retient)
// `cache` : le nom de l'application, début du nom de ses caches (ses autres caches, « NOM?… », sont effacés à l'activation, quand
// plus aucune page ne se sert de la version précédente, jamais en plein chargement : changer
// la requête du script, ?v=… à chaque déploiement, repart sur un cache neuf). `pyodide` : le Pyodide des workers
// (Travailleur), dont sw.js sert aux workers neufs les fichiers bruts depuis l'entrée de leur jumeau. Enregistré sur un
// navigateur qui n'en a pas (ou un contexte non sûr, http hors 127.0.0.1) : rien, et `garder` ne fait rien.
// `isoler` : la page isolée (crossOriginIsolated, SharedArrayBuffer) par les en-têtes que sw.js ajoute. Une page déjà
// chargée ne change pas d'en-têtes : à la première visite, elle se recharge UNE fois, une fois sw.js actif (sessionStorage
// garde contre la boucle si l'isolation échoue malgré tout : erreur signalée, la page continue non isolée).
// Une page qui se recharge d'elle-même le fait UNE fois par cause et par marque : une seule garde pour toute la page
// (sessionStorage « qtpy6-rechargement », {cause: marque}), pour que deux causes qui s'enchaînent ne rechargent jamais sans
// fin. Chaque cause efface SA marque quand elle n'a plus lieu d'être (`oublier_rechargement`) : « isoler » une fois la page
// isolée, « import » une fois Pyodide chargé ; une cause dont la marque change d'elle-même (la révision d'un sujet) ne
// l'efface jamais. Rend true si la page se recharge ; false si cette cause l'a déjà fait pour cette marque, ou si
// sessionStorage manque (navigation privée, accès refusé) : sans garde, pas de rechargement, l'appelant dit la cause
// (SmartTeacher [SE-33] et [SE-32], W1707 et W1706, 23/12/2026).
const RECHARGEMENTS = "qtpy6-rechargement";
function rechargements(changer) {
  try {
    const t = JSON.parse(sessionStorage.getItem(RECHARGEMENTS) || "{}"), r = changer(t);
    sessionStorage.setItem(RECHARGEMENTS, JSON.stringify(t));
    return r;
  } catch { return false; }
}
export function recharger_une_fois(cause, marque = "1") {
  marque = String(marque);
  const recharger = rechargements(t => t[cause] !== marque && (t[cause] = marque, true));
  if (recharger) location.reload();
  return recharger;
}
// Ce que `recharger_une_fois(cause, marque)` ferait, sans rien marquer ni recharger : de quoi ne rien défaire (caches vidés)
// avant un rechargement que la garde refusera (déjà fait pour cette marque, ou sessionStorage indisponible).
export function rechargerait(cause, marque = "1") {
  marque = String(marque);
  return rechargements(t => t[cause] !== marque);
}
export function oublier_rechargement(cause) {
  rechargements(t => { delete t[cause]; });
}

export function service_worker(script, { cache = "qtpy6", pyodide, isoler = false, erreur = console.error } = {}) {
  const sw = navigator.serviceWorker;
  if (!sw) return () => {};
  const url = new URL(script, location.href);
  url.searchParams.set("cache", cache);
  if (pyodide) url.searchParams.set("p", new URL(pyodide, location.href).href);
  if (isoler) url.searchParams.set("isoler", "1");
  // la promesse de register() se résout une fois la version neuve en « installing » (ou sans elle, script inchangé) :
  // garder l'attend, sinon, à une mise à jour, sw.ready (résolu par l'ancienne) lui ferait remplir le cache de l'ancienne
  const inscrit = sw.register(url);
  inscrit.catch(erreur);
  if (isoler) {
    if (self.crossOriginIsolated) oublier_rechargement("isoler");
    else sw.ready.then(() => {
      if (!recharger_une_fois("isoler")) erreur("qtpy6 : page non isolée (déjà rechargée, ou sessionStorage indisponible)");
    }).catch(erreur);
  }
  return (filtre = () => true) => {
    // la page elle-même aussi (sans sa requête, la même pour toutes) : réseau coupé, sw.js la sert de ce cache, avec les
    // fichiers de SA version (une page plus neuve n'y entre jamais : chaque version range dans le sien)
    const urls = [location.origin + location.pathname, ...performance.getEntriesByType("resource").map(r => r.name).filter(filtre)];
    // à la version qui s'installe ou attend (sw.js : elle n'évince plus l'active) : c'est son cache que la visite suivante lira
    inscrit.then(r => (r.installing || r.waiting || r.active)?.postMessage(urls)).catch(erreur);
  };
}

// Une demande que le réseau refuse (« Failed to fetch » : connexion coupée, Wi-Fi qui change) se refait après ces délais
// (ms) : une coupure passagère ne tue plus le chargement. Seul le refus du réseau (TypeError, par la norme de fetch) se
// refait : ni un refus de l'hôte (404, 500), ni une demande annulée (AbortError, TimeoutError d'un signal expiré).
export const NOUVEAUX_ESSAIS = [1000, 3000];
async function avec_essais(demander) {
  for (const delai of NOUVEAUX_ESSAIS) {
    try { return await demander(); } catch (e) {
      if (!(e instanceof TypeError)) throw e;
      noter(`téléchargement refusé (${e?.message ?? e}) : nouvel essai dans ${delai / 1000} s`);
      await new Promise(r => setTimeout(r, delai));
    }
  }
  return demander();
}

// Les octets reçus pendant `preparer` : chaque réponse de fetch lue en double (clone), son nom (dernier segment de l'adresse)
// pesé par `tailles` ; et ceux de `jumeaux` demandés par en_jumeau. Rend `prelancer(url)`, qui commence un téléchargement
// tout de suite et le garde pour la première demande de la même adresse, et `retablir()`, qui remet le fetch d'origine.
// `perdre(nom, raison)` est appelée quand un fichier de `vitaux` manque pour de bon (refusé après les nouveaux essais,
// réponse en erreur, coupure pendant la lecture) : Pyodide, lui, ne le dit pas (une bibliothèque standard manquante finit
// en « Fatal Python error: … No module named 'encodings' », et loadPyodide ne rend jamais la main).
function compter(tailles, jumeaux, signaler, vitaux = [], perdre = () => {}) {
  const fetch_origine = window.fetch;
  const fichiers = Object.fromEntries(Object.entries(tailles).map(([nom, total]) => [nom, { recu: 0, total }]));
  let haut = 0;
  const avancer = () => {
    const f = Object.values(fichiers);
    haut = Math.max(haut, f.reduce((s, x) => s + Math.min(x.recu, x.total), 0) / Math.max(1, f.reduce((s, x) => s + x.total, 0)));
    signaler(haut);
  };
  const obtenir = async (...args) => {
    const adresse = new URL(String(args[0]?.url ?? args[0]), location.href), nom = adresse.pathname.split("/").pop();
    const vital = vitaux.includes(nom);
    let reponse;
    try {
      reponse = await avec_essais(async () => jumeaux.includes(nom) && await en_jumeau(fetch_origine, adresse)
                                              || await fetch_origine(...args));
    } catch (e) {
      if (vital && e instanceof TypeError) perdre(nom, e.message);  // pas une annulation voulue
      throw e;
    }
    if (!reponse.ok && vital) perdre(nom, `réponse ${reponse.status}`);
    if (!reponse.ok || !reponse.body) return reponse;
    const fichier = fichiers[nom] = { recu: 0, total: tailles[nom] || +reponse.headers.get("Content-Length") || 1 };
    const lecteur = reponse.clone().body.getReader();
    (async () => {
      for (let r; !(r = await lecteur.read()).done;) { fichier.recu += r.value.byteLength; avancer(); }
      fichier.total = fichier.recu; avancer();
    })().catch(e => { if (vital) perdre(nom, `coupé pendant la lecture (${e?.message ?? e})`); });
    return reponse;
  };
  const prelances = new Map();
  window.fetch = (...args) => {
    const adresse = new URL(String(args[0]?.url ?? args[0]), location.href).href, reponse = prelances.get(adresse);
    prelances.delete(adresse);  // une seule fois : le corps d'une réponse ne se lit qu'une fois
    return reponse || obtenir(...args);
  };
  return {
    prelancer: url => { const p = obtenir(url); p.catch(() => {}); prelances.set(new URL(url, location.href).href, p); },
    retablir: () => { window.fetch = fetch_origine; },
  };
}

// La molette à la mesure du bureau. Qt-WASM fait d'un pixel du navigateur un angleDelta de 1 et d'une ligne 12 ; or un
// QScrollArea défile de 60 px pour 120 (un cran, 3 lignes de 20 px) : un pixel du navigateur n'en faisait qu'un demi, et un
// cran de Firefox (3 lignes) 18 px au lieu de 60. Chaque roulement sur le conteneur est donc rejoué sur la même cible
// (le canevas, dans l'ombre de Qt) en pixels doublés : le défilement suit le doigt sur le pavé tactile comme une page web,
// une ligne vaut 20 px comme sur le bureau. Un roulement en pages (rare) passe tel quel.
// Un roulement par image, pas un par événement : Firefox sous Wayland livre la molette haute résolution en centaines de
// petits wheel par seconde (658/s mesurés), Qt défilait et déplaçait son backing store pour chacun, le thread de la page
// saturait et la file atteignait 4,8 s — retard puis inertie après la molette lâchée (SmartTeacher W525, 10/11/2026,
// profil Gecko du professeur). Au plus un rejeu par image : le premier roulement après une image sans rejeu passe aussitôt,
// ceux qui le suivent avant l'image suivante (requestAnimationFrame) s'additionnent et sont rejoués en un seul événement à
// cette image, et ainsi de suite tant qu'il en vient ; un changement de cible ou de touches rejoue d'abord le cumul en
// cours. Un cran isolé remis lui aussi à l'image suivante, Qt ne le peignait qu'à celle d'après : deux images de retard au
// moins, une de plus qu'un défilement du navigateur (SmartTeacher [N-1], W1705, 23/12/2026).
function molette(conteneur) {
  const rejoues = new WeakSet();
  let cumul = null, occupe = false;  // occupe : un rejeu a eu lieu depuis la dernière image
  const envoyer = (cible, init) => {
    const copie = new WheelEvent("wheel", init);
    rejoues.add(copie);
    cible.dispatchEvent(copie);
  };
  const rejouer = () => {
    if (!cumul) return;
    const { cible, init } = cumul;
    cumul = null;
    envoyer(cible, init);
  };
  const image = () => {
    occupe = cumul !== null;
    rejouer();
    if (occupe) requestAnimationFrame(image);
  };
  addEventListener("wheel", e => {
    if (rejoues.has(e) || e.deltaMode === WheelEvent.DOM_DELTA_PAGE || !e.composedPath().includes(conteneur)) return;
    // Ctrl + molette (et le pincement du pavé tactile, que le navigateur envoie ainsi) : le zoom du navigateur, que Qt-WASM
    // suit (devicePixelRatio). Ni rejouée ni laissée à Qt, qui l'empêchait (preventDefault) : le zoom était impossible à la
    // molette sur le lecteur de SmartTeacher (remarque d'un professeur, 06/11/2026) ; Ctrl + plus / moins passait déjà.
    if (e.ctrlKey) { e.stopImmediatePropagation(); return; }
    const k = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 40 : 2;
    const cible = e.composedPath()[0], touches = `${e.shiftKey}${e.altKey}${e.metaKey}${e.buttons}`;
    e.stopImmediatePropagation(); e.preventDefault();
    if (cumul && (cumul.cible !== cible || cumul.touches !== touches)) rejouer();
    const deja = cumul?.init ?? { deltaX: 0, deltaY: 0 };
    const init = { deltaX: deja.deltaX + e.deltaX * k, deltaY: deja.deltaY + e.deltaY * k,
      deltaMode: WheelEvent.DOM_DELTA_PIXEL, clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
      buttons: e.buttons, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, bubbles: true,
      composed: true, cancelable: true };
    if (!occupe) {
      occupe = true;
      requestAnimationFrame(image);
      envoyer(cible, init);
    } else cumul = { cible, touches, init };
  }, { capture: true, passive: false });
}

// Ni menu ni sélection du navigateur sur l'écran de Qt : un doigt qui s'y attarde (``tactile.AppuiLong`` saisit à 300 ms)
// ne doit pas ouvrir le menu contextuel (Android, 400 ms et plus) ni la loupe ou la bulle d'iOS. Sur le conteneur
// seulement : le reste de la page (un champ HTML) garde son menu. Le clic droit de Qt vient des pointerdown, pas de cet
// événement. Ni défilement ni zoom du navigateur sous le doigt (touch-action) : sans cela Chrome prend tout glissé pour
// lui, envoie pointercancel au premier mouvement et Qt perd le doigt — rien ne défilait au doigt sous Chromium avec un
// vrai écran tactile (05/10/2026 ; la sonde --tactile, Firefox seulement, ne le voyait pas).
function sans_menu(conteneur) {
  conteneur.addEventListener("contextmenu", e => e.preventDefault());
  Object.assign(conteneur.style, { webkitTouchCallout: "none", webkitUserSelect: "none", userSelect: "none", touchAction: "none" });
}

// Les boucles imbriquées de Qt, QDrag.exec en tête, comme sur le bureau. Qt-WASM sait les mener en suspendant sa pile
// (QEventLoop::exec → qtSuspendJs) quand il se croit compilé avec Asyncify ; Pyodide-Qt ne l'est pas, mais la JSPI de
// Pyodide fait la même chose : la cale `Asyncify` lui fait croire (jsHaveJspi() lit globalThis.Asyncify, haveJspi() met
// la réponse en cache), et qtSuspendJs, enveloppé à l'instanciation du module, suspend par WebAssembly.Suspending. Une
// suspension n'est possible que dans une entrée « promettante » : la pompe de bloquant en est une (`pompe`), le drapeau
// `etat.promettant` le dit pendant qu'elle tourne ; une tâche de bloquant._plus_tard aussi (`tache`, que bloquant pose), où
// passe tout slot Python que Qt appelle dans la pompe : sans elle, un QTimer.timeout qui lance QDrag.exec (l'appui long
// de tactile) bouclait sans fin sur des refus (mesuré le 05/10/2026), comme tout slot qui ouvrirait une boucle de Qt. Ailleurs, refus : qtSuspendJs rend tout de suite, après avoir tiré les
// minuteries à 0 ms de Qt (sinon sa boucle d'envoi des événements natifs attend une minuterie qui ne viendrait jamais).
// PySide/PyQt rendent le GIL autour de processEvents : le reprendre pour sauver l'état de Python, le rendre pendant la
// suspension (les autres entrées en ont besoin), le reprendre et le rendre de nouveau à la reprise.
// L'aiguilleur de qtSuspendJs : (func (export "qt") (if (call $decider) (then (try (do (call $suspendre))
// (catch_all (call $refuser)))))), $decider : () → i32, $suspendre et $refuser : () → (), importés de `env`.
const AIGUILLEUR = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0,                                                 // en-tête \0asm, version 1
  1, 8, 2, 96, 0, 0, 96, 0, 1, 127,                                            // types : () → (), () → i32
  2, 45, 3, 3, 101, 110, 118, 7, 100, 101, 99, 105, 100, 101, 114, 0, 1,       // import env.decider (type 1)
  3, 101, 110, 118, 9, 115, 117, 115, 112, 101, 110, 100, 114, 101, 0, 0,      // import env.suspendre (type 0)
  3, 101, 110, 118, 7, 114, 101, 102, 117, 115, 101, 114, 0, 0,                // import env.refuser (type 0)
  3, 2, 1, 0,                                                                  // une fonction, type 0
  7, 6, 1, 2, 113, 116, 0, 3,                                                  // export « qt » = fonction 3
  10, 17, 1, 15, 0, 16, 0, 4, 64, 6, 64, 16, 1, 25, 16, 2, 11, 11, 11,         // call 0 ; if ; try ; call 1 ;
]);                                                                            // catch_all ; call 2 ; end ×3
// L'aiguilleur de syncifyHandler, l'import Suspending par lequel run_sync de Pyodide suspend (JsvPromise_Syncify) :
// (func (export "s") (param externref externref) (result externref) (try (result externref) (do (call $suspendre
// (local.get 0) (local.get 1))) (catch_all (call $refuser)))), $suspendre : l'import d'origine, $refuser : () → externref.
const AIGUILLEUR_SYNC = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0,                                                 // en-tête \0asm, version 1
  1, 11, 2, 96, 2, 111, 111, 1, 111, 96, 0, 1, 111,                            // types : (ext, ext) → ext, () → ext
  2, 31, 2, 3, 101, 110, 118, 9, 115, 117, 115, 112, 101, 110, 100, 114, 101, 0, 0,  // import env.suspendre (type 0)
  3, 101, 110, 118, 7, 114, 101, 102, 117, 115, 101, 114, 0, 1,                // import env.refuser (type 1)
  3, 2, 1, 0,                                                                  // une fonction, type 0
  7, 5, 1, 1, 115, 0, 2,                                                       // export « s » = fonction 2
  10, 16, 1, 14, 0, 6, 111, 32, 0, 32, 1, 16, 0, 25, 16, 1, 11, 11,            // try (externref) ; local.get 0, 1 ;
]);                                                                            // call 0 ; catch_all ; call 1 ; end ×2
// run_sync suspend par l'import syncifyHandler, appelé du C de Pyodide. Une frame JS entre lui et l'entrée promettante
// (un rappel JS → wasm que can_run_sync ne voit pas, Safari seul, W933, 22/11/2026 : 99 « Pyodide mort » de Safari, Mac et
// iPhone, toutes dans run_sync pendant un import de qtpy6.web.importer) : le moteur lève alors un SuspendError
// (« JavaScript frames found between WebAssembly.Suspending and WebAssembly.promising ») qui traversait le C de Pyodide
// et le tuait. L'aiguilleur l'attrape (catch_all) avant tout changement d'état, et `refuser` rend l'erreur que Pyodide
// attend d'une promesse rejetée (Module.error, la cause dans Module.syncify_error) : run_sync lève alors une JsException
// dans Python, que l'appelant traite. `module_de()` rend le Module de Pyodide (posé après loadPyodide).
export function syncify_refusable(suspendre, module_de) {
  const refuser = () => {
    const M = module_de();
    if (!M) throw new Error("run_sync refusé avant que Pyodide soit chargé");
    suspension.refus_sync++;
    M.syncify_error = new Error("suspension refusée par le moteur : une frame JavaScript sépare run_sync de l'entrée "
                                + "promettante (SuspendError)");
    return M.error;
  };
  return new WebAssembly.Instance(new WebAssembly.Module(AIGUILLEUR_SYNC), { env: { suspendre, refuser } }).exports.s;
}
export const suspension = { promettant: false, tache: false, qtEnTache: false, suspendu: false, suspensions: 0, refus: 0, refus_sync: 0, M: null, detruit: "" };
export function boucles_qt() {  // exportée pour tests/suspension_harnais.mjs
  globalThis.Asyncify ??= { handleAsync: f => f(), makeAsyncFunction: f => f };
  const minuteries = new Map();  // id → fonction, des setTimeout à 0 ms : le repli sans suspension en tire celles de Qt
  const st0 = setTimeout, ct0 = clearTimeout;
  window.setTimeout = (f, d, ...a) => {
    if (typeof f !== "function" || (d | 0) !== 0) return st0(f, d, ...a);
    const id = st0((...b) => { minuteries.delete(id); f(...b); }, d, ...a);
    minuteries.set(id, f);
    return id;
  };
  window.clearTimeout = id => { minuteries.delete(id); ct0(id); };
  const envelopper = imports => {
    const env = imports && imports.env;
    // le module principal de Pyodide (ses propres imports, pas le Proxy des modules annexes)
    // (un WebAssembly.Suspending quand la JSPI existe, le même test que Pyodide ; sans elle, une fonction JS qui n'a rien
    // à refuser. Ni typeof ni instanceof ne le reconnaissent partout : sous JavaScriptCore, « function », pas instanceof)
    if (env && Object.hasOwn(env, "syncifyHandler") && "Suspending" in WebAssembly)
      env.syncifyHandler = syncify_refusable(env.syncifyHandler, () => suspension.M);
    if (!env || !env.__asyncjs__qtSuspendJs) return imports;
    const { saveState, restoreState } = env, s = suspension;
    // Le refus ne passe JAMAIS par l'import Suspending : JavaScriptCore (Safari) suspend à chaque appel d'un tel import,
    // même quand la fonction rend une valeur ordinaire (« The spec requires us to suspend even if the wrapped function
    // returned a real value », WebAssemblySuspending.cpp), et vérifie à chaque appel la pile jusqu'à l'entrée promettante ;
    // V8 vérifie aussi la pile à chaque appel (mesuré sous node 26). Un refus y devenait une vraie suspension, sans état
    // sauvé, ou un SuspendError (« JavaScript frames found between WebAssembly.Suspending and WebAssembly.promising »,
    // l'iPhone d'un élève, L-7). Qt appelle donc l'aiguilleur, un module wasm de 96 octets (76 avant W929) : `decider` (JS ordinaire) tranche
    // et prépare, et seulement s'il rend 1, `suspendre` (Suspending) suspend ; d'un appel à l'autre, aucune frame JS.
    // Une frame JS entre Qt et l'entrée promettante (un rappel JS → Qt pendant la pompe : vu sur les seuls Safari, Mac et
    // iPhone, le 22/11/2026, W929) : `decider` ne la voit pas, `suspendre` lève alors un SuspendError (« JavaScript frames
    // found between WebAssembly.Suspending and WebAssembly.promising ») ; l'aiguilleur l'attrape (catch_all) et appelle
    // `refuser`, qui défait ce que decider a préparé, comme une reprise immédiate, puis prend le chemin du refus.
    const refuser_sans_etat = ctrl => {
      s.refus++;
      if (ctrl) for (const [id, f] of [...minuteries])
        if (Object.values(ctrl.eventHandlers).includes(f)) { ct0(id); minuteries.delete(id); f(); }
    };
    let pret = null;  // ce que decider passe à suspendre, qu'il appelle aussitôt (wasm seul entre les deux)
    let derniere = null;  // la suspension que suspendre a prise, pour refuser si elle lève
    const decider = () => {
      const M = s.M, ctrl = M && M.qtSuspendResumeControl;
      let etat = null, sans_gil = false;
      const en_tache = s.tache && !s.promettant;
      if ((s.promettant || en_tache) && ctrl) {
        sans_gil = !M._PyGILState_Check();
        if (sans_gil) M._PyEval_RestoreThread(M._PyGILState_GetThisThreadState());
        etat = saveState();
        if (!(etat && etat.stackState) && sans_gil) M._PyEval_SaveThread();
      }
      if (!(etat && etat.stackState)) { refuser_sans_etat(ctrl); return 0; }
      s.suspensions++; s.promettant = false; s.suspendu = true;
      const qt_en_tache_avant = s.qtEnTache;
      if (en_tache) s.qtEnTache = true;  // la pompe attend la fin de la tâche (bloquant), comme la sienne propre (encours)
      pret = derniere = { M, ctrl, etat, sans_gil, en_tache, qt_en_tache_avant, annulee: false };
      return 1;
    };
    const reprendre = p => {
      restoreState(p.etat);
      if (p.sans_gil) p.M._PyEval_SaveThread();
      s.promettant = !p.en_tache; s.suspendu = false;
    };
    const suspendre = new WebAssembly.Suspending(() => {
      const p = pret;
      pret = null;
      return new Promise(r => { p.ctrl.resume = r; }).then(() => { if (!p.annulee) reprendre(p); });
    });
    const refuser = () => {
      const p = derniere;
      pret = derniere = null;
      p.annulee = true;
      if (p.ctrl.resume) p.ctrl.resume = null;
      s.qtEnTache = p.qt_en_tache_avant;
      s.suspensions--;
      reprendre(p);
      refuser_sans_etat(p.ctrl);
    };
    env.__asyncjs__qtSuspendJs = new WebAssembly.Instance(new WebAssembly.Module(AIGUILLEUR), { env: { decider, suspendre, refuser } }).exports.qt;
    return imports;
  };
  const i0 = WebAssembly.instantiate, is0 = WebAssembly.instantiateStreaming;
  WebAssembly.instantiate = (b, imports) => i0(b, envelopper(imports));
  WebAssembly.instantiateStreaming = (r, imports) => is0(r, envelopper(imports));
  window.qtpy6Pomper = pompe;  // ce que bloquant._pyodide_pomper appelle, s'il le trouve
  window.qtpy6Suspension = suspension;  // où bloquant._pyodide_signaler pose `tache`
}

// Un événement DOM que Qt met en file pendant une suspension est traité APRÈS sa diffusion : composedPath() rend alors []
// et target est null (qwasmevent.cpp, qwasmwindow.cpp → dom::mapPoint), d'où « objHandle is null ». On les fige quand
// l'événement entre dans la file.
function figer_les_evenements(M) {
  const figer = c => {
    if (!c) return;
    c.pendingEvents.push = function (...items) {
      for (const it of items) {
        const ev = it && it.arg;
        if (!ev || typeof ev.composedPath !== "function") continue;
        const chemin = ev.composedPath();
        if (chemin.length) Object.defineProperty(ev, "composedPath", { value: () => chemin, configurable: true });
        for (const k of ["target", "currentTarget"]) { const v = ev[k]; if (v) Object.defineProperty(ev, k, { value: v, configurable: true }); }
      }
      // Un événement mis en file hors suspension est traité par le prochain processEvents, et si celui-ci n'est pas
      // promettant (un runPython de la page), le handler qui suspend tue Pyodide : celui du réveil de Qt (onWakeup →
      // processEvents(AllEvents), qeventdispatcher_wasm.cpp), mesuré le 05/10/2026. On vide la file tout de suite, en
      // promettant, avant toute autre tâche du navigateur.
      if (suspension.tourner) queueMicrotask(suspension.tourner);
      return Array.prototype.push.apply(this, items);
    };
  };
  let c = M.qtSuspendResumeControl;
  figer(c);
  Object.defineProperty(M, "qtSuspendResumeControl", { configurable: true, get: () => c, set: v => { c = v; figer(v); } });
}

// La pompe de bloquant (`_pyodide_pomper`) quand `boucles_qt` est posé, promettante : Qt peut y suspendre. Une seule à la fois ; pendant une
// suspension (un glisser en cours), c'est la boucle de Qt reprise par `ctrl.resume` qui traite les événements.
// Posée hors de l'appel de Python qui la demande (setTimeout) : créée pendant cet appel (l'import de QtCore), la première
// suspension de Qt tuait Pyodide (« handle is undefined », mesuré le 05/10/2026 ; la même pompe posée depuis la page, non).
function pompe(tour, periode) {
  setTimeout(() => pomper(tour, periode), 0);
}
const FUITE = 16;  // octets de pile C laissés par chaque callPromising de Pyodide 0.29.3 (stackAlloc(4), aligné à 16)
export function pomper(tour, periode) {  // exportée pour tests/pompe_harnais.mjs
  let encours = false;
  const tourner = () => {
    // Pyodide mort (`mourir`) : plus aucun tour, chacun refaisait la même erreur 100 fois par seconde (B1, 09/11/2026).
    if (mort) return clearInterval(intervalle);
    // Ni pendant une tâche où Qt a suspendu : entre la reprise (`ctrl.resume`) et la suite de sa pile, une pompe glissée
    // là (queueMicrotask de figer_les_evenements) la trouvait non promettante, d'où les refus en boucle (05/10/2026).
    if (encours || suspension.qtEnTache) return;
    // Pas avant que Qt ait son contrôle de suspension (la première boucle d'événements) : appelée en promettante plus tôt,
    // Python meurt (« handle is undefined ») ; le tour ordinaire, comme sans boucles_qt.
    if (!(suspension.M && suspension.M.qtSuspendResumeControl)) return tour();
    encours = true;
    suspension.promettant = true;
    // Pyodide 0.29.3 (`callPyObjectKwargsPromising`, `stackAlloc(4)`) réserve 16 octets de pile C par appel promettant et
    // ne les rend que sur erreur : cent tours par seconde descendaient la pile de 1,7 Kio/s, ses 5 Mio épuisés en 50 min,
    // après quoi elle écrasait les données (« memory access / table index out of bounds », Pyodide mort 45 à 54 min
    // après l'ouverture chez les élèves, Chrome comme Firefox : B1, mesuré par W744 le 17/11/2026). Rendus à la fin du tour,
    // seulement si la pile est exactement de FUITE sous son départ : autrement, une autre entrée a un cadre vivant dessous
    // (rare), qu'on ne libère pas.
    const M = suspension.M, haut = M.stackSave();
    let p;
    try { p = tour.callPromising(); } finally { suspension.promettant = false; }
    p.catch(e => print("pompe : " + (e.message || e))).finally(() => {
      if (haut - M.stackSave() === FUITE) M.stackRestore(haut);
      encours = false; suspension.promettant = false;
    });
  };
  suspension.tourner = tourner;
  const intervalle = setInterval(tourner, periode);
}

// Pyodide fatalement mort (API.on_fatal, posé par `preparer`) : un module WebAssembly dans un état indéfini, que rien ne
// relance. Pyodide écrit la cause dans la console seule (console.error) : elle va dans la boîte noire, la pompe s'arrête, et
// la page le DIT au lieu de rester figée sans un mot (B1 : 4 élèves devant une page morte 1 à 3 min, 09/11/2026). Le texte
// par défaut ne suppose rien de l'application ; `preparer({ mort })` le remplace.
let mort = null, texte_mort = "L'application s'est arrêtée sur une erreur interne. Recharge la page (F5) pour reprendre.";
function mourir(e) {
  if (mort) return;
  mort = e || true;
  noter(`Pyodide mort (erreur fatale) : ${(e && e.message) || e}`);
  const w = etat_wasm();  // [L-77] : le tas et la pile C AU MOMENT de la mort, pas à la dernière seconde
  if (w) noter(`  à la mort : ${texte_wasm(w)}${w.sp !== undefined ? ` (pointeur de pile ${w.sp})` : ""}`);
  // le haut de la pile (où l'erreur est née) ET le bas (l'entrée JS qui a mené là : les 12 premières lignes seules ne
  // montraient pas la frame JS des « JavaScript frames found » de Safari, W933)
  const pile = String((e && e.stack) || "").split("\n").filter(l => l.trim());
  for (const l of pile.length > 48 ? [...pile.slice(0, 16), "…", ...pile.slice(-32)] : pile) noter(`  ${l.trim()}`);
  sceller();
  const d = document.createElement("div");
  d.id = "qtpy6-mort";
  d.textContent = texte_mort;
  Object.assign(d.style, { position: "fixed", inset: "0", zIndex: "2147483647", display: "flex", alignItems: "center",
    justifyContent: "center", padding: "2em", textAlign: "center", font: "bold 1.4em sans-serif", color: "#fff",
    background: "rgba(150, 0, 0, 0.88)" });
  (document.fullscreenElement || document.body).appendChild(d);
}

// Le glisser rejoué. QWasmDrag attend un glisser HTML5 (dragstart…dragend) que le navigateur ne lance pas : sous un doigt,
// Firefox n'en lance aucun ; sous la souris, l'appui que Qt a déjà consommé n'en lance pas non plus, et QDrag.exec restait
// suspendu après le relâcher (essai à la main, 05/10/2026). Pendant que Qt attend un glisser (une suspension en cours, donc
// QDrag.exec), un doigt ou une souris qui bouge sur un élément draggable (la fenêtre Qt) le rejoue : dragstart, puis
// dragover à chaque mouvement, drop et dragend au lever, sur l'élément sous le pointeur. Si le navigateur lance quand
// même son propre glisser (dragstart authentique), on le lui laisse. Qt a pris le glisser quand il pose son image
// (setDragImage) ; il refuse sinon (preventDefault), et on réessaie au mouvement suivant, 50 ms plus tard au plus tôt.
// Le pointeur pris, ses pointermove n'atteignent plus Qt ; son pointerup, si : c'est lui qui termine QDrag.exec quand le
// dépôt tombe hors de toute cible (« No drag target set »). Un pointercancel synthétique, ou un pointerup avalé, laissait
// exec suspendu jusqu'à l'appui suivant (mesuré le 05/10/2026, souris et doigt).
// Le navigateur ne dessine l'image d'un glisser que pour le sien : celle que Qt donne à setDragImage (canvas du pixmap du
// QDrag, son texte, ou le logo Qt) est recopiée dans un élément fixe qui suit le pointeur, sans souris (pointer-events),
// donc invisible à elementFromPoint ; Qt retire l'original à la fin du glisser, d'où la copie.
function glisser_rejoue(conteneur) {
  let e = null;  // { id, type, el, racine, x0, y0, dt, pris, essai }
  let image = null;  // { el, hx, hy } : la copie qui suit le pointeur
  const effacer = () => { if (image) image.el.remove(); image = null; };
  const placer = (x, y) => { if (image) image.el.style.transform = `translate(${x - image.hx}px, ${y - image.hy}px)`; };
  const copier = (src, hx, hy) => {
    let el;
    if (src instanceof HTMLCanvasElement) {
      el = document.createElement("canvas");
      [el.width, el.height] = [src.width, src.height];
      el.getContext("2d").drawImage(src, 0, 0);
      [el.style.width, el.style.height] = [src.style.width, src.style.height];
    } else el = src.cloneNode(true);
    el.removeAttribute("class");  // hidden-drag-image : Qt la cache
    Object.assign(el.style, { position: "fixed", left: "0", top: "0", margin: "0", pointerEvents: "none", opacity: "0.8",
                              zIndex: "2147483647" });
    document.body.appendChild(el);
    image = { el, hx: +hx || 0, hy: +hy || 0 };
  };
  const drag = (type, el, x, y) => {
    const ev = new DragEvent(type, { dataTransfer: e.dt, clientX: x, clientY: y, screenX: x, screenY: y,
      buttons: type === "drop" || type === "dragend" ? 0 : 1, bubbles: true, cancelable: true, composed: true });
    // Qt place le dépôt par offsetX/offsetY (le survol, lui, par pageX/pageY) : Chrome les calcule faux sur un événement
    // construit, le dépôt tombait 300 px trop haut, en tête de liste (Ordre sous la vraie souris, 13/10/2026). Firefox les
    // calcule juste, d'où une sonde verte. Ils sont donc posés ici, relatifs à la cible.
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0 };
    Object.defineProperties(ev, { offsetX: { value: x - r.left }, offsetY: { value: y - r.top } });
    return el.dispatchEvent(ev);
  };
  const sous = (x, y) => e.racine.elementFromPoint(x, y) || e.el;
  const avaler = ev => { ev.stopImmediatePropagation(); ev.preventDefault(); };
  // « &sonde_glisser » dans l'adresse : chaque événement, authentique ou rejoué, dit dans la console avant qu'on y touche
  // (diagnostic sous la vraie souris, que la sonde de SmartTeacher ne simule pas, 13/10/2026).
  if (new URLSearchParams(location.search).has("sonde_glisser")) {
    let n = 0;
    for (const t of ["pointerdown", "pointermove", "pointerup", "pointercancel", "dragstart", "dragenter", "dragover",
                     "dragleave", "drop", "dragend", "mousedown", "mouseup"])
      addEventListener(t, ev => {
        if ((t === "pointermove" || t === "dragover") && n++ % 10) return;
        console.log(`SONDE ${t} ${ev.isTrusted ? "vrai" : "rejoué"} ${ev.clientX},${ev.clientY} boutons=${ev.buttons} ` +
                    `cible=${ev.composedPath()[0]?.tagName} suspendu=${suspension.suspendu} pris=${!!(e && e.pris)} ` +
                    `dt=${!!(e && e.dt)} effet=${ev.dataTransfer?.dropEffect ?? ""}`);
      }, true);
  }
  addEventListener("pointerdown", ev => {
    e = null;
    effacer();
    if (!["touch", "mouse"].includes(ev.pointerType) || !ev.isPrimary || !ev.composedPath().includes(conteneur)) return;
    const el = ev.composedPath()[0];
    if (el && el.closest && el.closest("[draggable=true]"))
      e = { id: ev.pointerId, type: ev.pointerType, el, racine: el.getRootNode(), x0: ev.clientX, y0: ev.clientY, essai: 0 };
  }, true);
  addEventListener("pointermove", ev => {
    if (!e || ev.pointerId !== e.id) return;
    const { clientX: x, clientY: y } = ev;
    if (!e.pris && e.dt && e.dt.pris) e.pris = true;
    if (e.pris) { avaler(ev); placer(x, y); drag("dragover", sous(x, y), x, y); return; }
    const t = performance.now();
    if (!suspension.suspendu || Math.hypot(x - e.x0, y - e.y0) < 8 || t - e.essai < 50) return;
    e.essai = t;
    const dt = e.dt = new DataTransfer(), poser = dt.setDragImage.bind(dt);
    // Chrome ignore l'écriture de dropEffect sur un DataTransfer construit (Firefox la garde) : Qt y lisait « none » au
    // dragend, croyait le glisser ignoré et relançait QBasicDrag::drag, dont le relâcher déposait une seconde fois
    // (étiquette dupliquée, 05/10/2026). La valeur que Qt pose au dragover est donc gardée ici.
    let effet = "none";
    Object.defineProperty(dt, "dropEffect", { get: () => effet, set: v => { effet = v; } });
    dt.setDragImage = (el, hx, hy) => {
      dt.pris = true;
      effacer();
      try { copier(el, hx, hy); placer(x, y); } catch (err) { print("image du glisser : " + (err.message || err)); }
      try { poser(el, hx, hy); } catch {}
    };
    drag("dragstart", e.el, x, y);
  }, true);
  addEventListener("pointerup", ev => {
    if (!e || ev.pointerId !== e.id) return;
    if (e.pris) {
      const { clientX: x, clientY: y } = ev;
      drag("drop", sous(x, y), x, y);
      drag("dragend", e.el, x, y);
    }
    e = null;
    effacer();
  }, true);
  addEventListener("pointercancel", ev => {
    if (!e || ev.pointerId !== e.id || !ev.isTrusted) return;
    if (e.pris) drag("dragend", e.el, ev.clientX, ev.clientY);  // le navigateur a repris le doigt : glisser abandonné
    e = null;
    effacer();
  }, true);
  // Le glisser rejoué déjà lancé, celui du navigateur est refusé : Chrome le lance quand même un peu plus loin, et son
  // pointercancel, en (0, 0), terminait le nôtre en haut de la fenêtre (la dernière étiquette d'un Ordre allait toujours
  // en tête, la première ne bougeait plus, sous la vraie souris seulement, 13/10/2026).
  addEventListener("dragstart", ev => {
    if (!ev.isTrusted || !e) return;
    if (e.dt) avaler(ev); else e = null;
  }, true);
}

// Le navigateur tel qu'un élève le reconnaît (« Safari 26.1 », « Chrome 131 ») ; iPhone et iPad d'abord : tout y est WebKit,
// c'est la version d'iOS qui compte, quel que soit le navigateur.
export function navigateur(agent = navigator.userAgent) {
  const v = re => re.exec(agent)?.[1];
  // Depuis iOS 26, Safari fige la version du système (« OS 18_6 ») : la vraie est dans Version/, quand Safari la donne.
  const apple = /(?:iPhone|iPad|iPod)/.test(agent) || /Macintosh/.test(agent) && navigator.maxTouchPoints > 1;
  const ios = apple && (v(/Version\/(\d+\.\d+)/) ?? v(/ OS (\d+[_.]\d+)/));
  if (ios) return `iOS ${ios.replace("_", ".")}`;
  for (const [nom, re] of [["Edge", /Edg\/(\d+)/], ["Opera", /OPR\/(\d+)/], ["Firefox", /Firefox\/(\d+)/], ["Chrome", /Chrome\/(\d+)/],
                           ["Safari", /Version\/(\d+\.\d+).*Safari/]]) {
    const n = v(re);
    if (n) return `${nom} ${n}`;
  }
  return "inconnu";
}

// Ce que l'élève doit faire, selon ce qu'il a en main (le professeur, 25/11/2026, W1027 : l'écran de refus le dit lui-même).
// Sur iPhone et iPad, tout navigateur est WebKit : seule la mise à jour d'iOS aide, ou un autre appareil si iOS 27 n'est pas
// proposé (iPhone XS, XR et plus anciens restent en iOS 18).
const AILLEURS = "ouvrez ce lien dans Google Chrome ou Microsoft Edge à jour (version 137 ou plus)";
export function conseil(nom) {
  if (nom.startsWith("iOS ")) return "Mettez à jour l'iPhone ou l'iPad : Réglages › Général › Mise à jour logicielle, iOS 27 ou "
    + "plus (gratuit). Si iOS 27 n'est pas proposé, l'appareil est trop ancien : " + AILLEURS + " sur un ordinateur, au lycée "
    + "ou à la maison.";
  if (nom.startsWith("Safari ")) return "Mettez à jour macOS (Safari 27 ou plus), ou " + AILLEURS + ".";
  if (nom.startsWith("Firefox ")) return "Mettez Firefox à jour (menu › Aide › À propos de Firefox), ou " + AILLEURS + ".";
  return "Mettez-le à jour, ou " + AILLEURS + ".";
}

// Chrome, Edge et Opera ont la JSPI dès la version 137 : un tel navigateur qui ne l'a pas est à jour mais la bloque (Edge 158
// d'un élève de SECONDE 4, 28/11/2026, [L-78] de SmartTeacher : « trop ancien, mettez-le à jour » le contredisait). Cause non
// établie : la « sécurité renforcée » d'Edge (WebAssembly sans JIT), une règle de l'ordinateur ou une extension.
const JSPI_DES = 137;
function a_jour_sans_jspi(nom) {
  const [famille, version] = nom.split(" ");
  return ["Chrome", "Edge", "Opera"].includes(famille) && Number(version) >= JSPI_DES;
}

// Le message de refus entier : ce qui manque et ce qu'il faut faire.
export function refus(nom) {
  if (!a_jour_sans_jspi(nom)) return `ce navigateur (${nom}) est trop ancien pour cette page. ${conseil(nom)}`;
  const piste = nom.startsWith("Edge ")
    ? "Si la « sécurité renforcée » d'Edge est active (Paramètres › Confidentialité, recherche et services › Sécurité), "
      + "ajoutez ce site à ses exceptions ou désactivez-la, puis rechargez la page."
    : "Essayez une fenêtre de navigation privée (sans extensions), ou Microsoft Edge.";
  return `ce navigateur (${nom}) est à jour, mais il bloque une fonction dont cette page a besoin (WebAssembly JSPI) : `
    + `peut-être une extension, un réglage de sécurité ou une règle de l'ordinateur. ${piste} Sinon, ouvrez ce lien sur `
    + "un autre ordinateur.";
}

// Pyodide-Qt et Qt-WASM sont compilés pour la JSPI (WebAssembly.Suspending) : sans elle, Pyodide s'arrête sur « WebAssembly
// stack switching not supported in this JavaScript runtime », message que personne ne comprend (élève du 22/11/2026, W925). Il
// n'y a pas d'autre chemin (Pyodide ne suspend plus que par JSPI ; une recompilation Asyncify de Qt et de Pyodide, plus lourde
// et plus lente, a été écartée) : le navigateur est refusé AVANT tout téléchargement, avec ce qu'il faut faire, et la boîte
// noire le garde (l'application peut l'envoyer : erreur.name === "NavigateurSansJSPI").
function verifier_navigateur() {
  if (typeof WebAssembly === "object" && typeof WebAssembly.Suspending === "function") return;
  const nom = navigateur();
  // Pourquoi elle manque : WebAssembly absent (désactivé), ou présent sans Suspending ni promising (JSPI coupée seule).
  const wasm = typeof WebAssembly;
  const detail = `WebAssembly ${wasm}, Suspending ${wasm === "object" ? typeof WebAssembly.Suspending : "-"}, promising `
    + `${wasm === "object" ? typeof WebAssembly.promising : "-"}`;
  noter(`navigateur sans JSPI : ${nom} (${navigator.userAgent}) ; ${detail}`);
  sceller();
  const erreur = new Error(refus(nom));
  erreur.name = "NavigateurSansJSPI";
  erreur.navigateur = nom;
  erreur.detail = detail;  // pour le journal de l'application, pas pour l'élève
  throw erreur;
}

export async function preparer(conteneur, { indexURL, archives = [], roues = [], env = {}, sur_ligne, progres = () => {},
                                            tailles = {}, jumeaux = [], qt = [], module, boucles = true, mort: texte } = {}) {
  if (sur_ligne) ecouter = sur_ligne;
  if (texte) texte_mort = texte;
  const avance = avancement(progres);
  // Le moteur et la bibliothèque standard manquent malgré les nouveaux essais : la page le dit à la personne, avec quoi
  // faire, au lieu d'attendre un Pyodide qui ne rendra jamais la main (élève de Seconde, 22/11/2026, 44 visites sur
  // « Failed to fetch » puis « No module named 'encodings' » : un .zip bloqué sur son ordinateur seul, W955 de SmartTeacher).
  const impossible = (nom, raison) => {
    noter(`téléchargement impossible : ${nom} (${raison})`);
    sceller();
    const erreur = new Error(`le fichier ${nom}, nécessaire au démarrage, n'a pas pu être téléchargé (${raison}). Vérifiez `
      + "la connexion à Internet et rechargez la page. Si cela recommence sur cet appareil seulement, un antivirus, une "
      + "extension du navigateur ou un contrôle parental bloque sans doute le téléchargement : essayez un autre navigateur "
      + "ou un autre appareil.");
    erreur.name = "TelechargementImpossible";
    erreur.fichier = nom;
    return erreur;
  };
  let perdre;
  const perte = new Promise((_, rejeter) => { perdre = (nom, raison) => rejeter(impossible(nom, raison)); });
  perte.catch(() => {});  // relevée par la course plus bas, pas en « promesse rejetée » si elle arrive pendant un autre await
  const { prelancer, retablir } = compter(tailles, ["pyodide.asm.wasm", "python_stdlib.zip", ...jumeaux], f => {
    avance.reel("octets", f);
    if (f >= 1) avance.debut("moteur");
  }, ["pyodide.asm.wasm", "python_stdlib.zip"], (...a) => perdre(...a));
  window.journal = journal;
  ouvrir_boite_noire();
  verifier_navigateur();
  indexURL = new URL(indexURL.endsWith("/") ? indexURL : indexURL + "/", location.href).href;
  // Les gros fichiers demandés dès maintenant : sinon le moteur attendait pyodide.mjs puis pyodide.asm.js (1,2 Mo), deux
  // allers-retours de plus, et chaque roue le démarrage entier de Pyodide. Pyodide et loadPackage les reçoivent ensuite.
  ["pyodide.asm.wasm", "python_stdlib.zip"].forEach(n => prelancer(indexURL + n));
  roues.forEach(r => prelancer(r));
  const zips = archives.map(a => telecharger(a.url));  // en parallèle du chargement de Pyodide
  zips.forEach(z => z.catch(() => {}));  // relevés par le Promise.all plus bas ; après une perte, plus attendus
  if (boucles) boucles_qt();  // avant que Pyodide instancie son module
  // Un module de Pyodide (pyodide.mjs, et pyodide.asm.js qu'il importe) que le réseau refuse : un import() raté ne se refait
  // pas dans la même page (Chromium n'envoie plus la requête, et un module importeur garde son échec dans Firefox comme dans
  // Chromium : sonde du 23/12/2026, SmartTeacher [SE-33]). La page se recharge donc une fois ; si cela recommence, la
  // personne lit quoi faire (élève du 14/12/2026 sous Firefox : « error loading dynamically imported module », en anglais).
  let py, donnees;
  try {
    const { loadPyodide } = await Promise.race([import(indexURL + "pyodide.mjs"), perte]);
    [py, ...donnees] = await Promise.race([Promise.all([loadPyodide({ indexURL, stdout: print, stderr: print }), ...zips]),
                                           perte]);
  } catch (e) {
    const rate = /dynamically imported module|Importing a module script failed/.exec(String(e?.message));
    if (!rate) throw e;
    noter(`module refusé : ${e.message}`);
    if (recharger_une_fois("import")) return new Promise(() => {});  // la page se recharge
    const fichier = /([^/\s]+)\s*$/.exec(e.message)?.[1] ?? "pyodide.mjs";
    throw impossible(fichier, "module refusé par le réseau, même après rechargement de la page");
  }
  oublier_rechargement("import");
  module_wasm = py._module;  // le tas et la pile C, dans la boîte noire (etat_wasm)
  py._api.on_fatal = mourir;  // l'API privée de Pyodide (fatal_error l'appelle une fois, après console.error)
  if (boucles) { suspension.M = py._module; figer_les_evenements(py._module); }
  // Les modules Qt de `qt`, chargés pendant le dépaquetage et les roues : à l'import de `module`, le chercheur de Pyodide-Qt
  // les trouve déjà chargés (`deja`) et ne suspend plus (pyodide-qt.mjs, _pyodide_qt ; voir l'en-tête).
  const qt_charges = qt.length ? qt.map(m => py.pyimport("_pyodide_qt").charger(`/lib/pyside_Qt${m}.so`)) : [];
  qt_charges.forEach(c => c.catch(() => {}));  // relevés par l'await plus bas
  print(`Pyodide-Qt ${py.version} chargé${donnees.length ? " ; archives " + donnees.map(d => (d.byteLength / 1024) | 0).join(", ") + " Kio" : ""}`);
  avance.debut("archives");
  archives.forEach((a, i) => py.unpackArchive(donnees[i], "zip", { extractDir: a.dossier }));
  // Le zoom choisi dans ce navigateur (qtpy6.loupe.zoomer, qui recharge la page) : Qt ne le prend qu'au démarrage
  try {
    const z = parseFloat(localStorage.getItem("qtpy6|loupe"));
    if (z > 0 && z !== 1 && !("QT_SCALE_FACTOR" in env)) env = { ...env, QT_SCALE_FACTOR: String(z) };
  } catch { /* stockage interdit : pas de zoom */ }
  py.runPython(`import json, os, sys
os.environ.update(json.loads(${JSON.stringify(JSON.stringify(env))}))
sys.path[:0] = json.loads(${JSON.stringify(JSON.stringify(archives.map(a => a.dossier)))})`);
  // La version attendue : versions.json de qtpy6.web, lu dans l'archive (find_spec n'importe rien). Un fetch relatif au
  // chargeur ne la trouvait qu'en développement (js/ sous qtpy6/web/) : publié, qtpy6web.js est à la racine du site, 404.
  const attendue = py.runPython(`import importlib.util, pathlib
s = importlib.util.find_spec("qtpy6")
f = s and pathlib.Path(s.submodule_search_locations[0], "web", "versions.json")
f.read_text() if f and f.exists() else "null"`), versions = JSON.parse(attendue);
  if (versions && versions.pyodide_qt.version !== py.version)
    print(`attention : Pyodide-Qt ${py.version} là où qtpy6.web attend ${versions.pyodide_qt.version} (roues ${versions.pyodide_qt.abi})`);
  // Dans la boîte noire AVANT les roues : une mort pendant leur chargement ([L-81] SmartTeacher, « illegal access » 2 s
  // après l'ouverture) dit sur quel Pyodide elle est arrivée. Le nom de l'archive porte la version de Pyodide-PySide6.
  const construit = versions?.pyodide_pyside6?.archive || versions?.pyodide_qt?.archive || "";
  noter(`Pyodide ${py.version}${construit ? `, ${construit.split("/").pop().replace(/\.zip$/, "")}` : ""}`);
  // loadPackage, et non unpackArchive, pour une roue : il précharge ses .so de façon asynchrone
  for (const roue of roues) {
    if (!roue.endsWith(".whl")) throw new Error(`roue ${roue} : l'adresse doit finir par .whl (pas de requête), Pyodide y lit le nom du paquet`);
    await py.loadPackage(new URL(roue, location.href).href);
  }
  retablir();
  perdre = () => {};  // un flux qui se couperait après coup (lecture du clone) n'écrit plus « téléchargement impossible »
  // Le Pyodide et les roues de la page : ceux que prend par défaut le Worker d'un QProcess (qtpy6.web.lancer, D4 du
  // 12/11/2026), pour que l'application n'ait pas à les redire (travailleur.configurer reste pour en donner d'autres).
  window.qtpy6Pyodide = indexURL;
  window.qtpy6Roues = roues.map(r => new URL(r, location.href).href);
  py._module.qtContainerElements = [conteneur];  // l'API privée de Qt-WASM, isolée ici : l'élément qui sert d'écran à Qt
  molette(conteneur);
  sans_menu(conteneur);
  if (boucles) glisser_rejoue(conteneur);
  window.qtpy6Conteneur = conteneur;  // ce que qtpy6.web.pdf lit pour caler ses <div> sur les widgets
  window.qtpy6Js = import.meta.url;  // d'où qtpy6.web.pdf charge pdf.js quand l'archive ne l'a pas (assembler, exclure)
  await Promise.all(qt_charges);
  let modules;
  if (module) {
    avance.debut("module");
    const t = performance.now();
    await py.pyimport("qtpy6.web").importer.callPromising(module, n => { modules = n; if (avance.modules) avance.reel("module", n / avance.modules); });
    print(`${module} importé en ${((performance.now() - t) / 1000).toFixed(2)} s (${modules} modules)`);
  }
  avance.fin(modules);
  return py;
}

// Exécute un script écrit pour le bureau (qtpy6.web.lancer : `sys.exit(app.exec())` y suspend au lieu de bloquer la page).
// `pret` est tenue quand l'application entre dans exec() (sa fenêtre est montrée), `fin` au retour du script (son code).
export function lancer(py, script, args = []) {
  let signaler;
  const pret = new Promise(r => signaler = r);
  const fin = py.pyimport("qtpy6.web").lancer.callPromising(script, py.toPy(args), () => signaler());
  fin.then(() => signaler(), () => signaler());
  return { pret, fin };
}

// Trois images : ce qu'il faut pour que la fenêtre Qt soit dessinée avant une capture ou un `window.etat`.
export async function rendu(images = 3) {
  for (let i = 0; i < images; i++) await new Promise(r => requestAnimationFrame(r));
}
