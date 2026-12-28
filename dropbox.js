// Le professeur, vu de la page : le dossier d'application Dropbox où il dépose ses sujets et reçoit les copies, appelé
// directement depuis le navigateur (API HTTP de Dropbox, qui accepte toutes les origines). Ce dossier est synchronisé sur son
// disque par son client Dropbox, comme le reste de son Dropbox (Applications/<nom de l'application>/) :
//   Seconde/, Première/, Terminale/  un dossier par niveau, puis la même arborescence que les cours sur son disque, avec
//                                  ses noms (codes.en_ligne, arborescence validée le 29/09/2026) : le PDF du cours, et sous le
//                                  dossier d'un sujet, QCM/<x>.qcm tel qu'exporter_eleve le produit et ses copies ;
//   <x>.qcm                        un sujet hors de ces trois niveaux, à la racine, ses copies à côté ;
//   <x>.erreurs.json               à côté du <x>.qcm de la page : les erreurs types que la correction automatique y ajoute pour toute
//                                  la classe (erreurs_lire, erreurs_ecrire : les seules fonctions qui écrivent autre chose qu'une copie),
//                                  relu avant chaque correction ; le professeur le fusionne dans ses banques (dropbox_professeur.py erreurs) ;
//   Journaux/<classe>/             les journaux de plantage de la classe, accueil et TP (journal) ;
//   …/<sujet>/[<classe>/]<sujet> [<élève>].qcm  la copie d'un élève, le texte que le lecteur enregistre, à la place que lui
//                                  donne le pont (codes.chemin_copie), dans le dossier du sujet à côté de lui ; tout y est, jusqu'à l'empreinte du mot de passe qui la garde,
//                                  que le pont vérifie en la déchiffrant. Sa date est celle du serveur de Dropbox
//                                  (server_modified), jamais celle de l'élève : c'est elle que dropbox_professeur.py compare
//                                  à la date limite.
// Les chemins de Dropbox ignorent la casse : « dupont jean » et « Dupont Jean » sont le même élève, comme ils doivent l'être.
// La clé est dans la page, donc à qui sait la lire : elle ne donne accès qu'à ce dossier (application « App folder »), mais
// à tout ce dossier. Choix de l'utilisateur, 26/09/2026, contre un relais qui l'aurait cachée (README, « Lecteur web »).

// cle : ce que construire.py écrit dans la page (DROPBOX de deployer.conf), la clé de l'application et son jeton de
// renouvellement, séparés d'une espace, en base64 : un jeton en clair sur GitHub serait révoqué par ses robots.
// Un chemin du disque tel que codes.en_ligne le dépose : codes.nom_de_fichier sur chaque nom, à l'identique (tests_modele :
// test_en_ascii les compare) : / \ : * ? " < > | en « - », blancs réduits à une espace, ni espace ni point en bord. Les noms
// du disque, plus l'ASCII, depuis le 08/11/2026 (l'utilisateur).
const nom_de_fichier = nom => nom.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").replace(/^[ .]+|[ .]+$/g, "") || "sans nom";
export const en_ligne = chemin => chemin.split("/").map(nom_de_fichier).join("/");

