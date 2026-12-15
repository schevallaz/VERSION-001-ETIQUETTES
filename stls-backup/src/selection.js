'use strict';
// Choix des données à sauvegarder : activité d'un jour (quotidienne), données historisées d'une période (BACKUP),
// copie complète de la base (sans les photos).
const { premiereDate, dansPeriode } = require('./outils');

const DATES = {
  bonsLivraison: ['livraison.le', 'annulation.le', 'dateLivraisonPrevue', 'affectation.date', 'createdAt'],
  tourneesPlanifiees: ['date'],
  collectes: ['dateCollecte', 'createdAt', 'creeLe'],
  'collectes/documents': ['le', 'creeLe', 'createdAt'],
  receptions: ['data.exitedAt', 'data.receivedAt', 'data.createdAt', 'createdAt'],
  suppressions: ['le', 'createdAt'],
  derogations: ['le', 'createdAt'],
  sessions: ['vu', 'derniereActivite', 'majLe', 'le'],
  stls_livreur: ['date', 'creeLe'],
  'stls_livreur/evenements': ['dateHeureAppareil']
};
const DATES_DEFAUT = ['le', 'date', 'createdAt', 'creeLe', 'majLe'];

// « bonsLivraison », « stls_livreur/evenements »… : le chemin sans les identifiants (et sans le dépôt)
function cleDe(chemin){
  const s = chemin.split('/'), cols = s.filter((_, i) => i % 2 === 0);
  if(cols[0] === 'stls_depot' && cols.length > 1) return cols.slice(1).join('/');
  return cols.join('/');
}
function dateRef(doc){
  const k = cleDe(doc.path);
  return premiereDate(doc.data || {}, DATES[k] || DATES[k.split('/').pop()] || DATES_DEFAUT) || premiereDate(doc.data || {}, DATES_DEFAUT);
}
// les journaux de suppression sont infalsifiables : ils sont archivés mais jamais purgés
function purgeable(chemin){ const k = cleDe(chemin); return k !== 'suppressions'; }

async function agences(store){ return (await store.listDocs('stls_depot')).filter(d => /^agency_/.test(d.id)); }

// un lien livreur : son document, ses sous-collections, ses photos et signatures
async function lienLivreur(store, token, out){
  const base = 'stls_livreur/' + token, d = await store.getDoc(base);
  if(d) out.docs.push({ path: base, data: d });
  for(const sc of ['tournee', 'bl', 'evenements']) for(const x of await store.listDocs(base + '/' + sc)) out.docs.push({ path: x.path, data: x.data });
  for(const f of await store.listFiles(base + '/')) out.fichiers.push(f.path);
}
function tokensInstance(inst){
  const t = (inst.envois || []).map(e => e && e.token).filter(Boolean);
  if(inst.lienActif && t.indexOf(inst.lienActif) < 0) t.push(inst.lienActif);
  return t;
}
function nouveauLot(){ return { docs: [], fichiers: [] }; }
function dedoublonner(lot){
  const v = {}, f = {};
  lot.docs = lot.docs.filter(d => v[d.path] ? false : (v[d.path] = true));
  lot.fichiers = lot.fichiers.filter(p => f[p] ? false : (f[p] = true));
  return lot;
}

