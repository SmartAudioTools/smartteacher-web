// [L-27] La coche automatique du cours suivant : la décision, source unique jouée par le relais (../relais/worker.js,
// opération « coche », son heure) et, tant que le relais n'est pas en service ([JDP-1], le professeur, 10/12/2026 00:00 :
// « pour l'instant on reste comme ça »), par la page d'un ÉLÈVE elle-même (page.html, ``page.coche`` : elle porte encore
// le jeton Dropbox), sur l'heure du serveur qui sert la page (``heure_du_serveur``), jamais celle du poste. Accord du
// Superviseur, 23/12/2026 (W1703) : fonction du planning signé et des témoins déposés, la même pour toute page ; écrite une
// fois, sans écrasement (mode add : deux pages ensemble, une coche, la seconde relit la première).

import { de_b64 } from "./relais.js";

// echeances.PUBLIQUE : la publique de la graine d'échéances du professeur, qui vérifie echeances.csv et creneaux.csv.
export const PUBLIQUE = "evQEAU98W_HJrtvOBm50u9SalEun9ZjoTKCBnkIRY8k";

// echeances.py : _separer, _message ; la dernière signature vérifiée par la publique d'échéances (Ed25519).
export async function echeances_signees(texte, publique) {
  const corps = [], signatures = [], SIGNATURE = "# signature ed25519";
  for (const ligne of texte.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/g) || []) {
    const cas = ligne.replace(/^﻿/, "").split(";", 1)[0].trim();
    if (cas.startsWith(SIGNATURE)) signatures.push(cas.slice(SIGNATURE.length).trim());
    else corps.push(ligne);
  }
  if (!signatures.length) return false;
  const msg = new TextEncoder().encode(corps.join("").replace(/^﻿/, "").replace(/\r\n?/g, "\n").replace(/\n+$/, ""));
  try {
    const cle = await crypto.subtle.importKey("raw", de_b64(publique), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, cle, de_b64(signatures.at(-1)), msg);
  } catch {
    return false;
  }
}

export class Refus extends Error {
  constructor(statut, raison, plus = {}) { super(raison); this.statut = statut; this.plus = plus; }
}

// ---- [L-27] La coche automatique du cours suivant ----------------------------------------------------------------------
// Le professeur, 09/12/2026 23:59 : « si un TP est à peine commencé ben automatiquement le cours d'après il est coché »,
// et elle doit se faire son ordinateur éteint : elle se décide ici (``decider``), jamais sur le poste du professeur. Le
// premier lecteur qui passe après la fin du dernier cours coché (+ MARGE_FIN_SEANCE) la demande (``coche``, sujet et classe
// seulement) ; ``decider`` relit echeances.csv et creneaux.csv (signés par le professeur, sinon refus), les témoins de
// présence des copies, juge sur l'heure ``maintenant`` d'un serveur (celle du relais, ou ``heure_du_serveur`` pour la page),
// et écrit la décision une fois (« <sujet>/<classe>.coche.json ») ; tout appel suivant la relit et la rend.
// Une seule coche par TP (« Pour moi le plus simple c'est d'en cocher qu'une », guichet W1309). Le lecteur et la notation
// l'appliquent (echeances.cochee) tant que les cours cochés par le professeur sont ceux qu'elle a lus (``sur``) : un
// changement de son planning l'emporte, sans effacer le fichier.
export const MARGE_FIN_SEANCE = 20 * 60;  // secondes, echeances.MARGE_FIN_SEANCE
export const SEUIL_GEL = 0.40;            // echeances.SEUIL_GEL : élève médian des présents sous ce seuil, cours suivant coché

// echeances.instant / en_texte : « JJ/MM/AAAA HH:MM », heure de Paris ⇄ ms UTC (à l'heure qui se lit deux fois, la première)
const PARIS = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit",
                                                 hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const morceaux = ms => Object.fromEntries(PARIS.formatToParts(new Date(ms)).map(p => [p.type, p.value]));