// Un appel muet est abandonné, réponse lue comprise : un appel pendu (réseau du lycée, Dropbox muet) arrêtait sinon pour
// toujours l'envoi de la copie et le témoin de présence, qui se suivent dans la même boucle (gel du TP01, 15/10/2026) ;
// l'échec est dit à l'élève et l'envoi retenté au tour suivant. Muet = TOURS tours de veille de suite sans rien reçu (ni
// en-têtes, ni morceau du corps), soit une minute : de quoi envoyer une copie de 400 ko sur un réseau lent.
// Des TOURS comptés, pas une durée (AbortSignal.timeout, jusqu'au 06/11/2026) : la page qui se prépare bloque son fil
// principal par longues tranches (Pyodide-Qt sur un PC lent du lycée) ; le sujet, arrivé entier pendant ce temps, n'est lu
// qu'au déblocage, et le délai échu l'emportait : « La page n'a pas pu se préparer : The operation was aborted. » (Firefox,
// fetch abandonné en cours de lecture du corps ; reproduit par SmartTeacher_essais/lecteur_web/w160/fil_bloque.py). Un fil
// bloqué une minute ne fait qu'un tour de veille, et le corps reçu entre-temps remet le compte à zéro.
const TOUR = 10000, TOURS = 6;
export async function appeler(url, options, tour = TOUR) {
  const arret = new AbortController(), muet = new DOMException(`Dropbox ne répond plus (${TOURS * tour / 1000} s sans rien recevoir)`, "TimeoutError");
  let muets = 0, corps = null;
  const veille = setInterval(() => {
    if (++muets < TOURS) return;
    clearInterval(veille);
    // les en-têtes reçus, le relais seul échoue (et annule la source) : abandonner le fetch donnerait au lecteur le « The
    // operation was aborted. » anonyme de Firefox au lieu de ce message-ci
    if (corps) corps.error(muet);
    else arret.abort(muet);
  }, tour);
  let r;
  try {
    r = await fetch(url, { ...options, signal: arret.signal });
  } catch (erreur) {
    clearInterval(veille);
    throw erreur;
  }
  muets = 0;
  if (!r.body) { clearInterval(veille); return r; }
  // une réponse jamais lue (401 rejoué, 409 rendu null) : la veille finit seule au bout des TOURS, sur un appel déjà terminé
  let relais;
  const lisible = r.body.pipeThrough(new TransformStream({ start: c => { relais = c; }, transform: (bloc, c) => { muets = 0; c.enqueue(bloc); },
                                                          flush: () => clearInterval(veille) }));
  corps = relais;
  // Le corps lu par un lecteur du flux, pas par Response.arrayBuffer() : Firefox y remplace toute erreur du flux par le
  // même « The operation was aborted. » (essai_appeler.py, erreur_flux.py), et le message de la veille serait perdu
  const octets = async () => {
    const lecteur = lisible.getReader(), morceaux = [];
    for (let m; !(m = await lecteur.read()).done;) morceaux.push(m.value);
    const tout = new Uint8Array(morceaux.reduce((n, m) => n + m.byteLength, 0));
    morceaux.reduce((n, m) => (tout.set(m, n), n + m.byteLength), 0);
    return tout;
  };
  const reponse = new Response(null, { status: r.status, statusText: r.statusText, headers: r.headers });
  return Object.assign(reponse, { arrayBuffer: async () => (await octets()).buffer,
                                  text: async () => new TextDecoder().decode(await octets()),
                                  json: async () => JSON.parse(new TextDecoder().decode(await octets())) });
}

