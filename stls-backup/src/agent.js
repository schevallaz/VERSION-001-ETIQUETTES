'use strict';
// Agent de sauvegarde du TMS STLS, sur le NAS.
// - chaque minute : signe de vie (stls_backup/etat), contrôle du disque, sauvegarde quotidienne à l'heure réglée
//   (rattrapée si le NAS était éteint), BACKUP automatique du mois écoulé le 1er du mois (archive seulement, jamais de purge) ;
// - en continu : exécute les demandes du TMS (stls_backup_demandes) : sauvegarde, BACKUP, purge confirmée, restauration, contrôle.
// Réglages lus dans stls_backup/config (Paramètres › Sauvegardes du TMS).
const fs = require('fs');
const path = require('path');
const O = require('./outils');
const OP = require('./operations');

function creerAgent(store, opts){
  const racine = opts.racine || '/backup';
  let occupe = null, cfg = OP.fusionConfig(null), dernierEchec = {}, arret = false;
  const log = (...a) => { if(!opts.silencieux) console.log(O.horodatage(), ...a); };

  async function lireConfig(){
    try{ cfg = OP.fusionConfig(await store.getDoc('stls_backup/config')); }catch(e){ log('config illisible', e.message); }
    return cfg;
  }
  async function etat(patch){
    let disque;
    try{ disque = OP.verifierDisque(OP.dossierCible(racine, cfg)); }catch(e){ disque = { ok: false, message: e.message }; }
    const e = Object.assign({ agentVersion: OP.VERSION, vu: new Date().toISOString(), dossier: cfg.dossier, heure: cfg.heure, disque, enCours: occupe || '' }, patch || {});
    try{ await store.setDoc('stls_backup/etat', e, true); }catch(err){ log('etat', err.message); }
    return disque;
  }
  async function publierListe(){
    try{ await store.setDoc('stls_backup/archives', { fichiers: OP.lister(racine, cfg), majLe: new Date().toISOString() }, false); }catch(e){ log('liste', e.message); }
  }
  async function executer(libelle, fn){
    if(occupe) return null;
    occupe = libelle; await etat();
    try{ return await fn(); }
    finally{ occupe = null; await publierListe(); await etat(); }
  }
  function heureDue(jour){ const [h, m] = String(cfg.heure || '23:00').split(':').map(Number); const d = new Date(jour + 'T00:00:00'); d.setHours(h || 0, m || 0, 0, 0); return d; }
  function existe(nom){ try{ return fs.existsSync(path.join(OP.dossierCible(racine, cfg), nom)); }catch(e){ return false; } }
  function peutReessayer(cle, minutes){ return !dernierEchec[cle] || Date.now() - dernierEchec[cle] > minutes * 60000; }

  // sauvegardes dues : quotidienne (avec rattrapage des 3 derniers jours) puis BACKUP mensuel automatique
  async function planifier(){
    const maintenant = opts.maintenant ? opts.maintenant() : new Date(), auj = O.jourIso(maintenant);
    for(let k = 3; k >= 0; k--){
      const jour = O.ajouterJours(auj, -k);
      if(maintenant < heureDue(jour) || existe('daily_' + jour + '.zip') || !peutReessayer('q' + jour, 15)) continue;
      try{
        const info = await executer('Sauvegarde quotidienne du ' + jour, () => OP.quotidienne(store, racine, cfg, jour, k ? 'agent (rattrapage)' : 'agent'));
        if(info){ await etat({ derniereQuotidienne: { jour, fichier: info.nom, le: new Date().toISOString(), ok: true } }); log('quotidienne', info.nom); }
      }catch(e){ dernierEchec['q' + jour] = Date.now(); await etat({ derniereErreur: { le: new Date().toISOString(), message: e.message, operation: 'quotidienne ' + jour } }); log('quotidienne en échec', jour, e.message); }
    }
    if(cfg.backupMensuelAuto){
      const mois = O.moisPrecedent(auj), du = mois + '-01', au = O.finDeMois(mois);
      const fait = OP.lister(racine, cfg).some(a => a.type === 'backup' && a.du <= du && a.au >= au);
      if(!fait && maintenant >= heureDue(auj.slice(0, 8) + '01') && peutReessayer('m' + mois, 60)){
        try{ await executer('BACKUP automatique de ' + mois, () => OP.backup(store, racine, cfg, du, au, null, 'agent (fin de mois)')); log('backup mensuel', mois); }
        catch(e){ dernierEchec['m' + mois] = Date.now(); await etat({ derniereErreur: { le: new Date().toISOString(), message: e.message, operation: 'BACKUP ' + mois } }); log('backup mensuel en échec', e.message); }
      }
    }
  }

  // demandes du TMS, une à la fois, dans l'ordre
  async function traiterDemandes(){
    if(occupe) return;
    let liste;
    try{ liste = await store.listWhere('stls_backup_demandes', 'statut', '==', 'en_attente'); }catch(e){ log('demandes', e.message); return; }
    liste.sort((a, b) => String(a.data.demandeLe || '').localeCompare(String(b.data.demandeLe || '')));
    for(const d of liste){
      const q = d.data, ref = 'stls_backup_demandes/' + d.id, par = q.par || 'TMS';
      await store.setDoc(ref, { statut: 'en_cours', debut: new Date().toISOString() }, true);
      let resultat = null, erreur = '';
      try{
        if(q.type === 'quotidienne') resultat = await executer('Sauvegarde du ' + (q.jour || O.jourIso()) + ' (demandée)', () => OP.quotidienne(store, racine, cfg, q.jour || O.jourIso(), par));
        else if(q.type === 'backup') resultat = await executer('BACKUP du ' + q.du + ' au ' + q.au, () => OP.backup(store, racine, cfg, q.du, q.au, q.perimetre || null, par));
        else if(q.type === 'purge'){
          if(q.confirmation !== 'PURGER') throw new Error('purge non confirmée');
          resultat = await executer('Purge ' + q.fichier, () => OP.purge(store, racine, cfg, q.fichier, par));
        }
        else if(q.type === 'restauration'){
          if(q.confirmation !== 'RESTAURER') throw new Error('restauration non confirmée');
          resultat = await executer('Restauration ' + q.fichier, () => OP.restauration(store, racine, cfg, q.fichier, { mode: q.mode, du: q.du, au: q.au }, par));
        }
        else if(q.type === 'controle') resultat = await executer('Contrôle des archives', () => OP.controle(store, racine, cfg, q.fichier || '', par));
        else if(q.type === 'liste'){ await publierListe(); resultat = { ok: true }; }
        else throw new Error('demande inconnue : ' + q.type);
      }catch(e){ erreur = e.message || String(e); }
      if(resultat === null && !erreur){ await store.setDoc(ref, { statut: 'en_attente' }, true); break; }   // une autre opération tournait : on la reprendra
      await store.setDoc(ref, { statut: erreur ? 'erreur' : 'termine', fin: new Date().toISOString(), message: erreur, resultat: resultat ? JSON.parse(JSON.stringify(resultat)) : null }, true);
      log('demande', q.type, erreur || 'ok');
    }
  }

  async function cycle(){
    await lireConfig();
    const disque = await etat({ prochaineQuotidienne: heureDue(O.jourIso()).toISOString() });
    if(disque.ok) await planifier();
  }
  async function demarrer(){
    log('agent de sauvegarde', OP.VERSION, '— dossier', racine);
    await lireConfig(); await publierListe(); await cycle();
    const boucle = async () => { if(arret) return; try{ await traiterDemandes(); }catch(e){ log('demandes', e.message); } setTimeout(boucle, 15000); };
    const boucleMinute = async () => { if(arret) return; try{ await cycle(); }catch(e){ log('cycle', e.message); } setTimeout(boucleMinute, 60000); };
    setTimeout(boucle, 2000); setTimeout(boucleMinute, 60000);
    // contrôle d'intégrité de toutes les archives chaque dimanche à l'heure de la sauvegarde + 1 h
    setInterval(async () => { const d = new Date(); if(d.getDay() === 0 && d.getHours() === ((+String(cfg.heure).split(':')[0] + 1) % 24) && d.getMinutes() === 0) try{ await executer('Contrôle hebdomadaire', () => OP.controle(store, racine, cfg, '', 'agent (hebdomadaire)')); }catch(e){} }, 60000);
  }
  return { demarrer, cycle, planifier, traiterDemandes, lireConfig, publierListe, arreter: () => { arret = true; }, etat: () => occupe };
}

if(require.main === module){
  const { creer } = require('./store-firebase');
  const store = creer({ bucket: process.env.STORAGE_BUCKET || 'gestion-depot-de9a4.firebasestorage.app' });
  creerAgent(store, { racine: process.env.BACKUP_ROOT || '/backup' }).demarrer().catch(e => { console.error(e); process.exit(1); });
}
module.exports = { creerAgent };
