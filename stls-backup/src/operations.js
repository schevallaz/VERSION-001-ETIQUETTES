'use strict';
// Opérations de sauvegarde : quotidienne, BACKUP par période, purge (seulement sur demande confirmée), restauration,
// contrôle d'intégrité, liste des archives. Chaque opération est journalisée (stls_backup_journal).
const fs = require('fs');
const path = require('path');
const O = require('./outils');
const S = require('./selection');
const A = require('./archive');

const VERSION = '1.0.0';
const CONFIG_DEFAUT = {
  heure: '23:00', dossier: 'STLS',
  perimetre: { bl_tournees: true, preuves: true, sorties: true, journaux: true },
  instantaneComplet: true, backupMensuelAuto: true, conserverQuotidiennesJours: 90
};
const EXCLUS_BASE = ['stls_backup'];   // les collections de l'agent lui-même ne sont pas sauvegardées dans la copie complète

function fusionConfig(c){
  c = c || {};
  return Object.assign({}, CONFIG_DEFAUT, c, { perimetre: Object.assign({}, CONFIG_DEFAUT.perimetre, c.perimetre || {}) });
}
// dossier de destination : toujours sous la racine montée dans le conteneur (le NAS)
function dossierCible(racine, cfg){
  const sous = String(cfg.dossier || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const d = path.resolve(racine, sous);
  if(d !== path.resolve(racine) && d.indexOf(path.resolve(racine) + path.sep) !== 0) throw new Error('dossier « ' + cfg.dossier + ' » hors de la zone de sauvegarde');
  return d;
}
// disque disponible et inscriptible ?
function verifierDisque(dossier){
  try{
    fs.mkdirSync(dossier, { recursive: true });
    const t = path.join(dossier, '.test-ecriture'); fs.writeFileSync(t, String(Date.now())); fs.unlinkSync(t);
    let libre = null, total = null;
    try{ const s = fs.statfsSync(dossier); libre = s.bavail * s.bsize; total = s.blocks * s.bsize; }catch(e){}
    return { ok: true, message: '', libre, total };
  }catch(e){ return { ok: false, message: 'Disque de sauvegarde indisponible : ' + (e.code || '') + ' ' + e.message, libre: null, total: null }; }
}
function typeMime(p){ return /\.png$/i.test(p) ? 'image/png' : (/\.pdf$/i.test(p) ? 'application/pdf' : (/\.jpe?g$/i.test(p) ? 'image/jpeg' : 'application/octet-stream')); }
function nomLibre(dossier, base){
  let n = base + '.zip', i = 2;
  while(fs.existsSync(path.join(dossier, n))) n = base + '_' + (i++) + '.zip';
  return n;
}
function nomBackup(du, au){
  if(du.slice(8) === '01' && au === O.finDeMois(du.slice(0, 7))) return 'backup_' + du.slice(0, 7);
  return 'backup_' + du + '_au_' + au;
}

async function journal(store, e){
  try{ await store.addDoc('stls_backup_journal', Object.assign({ agentVersion: VERSION }, e)); }catch(err){ console.error('journal', err.message); }
}
async function telechargerFichiers(store, chemins){
  const out = [], manquants = [];
  for(const p of chemins){ try{ out.push({ path: p, buf: await store.download(p) }); }catch(e){ manquants.push(p); } }
  return { out, manquants };
}

// ---------- sauvegarde quotidienne : activité du jour (POD, tournées, BL, événements) + copie complète de la base ----------
async function quotidienne(store, racine, cfg, jour, par){
  const debut = O.horodatage(), dossier = dossierCible(racine, cfg);
  const disque = verifierDisque(dossier);
  if(!disque.ok){ await journal(store, { type: 'quotidienne', jour, debut, fin: O.horodatage(), par, resultat: 'erreur', message: disque.message }); throw new Error(disque.message); }
  const lot = await S.activiteDuJour(store, jour);
  const docs = lot.docs.map(d => Object.assign({ section: 'jour' }, d));
  if(cfg.instantaneComplet){ const b = await S.baseComplete(store, EXCLUS_BASE); b.docs.forEach(d => docs.push(Object.assign({ section: 'base' }, d))); }
  const f = await telechargerFichiers(store, lot.fichiers);
  const nom = 'daily_' + jour + '.zip';
  if(fs.existsSync(path.join(dossier, nom))) ['', '.sha256', '.info.json'].forEach(s => { try{ fs.unlinkSync(path.join(dossier, nom + s)); }catch(e){} });
  const info = await A.ecrire(dossier, nom, { type: 'quotidienne', jour, cree: new Date().toISOString(), par, agentVersion: VERSION, instantaneComplet: !!cfg.instantaneComplet }, docs, f.out.map(x => Object.assign({ section: 'jour' }, x)));
  const ret = retention(dossier, cfg);
  await journal(store, { type: 'quotidienne', jour, debut, fin: O.horodatage(), par, resultat: f.manquants.length ? 'avertissement' : 'ok', fichier: nom, sha256: info.sha256, taille: info.taille,
    contenu: info.comptes, nbFichiers: info.nbFichiers, message: (f.manquants.length ? f.manquants.length + ' photo(s) introuvable(s) dans Storage' : '') + (ret ? (f.manquants.length ? ' ; ' : '') + ret + ' ancienne(s) quotidienne(s) supprimée(s) du disque' : '') });
  return info;
}
// les anciennes sauvegardes quotidiennes (pas les BACKUP) sont retirées du disque au-delà de la durée de conservation
function retention(dossier, cfg){
  const n = +cfg.conserverQuotidiennesJours || 0; if(!(n > 0)) return 0;
  const limite = O.ajouterJours(O.jourIso(), -n); let k = 0;
  for(const f of fs.readdirSync(dossier)){
    const m = /^daily_(\d{4}-\d{2}-\d{2})(_\d+)?\.zip$/.exec(f);
    if(m && m[1] < limite){ ['', '.sha256', '.info.json'].forEach(s => { try{ fs.unlinkSync(path.join(dossier, f + s)); }catch(e){} }); k++; }
  }
  return k;
}

// ---------- BACKUP : données historisées d'une période ----------
async function backup(store, racine, cfg, du, au, perimetre, par){
  const debut = O.horodatage(), dossier = dossierCible(racine, cfg);
  if(!du || !au || du > au) throw new Error('période invalide');
  const disque = verifierDisque(dossier);
  if(!disque.ok){ await journal(store, { type: 'backup', du, au, debut, fin: O.horodatage(), par, resultat: 'erreur', message: disque.message }); throw new Error(disque.message); }
  const P = Object.assign({}, cfg.perimetre, perimetre || {});
  const lot = await S.historisees(store, du, au, P);
  const f = await telechargerFichiers(store, lot.fichiers);
  const nom = nomLibre(dossier, nomBackup(du, au));
  const info = await A.ecrire(dossier, nom, { type: 'backup', du, au, perimetre: P, cree: new Date().toISOString(), par, agentVersion: VERSION },
    lot.docs.map(d => Object.assign({ section: 'archive' }, d)), f.out.map(x => Object.assign({ section: 'archive' }, x)));
  // contrôle immédiat : une archive illisible ne doit jamais servir à purger
  const ctl = await A.controler(dossier, nom);
  majInfo(dossier, nom, { controleLe: new Date().toISOString(), controleOk: ctl.ok });
  await journal(store, { type: 'backup', du, au, debut, fin: O.horodatage(), par, resultat: ctl.ok ? (f.manquants.length ? 'avertissement' : 'ok') : 'erreur', fichier: nom, sha256: info.sha256, taille: info.taille,
    contenu: info.comptes, nbFichiers: info.nbFichiers, perimetre: P, message: (ctl.ok ? '' : 'contrôle après écriture : ' + ctl.erreurs.join(' ; ')) + (f.manquants.length ? ' ' + f.manquants.length + ' photo(s) introuvable(s)' : '') });
  if(!ctl.ok) throw new Error('archive écrite mais contrôle en échec : ' + ctl.erreurs.join(' ; '));
  return Object.assign(info, { controleOk: true });
}
function majInfo(dossier, nom, patch){
  const f = path.join(dossier, nom + '.info.json');
  try{ const i = JSON.parse(fs.readFileSync(f, 'utf8')); fs.writeFileSync(f, JSON.stringify(Object.assign(i, patch), null, 1)); }catch(e){}
}

// ---------- PURGE : uniquement sur demande confirmée, seulement ce qui n'a pas changé depuis l'archive ----------
async function purge(store, racine, cfg, nom, par){
  const debut = O.horodatage(), dossier = dossierCible(racine, cfg);
  const ctl = await A.controler(dossier, nom);
  if(!ctl.ok){ await journal(store, { type: 'purge', fichier: nom, debut, fin: O.horodatage(), par, resultat: 'erreur', message: 'archive non conforme : ' + ctl.erreurs.join(' ; ') }); throw new Error('archive non conforme, purge refusée'); }
  const a = await A.lire(dossier, nom);
  if(a.manifest.type !== 'backup') throw new Error('seule une archive BACKUP peut servir à purger');
  const r = { supprimes: {}, modifies: [], absents: 0, conserves: 0, fichiersSupprimes: 0 };
  const docs = a.manifest.documents.filter(d => d.purgeable).sort((x, y) => y.path.split('/').length - x.path.split('/').length);
  for(const d of docs){
    const cur = await store.getDoc(d.path);
    if(!cur){ r.absents++; continue; }
    if(O.empreinteDoc(cur) !== d.sha){ r.modifies.push(d.path); continue; }   // modifié depuis l'archive : on le garde
    await store.deleteDoc(d.path);
    const k = S.cleDe(d.path); r.supprimes[k] = (r.supprimes[k] || 0) + 1;
  }
  r.conserves = a.manifest.documents.length - docs.length;
  for(const f of a.manifest.fichiers.filter(x => x.purgeable)){ try{ if(await store.fileExists(f.path)){ await store.deleteFile(f.path); r.fichiersSupprimes++; } }catch(e){} }
  majInfo(dossier, nom, { purgeLe: new Date().toISOString(), purgePar: par });
  await journal(store, { type: 'purge', fichier: nom, du: a.manifest.du, au: a.manifest.au, debut, fin: O.horodatage(), par, resultat: r.modifies.length ? 'avertissement' : 'ok', contenu: r.supprimes,
    message: r.modifies.length + ' document(s) modifié(s) depuis l\'archive conservé(s) ; ' + r.absents + ' déjà absent(s) ; ' + r.fichiersSupprimes + ' photo(s) supprimée(s)' + (r.conserves ? ' ; ' + r.conserves + ' journal(aux) non purgeable(s) conservé(s)' : ''), modifies: r.modifies.slice(0, 50) });
  return r;
}

// ---------- RESTAURATION : complète ou par période, fusion (ajoute ce qui manque) ou écrasement ----------
async function restauration(store, racine, cfg, nom, opts, par){
  const debut = O.horodatage(), dossier = dossierCible(racine, cfg), mode = opts.mode === 'ecrasement' ? 'ecrasement' : 'fusion';
  const ctl = await A.controler(dossier, nom);
  if(!ctl.ok){ await journal(store, { type: 'restauration', fichier: nom, debut, fin: O.horodatage(), par, resultat: 'erreur', message: 'archive non conforme : ' + ctl.erreurs.join(' ; ') }); throw new Error('archive non conforme, restauration refusée'); }
  const a = await A.lire(dossier, nom);
  // un même document peut figurer dans l'activité du jour et dans la copie complète : on le garde une fois
  const vus = {}; let docs = a.docs.filter(d => vus[d.path] ? false : (vus[d.path] = true));
  if(opts.du || opts.au){
    const garde = {};
    docs.forEach(d => { const dt = S.dateRef(d); if(dt && O.dansPeriode(dt, opts.du, opts.au)) garde[d.path] = true; });
    docs.forEach(d => { if(!garde[d.path] && !S.dateRef(d) && Object.keys(garde).some(g => d.path.indexOf(g + '/') === 0)) garde[d.path] = true; });
    docs = docs.filter(d => garde[d.path]);
  }
  const r = { mode, parCle: {}, ecrits: 0, ignores: 0, fichiersEcrits: 0, fichiersIgnores: 0 };
  // parents avant enfants
  docs.sort((x, y) => x.path.split('/').length - y.path.split('/').length);
  for(const d of docs){
    const k = S.cleDe(d.path), c = r.parCle[k] = r.parCle[k] || { archive: 0, restaures: 0, ignores: 0, presentsApres: 0 };
    c.archive++;
    const existe = !!(await store.getDoc(d.path));
    if(existe && mode === 'fusion'){ c.ignores++; r.ignores++; continue; }
    await store.setDoc(d.path, d.data, false); c.restaures++; r.ecrits++;
  }
  const tokens = {}; docs.forEach(d => { const m = /^stls_livreur\/([^/]+)$/.exec(d.path); if(m) tokens[m[1]] = true; });
  for(const p of Object.keys(a.fichiers)){
    const m = /^stls_livreur\/([^/]+)\//.exec(p);
    if((opts.du || opts.au) && !(m && tokens[m[1]])) continue;
    if(mode === 'fusion' && await store.fileExists(p)){ r.fichiersIgnores++; continue; }
    await store.upload(p, a.fichiers[p], typeMime(p)); r.fichiersEcrits++;
  }
  r.integrite = await verifierIntegrite(store, docs, r);
  await journal(store, { type: 'restauration', fichier: nom, mode, du: opts.du || '', au: opts.au || '', debut, fin: O.horodatage(), par,
    resultat: r.integrite.anomalies.length ? 'avertissement' : 'ok', contenu: Object.keys(r.parCle).reduce((o, k) => { o[k] = r.parCle[k].restaures; return o; }, {}),
    message: r.ecrits + ' document(s) écrit(s), ' + r.ignores + ' déjà présent(s) conservé(s), ' + r.fichiersEcrits + ' photo(s) remise(s) ; intégrité : ' + (r.integrite.anomalies.length ? r.integrite.anomalies.length + ' anomalie(s)' : 'OK'),
    rapport: { parCle: r.parCle, anomalies: r.integrite.anomalies.slice(0, 100) } });
  return r;
}
// après restauration : chaque document est-il bien en base, et ses références tiennent-elles ?
async function verifierIntegrite(store, docs, r){
  const anomalies = [], cache = {};
  const existe = async p => (p in cache) ? cache[p] : (cache[p] = !!(await store.getDoc(p)));
  for(const d of docs){
    const k = S.cleDe(d.path);
    if(await existe(d.path)) r.parCle[k].presentsApres++; else anomalies.push('absent après restauration : ' + d.path);
    const s = d.path.split('/'), agence = s[0] === 'stls_depot' ? 'stls_depot/' + s[1] : '';
    const x = d.data || {};
    if(k === 'bonsLivraison' && x.affectation && x.affectation.instanceId && !(await existe(agence + '/tourneesPlanifiees/' + x.affectation.instanceId)))
      anomalies.push('BL ' + (x.numero || s[3]) + ' : tournée ' + x.affectation.instanceId + ' introuvable');
    if(k === 'tourneesPlanifiees') for(const t of S.tokensInstance(x)) if(!(await existe('stls_livreur/' + t))) anomalies.push('tournée ' + (x.tourneeId || s[3]) + ' du ' + x.date + ' : lien chauffeur ' + t.slice(0, 6) + '… introuvable');
    if(k === 'stls_livreur/evenements'){ const f = x.photoPath || x.signaturePath; if(f && !(await store.fileExists(f))) anomalies.push('preuve ' + (x.bl || '') + ' ' + x.type + ' : fichier ' + f + ' absent de Storage'); }
    if(k === 'receptions'){ const bl = ((x.data || {}).bonLivraisonId) || ''; if(bl && bl !== 'partiel' && !(await existe(agence + '/bonsLivraison/' + bl))) anomalies.push('commande ' + (((x.data || {}).labelNumber) || s[3]) + ' : BL ' + bl + ' introuvable'); }
  }
  return { anomalies };
}

// ---------- liste des archives présentes sur le disque ----------
function lister(racine, cfg){
  const dossier = dossierCible(racine, cfg), out = [];
  if(!fs.existsSync(dossier)) return out;
  for(const f of fs.readdirSync(dossier)){
    if(!/\.zip$/.test(f)) continue;
    let i = null;
    try{ i = JSON.parse(fs.readFileSync(path.join(dossier, f + '.info.json'), 'utf8')); }catch(e){ i = { nom: f, type: /^daily_/.test(f) ? 'quotidienne' : (/^backup_/.test(f) ? 'backup' : 'inconnu'), sansResume: true }; }
    try{ const st = fs.statSync(path.join(dossier, f)); i.taille = st.size; if(!i.cree) i.cree = st.mtime.toISOString(); }catch(e){}
    i.nom = f; out.push(i);
  }
  return out.sort((a, b) => String(b.cree).localeCompare(String(a.cree)));
}
async function controle(store, racine, cfg, nom, par){
  const dossier = dossierCible(racine, cfg), noms = nom ? [nom] : lister(racine, cfg).map(x => x.nom), res = [];
  for(const n of noms){ const c = await A.controler(dossier, n); majInfo(dossier, n, { controleLe: new Date().toISOString(), controleOk: c.ok, controleErreurs: c.erreurs }); res.push(c); }
  const ko = res.filter(c => !c.ok);
  await journal(store, { type: 'controle', fichier: nom || '(toutes)', debut: O.horodatage(), fin: O.horodatage(), par, resultat: ko.length ? 'erreur' : 'ok',
    message: res.length + ' archive(s) contrôlée(s)' + (ko.length ? ', ' + ko.length + ' corrompue(s) : ' + ko.map(c => c.nom + ' (' + c.erreurs.join(', ') + ')').join(' ; ') : ', toutes conformes') });
  return res;
}

module.exports = { VERSION, CONFIG_DEFAUT, fusionConfig, dossierCible, verifierDisque, quotidienne, backup, purge, restauration, lister, controle, nomBackup, journal };
