'use strict';
// Tests de l'agent contre un faux Firestore/Storage en mémoire et un dossier temporaire.
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { creer } = require('./store-memoire');
const OP = require('../src/operations'), A = require('../src/archive');
const { creerAgent } = require('../src/agent');

function jeu(){
  const s = creer(), D = (p, d) => s._docs.set(p, d), ag = 'stls_depot/agency_83';
  D('stls_depot/global', { globalSecurity: { accounts: {} } });
  D('stls_depot/global/sessions/s1', { vu: '2026-11-02T10:00:00Z', uid: 'u1' });
  D('stls_depot/agency_83', { nom: 'STLS 83' });
  D(ag + '/tourneesPlanifiees/I1', { id: 'I1', tourneeId: 'T83A', date: '2026-11-14', statut: 'terminee', envois: [{ token: 'TOK1' }], lienActif: '' });
  D(ag + '/tourneesPlanifiees/I2', { id: 'I2', tourneeId: 'T83A', date: '2026-12-15', statut: 'en_cours', lienActif: 'TOK2', envois: [{ token: 'TOK2' }] });
  D(ag + '/tourneesPlanifiees/I3', { id: 'I3', tourneeId: 'T83B', date: '2026-11-20', statut: 'brouillon' });
  D(ag + '/bonsLivraison/B1', { numero: 'B1', statut: 'livre', contremarque: 'DUPONT', affectation: { instanceId: 'I1' }, livraison: { le: '2026-11-14T09:10:00Z' } });
  D(ag + '/bonsLivraison/B2', { numero: 'B2', statut: 'affecte_tournee', affectation: { instanceId: 'I2' }, dateLivraisonPrevue: '2026-12-15' });
  D(ag + '/bonsLivraison/B3', { numero: 'B3', statut: 'annule', annulation: { le: '2026-11-05T08:00:00Z' } });
  D(ag + '/bonsLivraison/B4', { numero: 'B4', statut: 'valide_pour_tournee', dateLivraisonPrevue: '2026-11-25' });
  D(ag + '/collectes/C1', { numero: 'C1', statutCollecte: 'effectuee', dateCollecte: '2026-11-14' });
  D(ag + '/collectes/C1/documents/D1', { le: '2026-11-13T10:00:00Z', type: 'autorisation' });
  D(ag + '/receptions/R1', { id: 'R1', data: { labelNumber: 'ST001', exitedAt: '2026-11-10T15:00:00Z', bonLivraisonId: 'B1' } });
  D(ag + '/receptions/R2', { id: 'R2', data: { labelNumber: 'ST002', receivedAt: '2026-11-01T10:00:00Z' } });
  D(ag + '/suppressions/S1', { le: '2026-11-03T10:00:00Z', motif: 'doublon' });
  D(ag + '/derogations/G1', { le: '2026-11-14T08:00:00Z', bl: 'B1' });
  D('stls_livreur/TOK1', { instanceId: 'I1', agence: '83', date: '2026-11-14' });
  D('stls_livreur/TOK1/tournee/main', { version: 3 });
  D('stls_livreur/TOK1/evenements/E1', { type: 'photo_livraison', bl: 'B1', photoPath: 'stls_livreur/TOK1/preuves/E1.jpg', dateHeureAppareil: '2026-11-14T09:05:00Z', when: { $ts: [1763110000, 0] } });
  D('stls_livreur/TOK2', { instanceId: 'I2', agence: '83', date: '2026-12-15' });
  D('stls_livreur/TOK2/evenements/E2', { type: 'photo_quai', bl: 'depot', photoPath: 'stls_livreur/TOK2/preuves/E2.jpg', dateHeureAppareil: '2026-12-15T07:58:00Z' });
  s._files.set('stls_livreur/TOK1/preuves/E1.jpg', Buffer.from('JPEG-E1'));
  s._files.set('stls_livreur/TOK2/preuves/E2.jpg', Buffer.from('JPEG-E2'));
  return s;
}
const journalDe = (s, type) => [...s._docs.entries()].filter(([k, v]) => k.startsWith('stls_backup_journal/') && v.type === type).map(([, v]) => v);

