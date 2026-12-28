// La page sans jeton Dropbox ([JDP-1], W1341) : les mêmes méthodes que ``professeur`` de dropbox.js, appelées à travers le
// relais (../relais/worker.js, un Cloudflare Worker qui garde le jeton et n'expose que ces méthodes). Ce module porte le
// protocole, que le Worker importe : la liste des opérations (``OPERATIONS``) et le message qu'une écriture signe
// (``message``) n'existent qu'ici.
//
// Requête : POST <relais>/<opération>, arguments en JSON dans l'en-tête Relais-Arg (non-ASCII échappé : un en-tête est en
// ISO-8859-1), le texte écrit en corps. Une écriture est signée par l'élève (``signataire``) : HMAC-SHA256 de clé le secret
// X25519 partagé entre son secret (codes.secret_eleve) et la publique du relais. Réponse : JSON, ou les octets d'un fichier
// (en-tête Relais-Type), ou {erreur} avec un statut d'erreur, levée ici comme dropbox.js lève la sienne.

import { appeler } from "./dropbox.js";

// L'indice de l'argument porté par le corps (le texte écrit), -1 : aucun.
export const OPERATIONS = {
  fichier: -1, version: -1, racine: -1, cours: -1, lire: -1, essais: -1,
  erreurs_lire: -1, identites_lire: -1, echeances_lire: -1, coche: -1,
  ecrire: 1, deplacer: -1, presence: 1, journal: 3, contestation: 1,
  erreurs_ecrire: 1, identites_ecrire: 0, echeances_ecrire: 0,
};

const b64 = octets => btoa(String.fromCharCode(...new Uint8Array(octets)));
export const de_b64 = texte => Uint8Array.from(atob(texte.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(-texte.length & 3)), c => c.charCodeAt(0));
const PKCS8_X25519 = de_b64("MC4CAQAwBQYDK2VuBCIEIA==");  // l'en-tête DER d'une clé privée X25519 de 32 octets

export async function sha256(corps) {
  return b64(await crypto.subtle.digest("SHA-256", typeof corps === "string" ? new TextEncoder().encode(corps) : corps ?? new Uint8Array()));
}

// Ce qu'une écriture signe : l'opération, ses arguments (le corps remplacé par null, le rev attendu compris), le sha256 du
// corps, l'heure en ms.
export async function message(operation, args, corps, heure) {
  return new TextEncoder().encode([operation, JSON.stringify(args), await sha256(corps), String(heure)].join("\n"));
}

// La clé HMAC partagée entre la clé privée X25519 ``privee`` (32 octets bruts, ou une CryptoKey) et la publique ``publique``
// (base64).
export async function cle_partagee(privee, publique) {
  const mienne = privee instanceof CryptoKey ? privee
    : await crypto.subtle.importKey("pkcs8", Uint8Array.from([...PKCS8_X25519, ...privee]), { name: "X25519" }, false, ["deriveBits"]);
  const sienne = await crypto.subtle.importKey("raw", de_b64(publique), { name: "X25519" }, false, []);
  const partage = await crypto.subtle.deriveBits({ name: "X25519", public: sienne }, mienne, 256);
  return crypto.subtle.importKey("raw", partage, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

const ascii = texte => texte.replace(/[\u0080-￿]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

// ``adresse`` : celle du Worker (sans « / » final) ; ``publique_relais`` : la publique X25519 du relais (base64).
export function relais(adresse, publique_relais) {
  let signe = null, ecart = 0;  // la clé HMAC de l'élève entré ; l'écart entre l'horloge du relais et celle du poste
  // ``keepalive`` : une option du transport, jamais un argument de l'opération (``Relais-Arg``, que le Worker refuse s'il
  // n'y trouve pas que des chaînes ou null) ; signé, le fetch ne part qu'après ``crypto.subtle`` (asynchrone) : la page qui
  // se ferme ne l'attend pas, keepalive ne sert alors que la page masquée qui survit [FRAS-6]
  const appel = async (operation, args, keepalive = false) => {
    const i = OPERATIONS[operation], corps = i < 0 ? undefined : args[i];
    const signes = [...args];
    if (i >= 0) signes[i] = null;
    for (let essai = 0; ; essai++) {
      const entetes = { "Relais-Arg": ascii(JSON.stringify(signes)), "Content-Type": "text/plain;charset=utf-8" };
      if (signe) {
        const heure = Date.now() + ecart;
        const signature = await crypto.subtle.sign("HMAC", signe.cle, await message(operation, signes, corps, heure));
        Object.assign(entetes, { "Relais-Eleve": signe.publique, "Relais-Heure": String(heure), "Relais-Signature": b64(signature) });
      }
      const r = await appeler(`${adresse}/${operation}`, { method: "POST", headers: entetes, body: corps, keepalive });
      if (r.headers.get("Relais-Type") === "octets") return new Uint8Array(await r.arrayBuffer());
      const rendu = await r.json();
      if (r.ok) return rendu;
      // l'horloge du poste fausse : re-signer aussitôt à l'heure du relais (une seule fois : elle vient d'être rendue)
      if (rendu?.erreur === "heure" && essai === 0) { ecart = rendu.heure - Date.now(); continue; }
      throw new Error(`relais ${operation} : ${rendu?.erreur ?? r.status}`);
    }
  };
  const methodes = Object.fromEntries(Object.keys(OPERATIONS).map(op => [op, (...args) => appel(op, args.map(a => a ?? null))]));
  return Object.assign(methodes, {
    // ``partante`` (une sortie, ``pont_qt.envoyer_temoin``) : l'option keepalive du transport, comme dropbox.js
    presence: (chemin, texte, partante = false) => appel("presence", [chemin ?? null, texte ?? null], partante),
    // L'élève entré (pont_qt.retenir_identite) : son secret X25519 (32 octets, ou en base64) et sa publique ; ses écritures
    // sont signées dès lors.
    signataire: async (secret, publique) => {
      signe = { cle: await cle_partagee(typeof secret === "string" ? de_b64(secret) : secret, publique_relais), publique };
    },
  });
}