export const en_texte = ms => { const p = morceaux(ms); return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`; };
export function instant(texte) {
  const t = /^\s*(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d)\s*$/.exec(texte);
  if (!t) throw new Error("date illisible : " + texte);
  const local = Date.UTC(+t[3], t[2] - 1, +t[1], +t[4], +t[5]);
  for (const decalage of [120, 60]) {
    if (en_texte(local - decalage * 60000) === texte.trim()) return local - decalage * 60000;
  }
  return local - 60 * 60000;
}
const jour = ms => { const p = morceaux(ms); return Date.UTC(+p.year, p.month - 1, +p.day) / 86400000; };

// echeances.lire_cours : « JJ/MM/AAAA HH:MM-HH:MM | … » → [[début, fin], …] triés (ms)
export function lire_cours(texte) {
  const cours = texte.split("|").filter(c => c.trim()).map(c => {
    const s = c.trim(), i = s.lastIndexOf("-"), debut = s.slice(0, i);
    const d = instant(debut), f = instant(debut.split(" ")[0] + " " + s.slice(i + 1));
    if (f <= d) throw new Error("cours illisible : " + c);
    return [d, f];
  });
  if (!cours.length) throw new Error("aucun cours");
  return cours.sort((a, b) => a[0] - b[0]);
}
const cours_en_texte = ([d, f]) => `${en_texte(d)}-${en_texte(f).split(" ")[1]}`;

// echeances.echeance_maison : le premier cours de la classe d'un jour postérieur au lendemain de ``dernier``
export const echeance_maison = (dernier, creneaux) =>
  creneaux.map(c => c[0]).filter(d => d > dernier && jour(d) - jour(dernier) >= 2).sort((a, b) => a - b)[0] ?? null;

// Un fichier « ; » (csv.DictReader) : [{colonne: case}], guillemets compris.
function tableau(texte) {
  const lignes = [];
  let ligne = [], c = "", guillemets = false;
  const s = texte.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const x = s[i];
    if (guillemets) {
      if (x === '"' && s[i + 1] === '"') { c += '"'; i++; } else if (x === '"') guillemets = false; else c += x;
    } else if (x === '"' && !c) guillemets = true;
    else if (x === ";") { ligne.push(c); c = ""; }
    else if (x === "\n" || x === "\r") {
      if (x === "\r" && s[i + 1] === "\n") i++;
      ligne.push(c); c = ""; lignes.push(ligne); ligne = [];
    } else c += x;
  }
  if (c || ligne.length) { ligne.push(c); lignes.push(ligne); }
  const [tete, ...reste] = lignes;
  return reste.filter(l => l.some(Boolean)).map(l => Object.fromEntries(tete.map((n, i) => [n.trim(), l[i] ?? ""])));
}

const median = parts => {
  const p = [...parts].sort((a, b) => a - b), m = p.length >> 1;
  return !p.length ? null : p.length % 2 ? p[m] : (p[m - 1] + p[m]) / 2;
};

// La ligne d'ouverture de ``sujet`` pour ``classe`` (pas une ligne réservée à quelques élèves), la dernière l'emportant
// (echeances.trouver) ; une date d'agenda ([CTE-5] : case ``nature`` ni vide ni « sujet », echeances.Ligne.est_date_d_agenda)
// n'en est jamais une, même quand elle nomme le sujet (la date d'un DS) : sans cela elle masquerait les cours cochés.
export function ligne_de_la_classe(texte, sujet, classe) {
  return tableau(texte).filter(l => l.sujet?.trim() === sujet && l.classe?.trim() === classe && !l.eleves?.trim()
                                    && [undefined, "", "sujet"].includes(l.nature?.trim())).at(-1);
}

export async function decider(prof, sujet, classe, maintenant, publique = PUBLIQUE) {
  if (!sujet || !classe) throw new Refus(400, "arguments");
  const lu = await prof.echeances_lire();
  if (!lu || !await echeances_signees(lu.texte, publique)) throw new Refus(404, "echeances.csv absent ou non signé");
  const ligne = ligne_de_la_classe(lu.texte, sujet, classe);
  if (!ligne?.cours?.trim()) throw new Refus(404, "aucun cours coché pour ce sujet et cette classe");
  if (!Number.isFinite(maintenant)) throw new Refus(425, "heure du serveur inconnue");
  const sur = ligne.cours.trim(), cours = lire_cours(sur), dernier = cours.at(-1);
  if (maintenant < dernier[1] + MARGE_FIN_SEANCE * 1000) {
    throw new Refus(425, "avant la fin du dernier cours coché", { heure: maintenant, des: dernier[1] + MARGE_FIN_SEANCE * 1000 });
  }
  const deja = await prof.coche_lire(sujet, classe);
  if (deja) return JSON.parse(deja);
  // présents : les témoins (horloge de Dropbox) touchés depuis le début du dernier cours coché
  const temoins = await prof.temoins(sujet, classe, dernier[0]);
  const parts = [], comptes = [];
  for (const t of temoins) {
    let part;
    try { part = JSON.parse(t.texte).jauges.obligatoire[0] / 100; } catch { continue; }
    if (!Number.isFinite(part)) continue;
    parts.push(part);
    comptes.push(`${t.nom} ${Math.round(part * 100)} % ${en_texte(t.date)}`);
  }
  const milieu = median(parts);
  const decision = { sujet, classe, sur, heure: en_texte(maintenant), presents: parts.length, temoins: comptes,
                     mediane: milieu === null ? null : Math.floor(100 * milieu), seuil: SEUIL_GEL, cours_ajoute: "",
                     fin_creneau: "", echeance: "" };
  if (milieu !== null && milieu < SEUIL_GEL) {
    const texte = await prof.racine("creneaux.csv");
    if (!texte || !await echeances_signees(texte, publique)) throw new Refus(425, "creneaux.csv absent ou non signé");
    const creneaux = tableau(texte).filter(c => c.classe?.trim() === classe).flatMap(c => {
      try { return [[instant(c.debut), instant(c.fin)]]; } catch { return []; }
    });
    const suivant = creneaux.filter(c => c[0] > dernier[1]).sort((a, b) => a[0] - b[0])[0];
    const echeance = suivant && echeance_maison(suivant[1], creneaux);
    // sans le cours suivant ou l'échéance d'après dans les créneaux (14 jours, publiés du poste) : rien d'écrit, un
    // prochain passage redemande
    if (!echeance) throw new Refus(425, "cours suivant ou échéance hors des créneaux publiés");
    Object.assign(decision, { cours_ajoute: cours_en_texte(suivant), fin_creneau: en_texte(suivant[1]), echeance: en_texte(echeance) });
  }
  const texte = JSON.stringify(decision, null, 1);
  if (await prof.coche_ecrire(sujet, classe, texte)) return decision;
  return JSON.parse(await prof.coche_lire(sujet, classe));  // écrite entre-temps par un autre appel : la sienne vaut
}

// L'heure (ms) du serveur qui sert la page : l'en-tête ``Date`` d'une requête HEAD vers la page elle-même (même origine, donc
// lisible, ce que Dropbox n'expose pas ; horloge.py fait de même dans le navigateur). Jamais l'horloge du poste : un poste
// mal réglé ou trafiqué ne gèle ni ne dégèle sa classe. NaN sans réponse ou sans en-tête : ``decider`` refuse (425).
export async function heure_du_serveur(adresse = globalThis.location?.href) {
  try {
    const reponse = await fetch(adresse, { method: "HEAD", cache: "no-store" });
    return Date.parse(reponse.headers.get("Date") ?? "");
  } catch {
    return NaN;
  }
}
