'use strict';
// Écriture et lecture des archives .zip : manifest.json, donnees.js (documents), fichiers/ (photos, signatures),
// consulter.html (lecture seule, sans restaurer). Chaque archive a son empreinte SHA-256 à côté (nom.zip.sha256)
// et un résumé (nom.zip.info.json) pour lister les archives sans les ouvrir.
const fs = require('fs');
const path = require('path');
const yazl = require('yazl');
const yauzl = require('yauzl');
const { sha256, empreinteDoc } = require('./outils');
const { cleDe, purgeable } = require('./selection');

const VISIONNEUSE = fs.readFileSync(path.join(__dirname, 'consulter.html'));

function comptes(docs){ const c = {}; docs.forEach(d => { const k = cleDe(d.path); c[k] = (c[k] || 0) + 1; }); return c; }

// écrit l'archive dans un fichier temporaire puis la renomme : une archive à moitié écrite ne porte jamais le nom final
async function ecrire(dossier, nom, entete, docs, fichiers){
  const zip = new yazl.ZipFile(), entrees = [];
  const ajouter = (chemin, buf) => { zip.addBuffer(buf, chemin); entrees.push({ chemin, taille: buf.length, sha256: sha256(buf) }); };
  const docsM = docs.map(d => ({ path: d.path, section: d.section || '', sha: empreinteDoc(d.data), purgeable: d.section !== 'base' && purgeable(d.path) }));
  const donnees = Buffer.from('window.ARCHIVE = ' + JSON.stringify({ entete, docs }) + ';\n', 'utf8');
  ajouter('donnees.js', donnees);
  for(const f of fichiers) ajouter('fichiers/' + f.path, f.buf);
  ajouter('consulter.html', VISIONNEUSE);
  const manifest = Object.assign({}, entete, {
    format: 'stls-backup/1', comptes: comptes(docs), nbDocuments: docs.length, nbFichiers: fichiers.length,
    documents: docsM, fichiers: fichiers.map(f => ({ path: f.path, taille: f.buf.length, sha256: sha256(f.buf), purgeable: f.section !== 'base' })),
    entrees
  });
  zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 1), 'utf8'), 'manifest.json');
  zip.end();
  const final = path.join(dossier, nom), tmp = final + '.partiel';
  await new Promise((ok, ko) => { const w = fs.createWriteStream(tmp); zip.outputStream.pipe(w).on('close', ok).on('error', ko); zip.outputStream.on('error', ko); });
  const empreinte = sha256(fs.readFileSync(tmp));
  fs.renameSync(tmp, final);
  fs.writeFileSync(final + '.sha256', empreinte + '  ' + nom + '\n');
  const info = { nom, type: entete.type, jour: entete.jour || '', du: entete.du || '', au: entete.au || '', cree: entete.cree, taille: fs.statSync(final).size,
    sha256: empreinte, comptes: manifest.comptes, nbDocuments: docs.length, nbFichiers: fichiers.length, perimetre: entete.perimetre || null };
  fs.writeFileSync(final + '.info.json', JSON.stringify(info, null, 1));
  return info;
}

function lireEntrees(fichier){
  return new Promise((ok, ko) => {
    yauzl.open(fichier, { lazyEntries: true }, (err, zf) => {
      if(err) return ko(err);
      const out = {};
      zf.on('entry', e => {
        if(/\/$/.test(e.fileName)){ zf.readEntry(); return; }
        zf.openReadStream(e, (err2, rs) => {
          if(err2) return ko(err2);
          const parts = []; rs.on('data', c => parts.push(c)); rs.on('end', () => { out[e.fileName] = Buffer.concat(parts); zf.readEntry(); }); rs.on('error', ko);
        });
      });
      zf.on('end', () => ok(out)); zf.on('error', ko);
      zf.readEntry();
    });
  });
}

// contrôle d'intégrité : empreinte du fichier (comparée au .sha256) puis empreinte de chaque élément (manifest)
async function controler(dossier, nom){
  const f = path.join(dossier, nom), r = { nom, ok: false, erreurs: [] };
  if(!fs.existsSync(f)){ r.erreurs.push('archive absente'); return r; }
  const attendu = fs.existsSync(f + '.sha256') ? fs.readFileSync(f + '.sha256', 'utf8').trim().split(/\s+/)[0] : '';
  const reel = sha256(fs.readFileSync(f));
  r.sha256 = reel;
  if(!attendu) r.erreurs.push('empreinte .sha256 absente');
  else if(attendu !== reel) r.erreurs.push('empreinte différente : archive modifiée ou corrompue');
  let ent;
  try{ ent = await lireEntrees(f); }catch(e){ r.erreurs.push('archive illisible : ' + e.message); return r; }
  let man;
  try{ man = JSON.parse(ent['manifest.json'].toString('utf8')); }catch(e){ r.erreurs.push('manifest illisible'); return r; }
  for(const e of man.entrees || []){
    const b = ent[e.chemin];
    if(!b) r.erreurs.push('élément manquant : ' + e.chemin);
    else if(sha256(b) !== e.sha256) r.erreurs.push('élément corrompu : ' + e.chemin);
  }
  r.ok = r.erreurs.length === 0;
  return r;
}

async function lire(dossier, nom){
  const ent = await lireEntrees(path.join(dossier, nom));
  const manifest = JSON.parse(ent['manifest.json'].toString('utf8'));
  const js = ent['donnees.js'].toString('utf8');
  const contenu = JSON.parse(js.slice(js.indexOf('=') + 1).trim().replace(/;\s*$/, ''));
  const fichiers = {};
  Object.keys(ent).forEach(k => { if(k.indexOf('fichiers/') === 0) fichiers[k.slice(9)] = ent[k]; });
  return { manifest, entete: contenu.entete, docs: contenu.docs, fichiers };
}

module.exports = { ecrire, controler, lire, comptes };