// ----- activité d'un jour : tournées du jour, leurs BL, preuves (POD, photos, signatures), ramasses -----
async function activiteDuJour(store, jour){
  const lot = nouveauLot();
  for(const ag of await agences(store)){
    const p = 'stls_depot/' + ag.id;
    const insts = (await store.listDocs(p + '/tourneesPlanifiees')).filter(d => d.data.date === jour);
    const ids = {}; insts.forEach(i => { ids[i.id] = true; lot.docs.push({ path: i.path, data: i.data }); });
    for(const b of await store.listDocs(p + '/bonsLivraison')){
      const d = b.data, aff = d.affectation || {};
      if(ids[aff.instanceId] || String((d.livraison || {}).le || '').slice(0, 10) === jour || d.dateLivraisonPrevue === jour) lot.docs.push({ path: b.path, data: d });
    }
    for(const c of await store.listDocs(p + '/collectes')){
      if(c.data.dateCollecte === jour || ids[c.data.tourneeInstanceId]){
        lot.docs.push({ path: c.path, data: c.data });
        for(const x of await store.listDocs(c.path + '/documents')) lot.docs.push({ path: x.path, data: x.data });
      }
    }
    for(const x of await store.listDocs(p + '/derogations')) if(String(x.data.le || '').slice(0, 10) === jour) lot.docs.push({ path: x.path, data: x.data });
    for(const i of insts) for(const t of tokensInstance(i.data)) await lienLivreur(store, t, lot);
  }
  return dedoublonner(lot);
}

// ----- copie complète de la base (sans photos) : pour repartir après une perte -----
async function baseComplete(store, exclure){
  const lot = nouveauLot();
  async function parcourir(colPath){
    for(const d of await store.listDocs(colPath)){
      lot.docs.push({ path: d.path, data: d.data });
      for(const sc of await store.listSubcollections(d.path)) await parcourir(d.path + '/' + sc);
    }
  }
  for(const c of await store.listRootCollections()) if(!exclure.some(e => c === e || c.indexOf(e) === 0)) await parcourir(c);
  return dedoublonner(lot);
}

// ----- données historisées d'une période (BACKUP) -----
// perimetre : { bl_tournees, preuves, sorties, journaux } (vrai/faux)
async function historisees(store, du, au, perimetre){
  const lot = nouveauLot(), P = perimetre || {};
  for(const ag of await agences(store)){
    const p = 'stls_depot/' + ag.id;
    const insts = (await store.listDocs(p + '/tourneesPlanifiees')).filter(d => ['terminee', 'annulee'].indexOf(d.data.statut) >= 0 && dansPeriode(d.data.date, du, au));
    if(P.bl_tournees){
      insts.forEach(i => lot.docs.push({ path: i.path, data: i.data }));
      const blArch = {};
      for(const b of await store.listDocs(p + '/bonsLivraison')){
        if(['livre', 'retourne', 'annule'].indexOf(b.data.statut) >= 0 && dansPeriode(dateRef(b), du, au)){ lot.docs.push({ path: b.path, data: b.data }); blArch[b.id] = true; }
      }
      for(const c of await store.listDocs(p + '/collectes')){
        const fini = c.data.statutCollecte === 'effectuee' || (c.data.resultBlNumero && blArch[c.data.resultBlNumero]);
        if(fini && dansPeriode(dateRef(c), du, au)){
          lot.docs.push({ path: c.path, data: c.data });
          for(const x of await store.listDocs(c.path + '/documents')) lot.docs.push({ path: x.path, data: x.data });
        }
      }
    }
    if(P.preuves) for(const i of insts) for(const t of tokensInstance(i.data)) await lienLivreur(store, t, lot);
    if(P.sorties){
      for(const r of await store.listDocs(p + '/receptions')){
        const sortie = String(((r.data || {}).data || {}).exitedAt || '').slice(0, 10);
        if(sortie && dansPeriode(sortie, du, au)) lot.docs.push({ path: r.path, data: r.data });
      }
    }
    if(P.journaux){
      for(const sc of ['suppressions', 'derogations']) for(const x of await store.listDocs(p + '/' + sc)) if(dansPeriode(dateRef(x), du, au)) lot.docs.push({ path: x.path, data: x.data });
    }
  }
  if(P.journaux) for(const x of await store.listDocs('stls_depot/global/sessions')) if(dansPeriode(dateRef(x), du, au)) lot.docs.push({ path: x.path, data: x.data });
  return dedoublonner(lot);
}

module.exports = { cleDe, dateRef, purgeable, activiteDuJour, baseComplete, historisees, tokensInstance };