(async () => {
  const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'stlsb-')), cfg = OP.fusionConfig({ dossier: 'STLS' }), dossier = path.join(racine, 'STLS');
  let s = jeu();

  // 1. quotidienne
  const q = await OP.quotidienne(s, racine, cfg, '2026-12-15', 'test');
  assert.strictEqual(q.nom, 'daily_2026-12-15.zip');
  assert.ok(fs.existsSync(path.join(dossier, q.nom + '.sha256')));
  const lq = await A.lire(dossier, q.nom);
  const jour = lq.docs.filter(d => d.section === 'jour').map(d => d.path);
  assert.ok(jour.includes('stls_depot/agency_83/tourneesPlanifiees/I2') && jour.includes('stls_depot/agency_83/bonsLivraison/B2') && jour.includes('stls_livreur/TOK2/evenements/E2'));
  assert.ok(!jour.includes('stls_depot/agency_83/bonsLivraison/B1'));
  assert.ok(lq.fichiers['stls_livreur/TOK2/preuves/E2.jpg']);
  assert.ok(lq.docs.filter(d => d.section === 'base').length >= 20, 'copie complète');
  console.log('1. quotidienne OK —', q.nbDocuments, 'documents,', q.nbFichiers, 'photo(s)');

  // 2. BACKUP novembre
  const b = await OP.backup(s, racine, cfg, '2026-11-01', '2026-11-30', null, 'test');
  assert.strictEqual(b.nom, 'backup_2026-11.zip');
  const lb = await A.lire(dossier, b.nom), pb = lb.docs.map(d => d.path.replace('stls_depot/agency_83/', ''));
  ['tourneesPlanifiees/I1', 'bonsLivraison/B1', 'bonsLivraison/B3', 'collectes/C1', 'collectes/C1/documents/D1', 'receptions/R1', 'suppressions/S1', 'derogations/G1', 'stls_depot/global/sessions/s1', 'stls_livreur/TOK1', 'stls_livreur/TOK1/evenements/E1', 'stls_livreur/TOK1/tournee/main']
    .forEach(p => assert.ok(pb.includes(p), 'archivé : ' + p));
  ['tourneesPlanifiees/I3', 'bonsLivraison/B4', 'receptions/R2', 'tourneesPlanifiees/I2'].forEach(p => assert.ok(!pb.includes(p), 'pas archivé : ' + p));
  assert.ok(lb.fichiers['stls_livreur/TOK1/preuves/E1.jpg']);
  assert.deepStrictEqual(lb.docs.find(d => d.path.endsWith('E1')).data.when, { $ts: [1763110000, 0] });
  console.log('2. BACKUP OK —', JSON.stringify(b.comptes));

  // 3. contrôle d'intégrité, puis archive corrompue
  assert.ok((await A.controler(dossier, b.nom)).ok);
  fs.copyFileSync(path.join(dossier, b.nom), path.join(dossier, 'copie.zip')); fs.copyFileSync(path.join(dossier, b.nom + '.sha256'), path.join(dossier, 'copie.zip.sha256'));
  const buf = fs.readFileSync(path.join(dossier, 'copie.zip')); buf[Math.floor(buf.length / 2)] ^= 0xff; fs.writeFileSync(path.join(dossier, 'copie.zip'), buf);
  const c2 = await A.controler(dossier, 'copie.zip'); assert.ok(!c2.ok);
  console.log('3. contrôle OK — corruption détectée :', c2.erreurs[0]);
  ['', '.sha256'].forEach(x => fs.unlinkSync(path.join(dossier, 'copie.zip' + x)));

  // 4. purge : B3 modifié depuis l'archive est gardé, le journal des suppressions jamais purgé
  s._docs.get('stls_depot/agency_83/bonsLivraison/B3').note = 'modifié après archive';
  const pr = await OP.purge(s, racine, cfg, b.nom, 'test');
  assert.ok(!s._docs.has('stls_depot/agency_83/bonsLivraison/B1') && !s._docs.has('stls_livreur/TOK1/evenements/E1') && !s._files.has('stls_livreur/TOK1/preuves/E1.jpg'));
  assert.ok(s._docs.has('stls_depot/agency_83/bonsLivraison/B3') && s._docs.has('stls_depot/agency_83/suppressions/S1'));
  assert.ok(s._docs.has('stls_depot/agency_83/bonsLivraison/B4') && s._docs.has('stls_depot/agency_83/tourneesPlanifiees/I2'));
  console.log('4. purge OK —', JSON.stringify(pr.supprimes), '; modifiés gardés :', pr.modifies.length);

  // 5. restauration complète en fusion, puis par période en écrasement
  const r1 = await OP.restauration(s, racine, cfg, b.nom, { mode: 'fusion' }, 'test');
  assert.ok(s._docs.has('stls_depot/agency_83/bonsLivraison/B1') && s._files.has('stls_livreur/TOK1/preuves/E1.jpg'));
  assert.strictEqual(s._docs.get('stls_depot/agency_83/bonsLivraison/B3').note, 'modifié après archive', 'fusion : l\'existant est conservé');
  assert.strictEqual(r1.integrite.anomalies.length, 0, JSON.stringify(r1.integrite.anomalies));
  const r2 = await OP.restauration(s, racine, cfg, b.nom, { mode: 'ecrasement', du: '2026-11-05', au: '2026-11-05' }, 'test');
  assert.strictEqual(s._docs.get('stls_depot/agency_83/bonsLivraison/B3').note, undefined, 'écrasement : B3 remis comme dans l\'archive');
  assert.strictEqual(r2.ecrits, 1);
  console.log('5. restauration OK — fusion :', r1.ecrits, 'écrits,', r1.ignores, 'conservés ; période en écrasement :', r2.ecrits, 'écrit');
  // intégrité : une référence cassée est signalée
  s._docs.delete('stls_depot/agency_83/tourneesPlanifiees/I1');
  const r3 = await OP.restauration(s, racine, cfg, b.nom, { mode: 'fusion', du: '2026-11-14', au: '2026-11-14' }, 'test');
  console.log('   intégrité après restauration partielle :', r3.integrite.anomalies.length ? r3.integrite.anomalies[0] : 'OK');

  // 6. disque indisponible
  const faux = path.join(racine, 'fichier-pas-dossier'); fs.writeFileSync(faux, 'x');
  await assert.rejects(OP.quotidienne(s, faux, cfg, '2026-12-14', 'test'));
  assert.ok(journalDe(s, 'quotidienne').some(j => j.resultat === 'erreur'));
  console.log('6. disque indisponible : erreur journalisée OK');

  // 7. agent : demandes (purge non confirmée refusée), rattrapage de la quotidienne, BACKUP mensuel automatique
  s = jeu(); s._docs.set('stls_backup/config', { heure: '23:00', dossier: 'AGENT' });
  const ag = creerAgent(s, { racine, silencieux: true, maintenant: () => new Date('2026-12-01T23:30:00') });
  await ag.lireConfig();
  s._docs.set('stls_backup_demandes/d1', { type: 'purge', fichier: 'x.zip', statut: 'en_attente', demandeLe: '1' });
  s._docs.set('stls_backup_demandes/d2', { type: 'backup', du: '2026-10-01', au: '2026-12-31', statut: 'en_attente', demandeLe: '2', par: 'Stef' });
  await ag.traiterDemandes();
  assert.strictEqual(s._docs.get('stls_backup_demandes/d1').statut, 'erreur');
  assert.strictEqual(s._docs.get('stls_backup_demandes/d2').statut, 'termine', s._docs.get('stls_backup_demandes/d2').message);
  assert.strictEqual(s._docs.get('stls_backup_demandes/d2').resultat.nom, 'backup_2026-10-01_au_2026-12-31.zip');
  await ag.planifier();
  const fichiers = fs.readdirSync(path.join(racine, 'AGENT')).filter(f => /\.zip$/.test(f)).sort();
  assert.ok(fichiers.includes('daily_2026-12-01.zip') && fichiers.includes('daily_2026-11-28.zip'), fichiers.join(','));
  assert.ok(fichiers.includes('backup_2026-10-01_au_2026-12-31.zip'));
  // le BACKUP de novembre est couvert par la demande d2 : pas de doublon automatique
  assert.ok(!fichiers.includes('backup_2026-11.zip'));
  await ag.publierListe();
  assert.ok(s._docs.get('stls_backup/archives').fichiers.length === fichiers.length);
  console.log('7. agent OK —', fichiers.join(', '));
  console.log('\nTous les tests passent. Dossier :', racine);
})().catch(e => { console.error('ÉCHEC', e); process.exit(1); });