export function professeur(cle) {
  const [client_id, refresh_token] = atob(cle).split(" ");
  let acces = null;  // le jeton d'accès, valable quatre heures : redemandé quand Dropbox le refuse

  async function jeton() {
    if (!acces) {
      const r = await appeler("https://api.dropboxapi.com/oauth2/token",
                              { method: "POST", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token, client_id }) });
      if (!r.ok) throw new Error(`Dropbox refuse la clé de la page (${r.status})`);
      acces = (await r.json()).access_token;
    }
    return acces;
  }

  // Un appel de l'API : null si le fichier n'existe pas (409 …not_found…), la réponse sinon. En-tête Dropbox-API-Arg en ASCII
  // pur, comme Dropbox l'exige : les accents des noms d'élèves y passent en \uXXXX.
  // ``conflit`` : un 409 « conflict » (écriture sur une version périmée) rend aussi null. ``keepalive`` : la requête survit
  // au déchargement de la page (64 Kio au plus en vol), pour le témoin d'une sortie (``presence``).
  async function appel(route, arg, corps, conflit = false, keepalive = false) {
    const contenu = !/^files\/(move|list_folder|get_metadata)/.test(route);
    for (let essai = 0; ; essai++) {
      const entetes = { Authorization: "Bearer " + await jeton() };
      if (contenu) {
        entetes["Dropbox-API-Arg"] = JSON.stringify(arg).replace(/[\u007f-￿]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
        if (corps !== undefined) entetes["Content-Type"] = "application/octet-stream";
      } else {
        entetes["Content-Type"] = "application/json";
        corps = JSON.stringify(arg);
      }
      const r = await appeler(`https://${contenu ? "content" : "api"}.dropboxapi.com/2/${route}`, { method: "POST", headers: entetes, body: corps, keepalive });
      if (r.status === 401 && !essai) { acces = null; continue; }
      if (r.ok) return r;
      const erreur = await r.text();
      if (r.status === 409 && (erreur.includes("not_found") || conflit && erreur.includes("conflict"))) return null;
      throw new Error(`Dropbox ${route} : ${r.status} ${erreur.slice(0, 200)}`);
    }
  }
  const lire = chemin => appel("files/download", { path: chemin });
  const NIVEAU = "(Seconde|Première|Terminale)/";  // codes.EN_LIGNE, accentué depuis le 08/11/2026
  const sur = (motif, chemin) => {  // le chemin, s'il suit le motif sans détour par « .. »
    if (!new RegExp(motif).test(chemin) || /(^|\/)\.\.?(\/|$)/.test(chemin)) throw new Error("chemin refusé : " + chemin);
    return chemin;
  };
  // Le pont ne touche qu'aux copies, « <sujet> [<élève>]… » (codes.est_copie) : jamais un sujet, dont le nom n'a pas de
  // crochet.
  const COPIE = `^/([^/]+/)*[^/]+ \\[[^/]*\\][^/]*\\.`;
  const copie = chemin => sur(COPIE + "qcm$", chemin);
  // Le magasin d'erreurs d'un sujet : le chemin du sujet (.qcm, tel que ``fichier`` le reçoit) dont le .qcm devient .erreurs.json.
  const magasin = sujet => sur(`^(${NIVEAU}.+/)?[^/\\\\]+\\.erreurs\\.json$`, sur(`\\.qcm$`, sujet).replace(/\.qcm$/, ".erreurs.json"));
  // Une copie rendue en retard est renommée « <copie> (en retard de X min Y s).qcm » chez le professeur
  // (dropbox_professeur.py copies), où la page, qui la cherchait sous son seul nom, ne la trouvait plus : l'élève rouvrait
  // un TP vierge, déposé à côté (TP11, 13/11/2026, W607). ``renommees`` : nom de la page → nom réel, retenu par ``lire``
  // pour que ``ecrire`` et ``deplacer`` visent la même copie.
  const renommees = {};
  const vraie = chemin => renommees[chemin.toLowerCase()] || chemin;
  // Les fichiers et dossiers de ``dossier`` (files/list_folder, toutes les pages), ou null s'il n'existe pas.
  async function contenu(dossier) {
    let r = await appel("files/list_folder", { path: dossier });
    if (!r) return null;
    let page = await r.json(), entrees = page.entries;
    while (page.has_more) {
      page = await (await appel("files/list_folder/continue", { cursor: page.cursor })).json();
      entrees = entrees.concat(page.entries);
    }
    return entrees;
  }
  async function renommee(chemin) {
    const dossier = chemin.slice(0, chemin.lastIndexOf("/")), base = chemin.slice(dossier.length + 1, -".qcm".length).toLowerCase();
    const entrees = await contenu(dossier);
    if (!entrees) return null;
    const motif = / \(en retard de [^)]*\)( \(\d+\))?\.qcm$/;
    const trouvees = entrees.filter(e => e[".tag"] === "file" && motif.test(e.name)
                                         && e.name.toLowerCase().replace(motif, "") === base);
    trouvees.sort((a, b) => a.server_modified < b.server_modified ? 1 : -1);  // la plus récente
    return trouvees.length ? trouvees[0].path_display : null;
  }
  const IDENTITES = "/identites.json";
  const ECHEANCES = "/echeances.csv";

  return {
    // Un sujet du dossier, en octets : rien d'autre qu'un .qcm ou un bilan d'élève (.report, bilans.py fichiers) de la racine ou
    // d'un niveau, ou un PDF de cours d'un niveau (les boutons « Cours » du tableau, tableau_eleves.ouvrir_cours ; refusé
    // jusqu'au 08/11/2026, le professeur : « les boutons de cours (pdf et diaporama) ne trouvent pas les cours »), quel que
    // soit le paramètre de la page. Aussi le témoin de présence d'une copie d'un niveau (« <sujet> [<élève>]….etat.json »,
    // ``presence``), d'où l'accueil tire les jauges et la fin de chaque TP (tableau_eleves.lire_temoins, [APE-24]) : refusé
    // jusqu'au 23/11/2026 ([L-55], 80 « chemin refusé » dans les journaux des élèves) ; et les ordres du plan de classe à côté
    // d'un sujet (« <sujet>.ordres.json », pont_qt.lire_ordres, [L-33], signés par le professeur) ; et, à la racine, les
    // notions d'aujourd'hui des questions (tableau_eleves.NOTIONS), que le portail lit pour les conseils de chaque copie :
    // refusées jusqu'au 11/12/2026 (« bilan notions.json : chemin refusé » à chaque ouverture, W1487) ; aucun autre .json.
    async fichier(sujet) {
      const r = await lire("/" + sur(`^(${NIVEAU}.+/)?[^/\\\\]+\\.(qcm|report|ordres\\.json)$|^${NIVEAU}.+\\.pdf$|^${NIVEAU}${COPIE.slice(2)}etat\\.json$|^notions\\.json$`, sujet));
      if (!r) throw new Error(sujet + " introuvable dans le dossier Dropbox du professeur");
      return new Uint8Array(await r.arrayBuffer());
    },

    // La version d'un sujet que ``fichier`` sert (le « rev » de Dropbox, qui change à chaque dépôt), sans ses octets : le
    // lecteur la relit quand l'élève change de question, et ne télécharge le sujet que si elle a changé (pont_qt.actualiser,
    // W823 : un énoncé corrigé pendant le cours atteint les copies ouvertes), ou celle de ses ordres (pont_qt.lire_ordres) ; null
    // s'il n'existe plus.
    async version(sujet) {
      const r = await appel("files/get_metadata", { path: "/" + sur(`^(${NIVEAU}.+/)?[^/\\\\]+\\.(qcm|ordres\\.json)$`, sujet) });
      return r && (await r.json()).rev;
    },

    // Un des deux fichiers du tableau de bord d'une classe (tableau_eleves.py), à la racine : son texte, ou null s'il n'existe pas.
    // echeances.csv sert aussi à l'accueil d'un sujet (page.html, pont_qt.demarrer) : il y gagne sur le code de la classe ;
    // amenagements.json (amenagements_lecteur, déposé par « Déployer sur le web ») ne sert qu'à lui, jugement.txt (cle_jugement) aussi,
    // creneaux.csv (echeances.CRENEAUX, les cours de chaque classe, déposé avec eux) aussi.
    async racine(nom) {
      const r = await lire("/" + sur("^(echeances\\.csv|tableau\\.json|amenagements\\.json|jugement\\.txt|creneaux\\.csv)$", nom));
      return r && await r.text();
    },

    // Un PDF du cours (pont_qt.cours_puis_afficher), ``chemin`` depuis le dossier du sujet : ses octets, ou null.
    async cours(sujet, chemin) {
      const parties = sujet.split("/").slice(0, -1);
      for (const partie of chemin.split("/")) partie === ".." ? parties.pop() : partie !== "." && parties.push(partie);
      // nommé comme codes.en_ligne l'a déposé : le .qcm cite son cours avec les noms du disque
      const r = await lire("/" + sur(`^${NIVEAU}.+\\.pdf$`, en_ligne(parties.join("/"))));
      return r && new Uint8Array(await r.arrayBuffer());
    },

    // Une copie (pont_qt.lire) : {copie (texte), date (ms, horloge de Dropbox), rev (sa version Dropbox)}, ou null.
    // Absente sous son nom, elle est cherchée renommée en retard (``renommee``).
    async lire(chemin) {
      let r = await lire(copie(vraie(chemin)));
      if (!r) {
        delete renommees[chemin.toLowerCase()];  // déplacée depuis : on la recherche
        // une liste refusée (droit, réseau) n'empêche pas d'écrire la copie sous son nom, comme avant
        const autre = await renommee(copie(chemin)).catch(erreur => (console.warn("copie en retard non cherchée :", erreur), null));
        if (autre) {
          renommees[chemin.toLowerCase()] = autre;
          r = await lire(copie(autre));
        }
      }
      const meta = r && JSON.parse(r.headers.get("Dropbox-API-Result"));
      return r && { copie: await r.text(), date: Date.parse(meta.server_modified), rev: meta.rev };
    },

    // Une copie écrite ou remplacée : {date (ms, horloge de Dropbox), rev}. Sur la version ``rev`` seulement, si elle est
    // donnée : null si la copie a changé depuis, ou n'est plus là (pont_qt.deposer, W1128).
    async ecrire(chemin, texte, rev) {
      const mode = rev ? { ".tag": "update", update: rev } : "overwrite";
      const r = await appel("files/upload", { path: copie(vraie(chemin)), mode, autorename: false, mute: true }, texte, true);
      if (!r) return null;
      const meta = await r.json();
      return { date: Date.parse(meta.server_modified), rev: meta.rev };
    },

    // Le témoin de présence de l'élève (pont_qt.envoyer_presence), à côté de sa copie : un petit JSON que le plan de classe du
    // professeur lit par l'API Dropbox (plan_de_classe/suivi.py, longpoll), et que l'accueil de l'élève relit par ``fichier``.
    // ``partante`` (une sortie, [FRAS-6] : pont_qt.envoyer_temoin) : fetch keepalive, qui part encore la page fermée ; le
    // fetch est lancé dans l'appel même (jeton en cache : un await de microtâche), donc pendant ``pagehide``.
    async presence(chemin, texte, partante = false) {
      await appel("files/upload", { path: sur(COPIE + "etat\\.json$", chemin), mode: "overwrite", mute: true }, texte, false, partante);
    },

    // La boîte noire d'une visite qui a planté ou gelé (qtpy6.boite_noire), dans le dossier Journaux de la classe, jamais
    // dans les dossiers des TP (demande du professeur, 20/11/2026, W836 : « Pour moi ça pollue le dossier des TP ») :
    // « Journaux/<classe>/<date> [<élève>] <vue>.journal.txt », renommée plutôt qu'écrasée (une par plantage). L'envoient
    // l'accueil de la classe qui suit le plantage (page.html, ?classe=) et le TP rouvert après un gel (pont_qt.envoyer_boite_noire).
    // Jamais lue par la page.
    async journal(classe, eleve, vue, texte) {
      const d = new Date(), z = n => String(n).padStart(2, "0");
      const nom = `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}h${z(d.getMinutes())} [${eleve || "élève inconnu"}] ${vue}`;
      const chemin = "/Journaux/" + nom_de_fichier(classe) + "/" + nom_de_fichier(nom) + ".journal.txt";
      await appel("files/upload", { path: sur("^/Journaux/[^/]+/[^/]+\\.journal\\.txt$", chemin), mode: "add", autorename: true, mute: true }, texte);
    },

    // La contestation d'une note papier (tableau_eleves.lier_notes, W763) : les signalements de l'élève sur sa copie
    // corrigée, à côté du PDF (chemin relatif au dossier du professeur, comme ``fichier``) :
    // « <sujet> [<élève>].contestations.json », renommé plutôt qu'écrasé s'il y en a déjà un. Jamais lu par la page.
    async contestation(chemin, texte) {
      await appel("files/upload", { path: "/" + sur(`^${NIVEAU}([^/]+/)*[^/]+ \\[[^/]*\\]\\.contestations\\.json$`, chemin),
                                    mode: "add", autorename: true, mute: true }, texte);
    },

    // Le magasin d'erreurs types du sujet (``ReponseOuverte.magasin``) : {texte, rev}, ou null s'il n'existe pas encore.
    async erreurs_lire(sujet) {
      const r = await lire("/" + magasin(sujet));
      return r && { texte: await r.text(), rev: JSON.parse(r.headers.get("Dropbox-API-Result")).rev };
    },

    // Le même, écrit sur la version ``rev`` (null : s'il n'existe pas encore) : {rev}, ou null si quelqu'un l'a changé depuis.
    async erreurs_ecrire(sujet, texte, rev) {
      const mode = rev ? { ".tag": "update", update: rev } : "add";
      const r = await appel("files/upload", { path: "/" + magasin(sujet), mode, autorename: false, mute: true }, texte, true);
      return r && { rev: (await r.json()).rev };
    },

    // Le fichier d'empreintes des élèves (codes.IDENTITES), à la racine : {texte, rev}, ou null s'il n'existe pas encore. Une
    // première visite y ajoute la sienne (pont_qt.deposer_identite) ; le professeur en tire la clé des bilans (codes.cle_bilan).
    async identites_lire() {
      const r = await lire(IDENTITES);
      return r && { texte: await r.text(), rev: JSON.parse(r.headers.get("Dropbox-API-Result")).rev };
    },

    // Le même, écrit sur la version ``rev`` (null : s'il n'existe pas encore) : {rev}, ou null si quelqu'un l'a changé depuis.
    async identites_ecrire(texte, rev) {
      const mode = rev ? { ".tag": "update", update: rev } : "add";
      const r = await appel("files/upload", { path: IDENTITES, mode, autorename: false, mute: true }, texte, true);
      return r && { rev: (await r.json()).rev };
    },

    // Le fichier d'échéances, pour le professeur entré dans le tableau de sa classe (``tableau_eleves.Reglages``,
    // ``regler_par``) : {texte, rev}, ou null s'il n'existe pas ; le texte garde son BOM, que l'écriture rend tel quel au tableur.
    async echeances_lire() {
      const r = await lire(ECHEANCES);
      return r && { texte: new TextDecoder("utf-8", { ignoreBOM: true }).decode(await r.arrayBuffer()),
                    rev: JSON.parse(r.headers.get("Dropbox-API-Result")).rev };
    },

    // Le même, écrit sur la version ``rev`` (``echeances.recopier`` n'y ajoute qu'une ligne en bas) : {rev}, ou null si quelqu'un
    // l'a changé depuis. Le professeur seul en a le bouton ; la clé de la page, elle, ouvre tout le dossier (en-tête).
    async echeances_ecrire(texte, rev) {
      const mode = rev ? { ".tag": "update", update: rev } : "add";
      const r = await appel("files/upload", { path: ECHEANCES, mode, autorename: false, mute: true }, texte, true);
      return r && { rev: (await r.json()).rev };
    },

    // Les copies déposées d'un élève pour un sujet, tous essais (« <sujet> [<élève>] (Nème essai).qcm ») : [{nom, date}] (date
    // en ms, celle du serveur Dropbox), lues dans le dossier de sa copie de base ``chemin`` ; rien d'autre de ce dossier, ni
    // les copies des autres élèves ; [] s'il n'existe pas. L'historique d'un « Réviser » du tableau (pont_tableau.deposees,
    // [L-88]) : un élève qui change d'appareil y retrouve ses séries.
    async essais(chemin) {
      const base = copie(chemin), dossier = base.slice(0, base.lastIndexOf("/"));
      const nom = base.slice(dossier.length + 1, -".qcm".length).toLowerCase();
      return ((await contenu(dossier)) || [])
        .filter(e => e[".tag"] === "file" && e.name.toLowerCase().startsWith(nom) && e.name.toLowerCase().endsWith(".qcm"))
        .map(e => ({ nom: e.name, date: Date.parse(e.server_modified) }));
    },

    // Une copie mise de côté, un numéro ajouté si le nom est pris ; rien si elle n'existe pas.
    // mise de côté, la copie renommée ne l'est plus : la suivante s'écrit sous le nom de la page
    deplacer: async (de, vers) => {
      const r = await appel("files/move_v2", { from_path: copie(vraie(de)), to_path: copie(vers), autorename: true });
      delete renommees[de.toLowerCase()];
      return r;
    },

    // [L-27] Pour la coche automatique du relais seule (``coche`` de ../relais/worker.js, hors de OPERATIONS : la page ne les
    // appelle pas). Les témoins de présence (« <sujet> [<élève>]….etat.json ») des copies d'un TP, ``sujet`` sa case
    // d'echeances.csv (« Seconde/…/TP01 », sans .qcm), dans le dossier de la classe s'il existe, sinon dans celui du sujet
    // (codes.chemin_copie : la classe n'a son dossier que si le sujet en vise plusieurs) : [{nom, date (ms, horloge de
    // Dropbox), texte}], seulement ceux modifiés depuis ``depuis`` (ms), lus ensemble.
    async temoins(sujet, classe, depuis) {
      const base = "/" + sur(`^${NIVEAU}[^\\\\]+$`, sujet);
      const entrees = (await contenu(base + "/" + nom_de_fichier(classe))) || (await contenu(base)) || [];
      const recents = entrees.filter(e => e[".tag"] === "file" && /\[[^/]*\][^/]*\.etat\.json$/.test(e.name)
                                          && Date.parse(e.server_modified) >= depuis);
      return Promise.all(recents.map(async e => ({ nom: e.name, date: Date.parse(e.server_modified),
                                                   texte: await (await lire(e.path_display)).text() })));
    },

    // La décision de coche d'un TP pour une classe, « <sujet>/<classe>.coche.json » à côté de ses copies : son texte, ou
    // null. Écrite une fois (mode add, sans renommage) : null si une autre l'a écrite entre-temps (``coche`` la relit alors).
    async coche_lire(sujet, classe) {
      const r = await lire("/" + sur(`^${NIVEAU}[^\\\\]+$`, sujet) + "/" + nom_de_fichier(classe) + ".coche.json");
      return r && await r.text();
    },
    async coche_ecrire(sujet, classe, texte) {
      const chemin = "/" + sur(`^${NIVEAU}[^\\\\]+$`, sujet) + "/" + nom_de_fichier(classe) + ".coche.json";
      const r = await appel("files/upload", { path: chemin, mode: "add", autorename: false, mute: true }, texte, true);
      return r && true;
    },
  };
}
