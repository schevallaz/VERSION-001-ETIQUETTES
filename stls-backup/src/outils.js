'use strict';
// Outils communs : dates locales (fuseau du NAS, Europe/Paris), empreintes SHA-256, JSON canonique.
const crypto = require('crypto');

function pad(n){ return String(n).padStart(2, '0'); }
function jourIso(d){ d = d || new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function ajouterJours(iso, n){ const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return jourIso(d); }
function moisIso(iso){ return String(iso).slice(0, 7); }
function finDeMois(mois){ const [a, m] = mois.split('-').map(Number); return jourIso(new Date(a, m, 0)); }
function moisPrecedent(iso){ const [a, m] = iso.split('-').map(Number); const d = new Date(a, m - 2, 1); return d.getFullYear() + '-' + pad(d.getMonth() + 1); }
function horodatage(d){ d = d || new Date(); return jourIso(d) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }

// JSON canonique (clés triées) : deux documents identiques donnent la même empreinte
function canonique(v){
  if(Array.isArray(v)) return '[' + v.map(canonique).join(',') + ']';
  if(v && typeof v === 'object'){ return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonique(v[k])).join(',') + '}'; }
  return JSON.stringify(v === undefined ? null : v);
}
function sha256(buf){ return crypto.createHash('sha256').update(buf).digest('hex'); }
function empreinteDoc(data){ return sha256(Buffer.from(canonique(data), 'utf8')); }

// date de référence d'un document (AAAA-MM-JJ) : premier champ daté trouvé
function premiereDate(obj, chemins){
  for(const c of chemins){
    let v = obj;
    for(const k of c.split('.')){ v = v && typeof v === 'object' ? v[k] : undefined; }
    if(v && typeof v === 'object' && v.$ts) v = new Date(v.$ts[0] * 1000).toISOString();
    if(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  }
  return '';
}
function dansPeriode(d, du, au){ return !!d && (!du || d >= du) && (!au || d <= au); }

module.exports = { pad, jourIso, ajouterJours, moisIso, finDeMois, moisPrecedent, horodatage, canonique, sha256, empreinteDoc, premiereDate, dansPeriode };
