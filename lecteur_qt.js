// Le lecteur natif de SmartTeacher dans le navigateur : qtpy6web.preparer charge Pyodide-Qt, lecteur.zip (le lecteur, qtpy6,
// les polices : construire.py) et la roue WebAssembly de serializejson ; pont_qt fait le reste. Tout ce que ce module
// charge est à côté de LUI (import.meta.url) : en développement le dossier pyqt6/, déployé l'hôte statique où deployer.sh copie
// ces fichiers, avec la page (index.html, dérivée de page.html : HOTE), avec une version en requête (« ?v=… ») reportée
// sur chaque fichier pour passer le cache du CDN, sauf la roue : Pyodide n'accepte qu'une adresse qui FINIT par .whl (il y lit
// le nom du paquet ; avec une requête, « No known package with name », mesuré en ligne le 26/09/2026), et ce fichier ne change
// qu'avec serializejson. print et rendu sont ceux de qtpy6.web (window.journal), service_worker aussi (page.html).
// tailles.json (construire.py) : les octets des gros fichiers, d'où l'avancement (``progres(fraction)`` de qtpy6web.js) ; s'il manque, le chargement se fait quand même.
// Le canevas de chaque fenêtre Qt est créé avec willReadFrequently par qtpy6web.js (?lecture=0 pour comparer).
const ICI = new URL(".", import.meta.url).href, VERSION = new URL(import.meta.url).search;
const [{ preparer: preparer_qt, print, rendu, service_worker, recharger_une_fois, rechargerait }, tailles] = await Promise.all([import("./qtpy6web.js" + VERSION),
  fetch(ICI + "tailles.json" + VERSION).then(r => r.ok ? r.json() : {}).catch(() => ({}))]);
export { print, rendu, service_worker, recharger_une_fois, rechargerait };  // [SE-32] la garde de rechargement de qtpy6, pour page.html
// Qt (pyside_agrege.so) : l'enveloppe pyodide.mjs le demande par son jumeau, NOM.br ou NOM.gz selon ce que le navigateur
// décompresse (même test qu'elle), NOM à défaut ; seule la taille de celui-là reste, sinon l'avancement des octets
// attendrait un fichier jamais demandé
const AGREGAT = "pyside_agrege.so" + ([[".br", "brotli"], [".gz", "gzip"]].find(([, format]) => {
  try { new DecompressionStream(format); return true; } catch { return false; } })?.[0] ?? "");
for (const ext of ["", ".br", ".gz"]) if ("pyside_agrege.so" + ext !== AGREGAT) delete tailles["pyside_agrege.so" + ext];
let pont, py;
const ROUE = "serializejson-0-cp313-cp313-pyemscripten_2025_0_wasm32.whl";

// indexURL : où est Pyodide-Qt (36 Mo) ; pyodide : le Pyodide des workers des questions code — le MÊME Pyodide-Qt
// (05/10/2026 : un seul téléchargé) ; roues_pyodide : les .whl que ce Pyodide n'a pas et qu'un script d'élève peut importer
// (sqlite3), chargés par le worker au premier import. Par défaut les dossiers locaux, relatifs à la page : ceux qu'on
// développe et que la sonde charge (pas de réseau). La page déployée passe les adresses publiées (Pyodide-Qt par le dépôt
// qtpy6 sur GitHub Pages : construire.py).
export async function preparer(conteneur, { sur_ligne, progres, indexURL = "./pyodide-qt/", pyodide = "./pyodide-qt/", roues_pyodide = [] } = {}) {
  py = await preparer_qt(conteneur, {
    indexURL,
    archives: [{ url: ICI + "lecteur.zip" + VERSION, dossier: "/lecteur" }],
    jumeaux: ["lecteur.zip", ROUE],  // leurs .br et .gz, à côté (construire.py)
    roues: [ICI + ROUE],  // sans VERSION, voir l'en-tête
    sur_ligne,
    progres,
    tailles,
    // QtNetwork, importé dès le chargement (modele.py, horloge.py) : préchargé, il ne demande pas la suspension que Safari
    // a refusée au démarrage (iPhone iOS 27.0.1, 25/11/2026, [L-61]) ; un tel import ajouté au lecteur s'ajoute ici
    qt: ["Network"],
    module: "pont_qt",  // importé par preparer en rendant la main à la page : le cercle d'avancement continue de tourner
  });
  pont = py.pyimport("pont_qt");
  pont.configurer(pyodide, roues_pyodide);
  en_python = py.pyimport("qtpy6.web").page_python;
  return py;
}

// Un objet de la page (ses données, ses fonctions) vu en Python par le pont : null devient None, un Uint8Array des
// octets, un objet {…} un SimpleNamespace, une promesse une coroutine (qtpy6.web.page_python). Le pont reçoit ainsi les
// mêmes valeurs qu'en natif, où dropbox_eleve.Professeur lui offre ces services ([DAP-33]).
let en_python;
const python = (objet) => (objet == null ? objet : en_python(objet));

// Le sujet (octets d'un .qcm) : l'accueil du lecteur, ou l'épreuve si `eleve` (« Nom Prénom ») est connu et que le sujet
// s'ouvre sans code. `page` : ce que la page offre au pont, lien de téléchargement, état, statut, copie chez le professeur
// (pont_qt.demarrer). `jeton` : le code de la classe que porte le lien (?code=). `nom` : le nom du fichier, qui dit un
// bilan d'élève (.report) plutôt qu'un sujet. Rend la promesse de "accueil" ou "epreuve".
// Appel PROMETTANT (callPromising, comme le lancer de qtpy6web.js) : l'accueil y attend l'heure en ligne (horloge.demarrer,
// un QEventLoop.exec) ; appelé tel quel, rien n'y suspendait et l'heure de l'ordinateur jugeait la date du code (B3, W486).
export function lancer(octets, eleve, page = {}, jeton = "", nom = "") {
  return pont.demarrer.callPromising(octets, eleve || "", python(page), jeton || "", nom || "");
}

// Le tableau de bord de la classe `classe` (?classe=) au lieu d'un sujet : pont_tableau.montrer, sur le texte des deux fichiers
// du professeur (null : absent) ; `page` : ce que la page offre aux copies que ses boutons ouvrent dans cette même page,
// fenêtres filles du portail (pont_qt.ouvrir_du_portail, les services de pont_qt.demarrer et `sujet(lien)`, [L-99]) ;
// `identites` : le fichier d'empreintes lu ({texte, rev}, ou null), `prof` : dropbox.js, où une première visite dépose, et où
// le professeur écrit les réglages de ses sujets (echeances.csv), et d'où vient le bilan de l'année de l'élève (fichier).
// Rend "tableau".
export function tableau(classe, echeances, catalogue, page, identites = null, prof = null) {
  prof = python(prof);
  return py.pyimport("pont_tableau").montrer(classe, echeances ?? "", catalogue ?? "", python(page), identites?.texte ?? "",
                                             prof?.identites_lire, prof?.identites_ecrire,
                                             prof?.echeances_lire, prof?.echeances_ecrire, prof?.fichier,
                                             prof?.contestation, prof?.essais);
}
