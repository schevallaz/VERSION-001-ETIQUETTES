'use strict';
// Accès à Firestore et Storage avec le compte de service (firebase-admin). Les valeurs particulières de Firestore
// (dates Timestamp, positions GeoPoint, références, octets) sont converties en JSON réversible :
// { $ts:[secondes, nanos] }, { $geo:[lat, lng] }, { $ref:'chemin' }, { $bytes:'base64' }.
const admin = require('firebase-admin');

function creer(opts){
  const app = admin.initializeApp({ credential: admin.credential.applicationDefault(), storageBucket: opts.bucket });
  const db = app.firestore(), bucket = app.storage().bucket();
  const { Timestamp, GeoPoint, DocumentReference } = admin.firestore;

  function versJson(v){
    if(v === null || v === undefined) return v === undefined ? null : v;
    if(v instanceof Timestamp) return { $ts: [v.seconds, v.nanoseconds] };
    if(v instanceof GeoPoint) return { $geo: [v.latitude, v.longitude] };
    if(v instanceof DocumentReference) return { $ref: v.path };
    if(Buffer.isBuffer(v) || v instanceof Uint8Array) return { $bytes: Buffer.from(v).toString('base64') };
    if(Array.isArray(v)) return v.map(versJson);
    if(typeof v === 'object'){ const o = {}; Object.keys(v).forEach(k => { o[k] = versJson(v[k]); }); return o; }
    return v;
  }
  function depuisJson(v){
    if(v === null || typeof v !== 'object') return v;
    if(Array.isArray(v)) return v.map(depuisJson);
    const k = Object.keys(v);
    if(k.length === 1 && k[0] === '$ts') return new Timestamp(v.$ts[0], v.$ts[1]);
    if(k.length === 1 && k[0] === '$geo') return new GeoPoint(v.$geo[0], v.$geo[1]);
    if(k.length === 1 && k[0] === '$ref') return db.doc(v.$ref);
    if(k.length === 1 && k[0] === '$bytes') return Buffer.from(v.$bytes, 'base64');
    const o = {}; k.forEach(x => { o[x] = depuisJson(v[x]); }); return o;
  }

  return {
    async getDoc(p){ const s = await db.doc(p).get(); return s.exists ? versJson(s.data()) : null; },
    async listDocs(c){ const s = await db.collection(c).get(); return s.docs.map(d => ({ id: d.id, path: d.ref.path, data: versJson(d.data()) })); },
    async listWhere(c, champ, op, val){ const s = await db.collection(c).where(champ, op, val).get(); return s.docs.map(d => ({ id: d.id, path: d.ref.path, data: versJson(d.data()) })); },
    async listSubcollections(p){ return (await db.doc(p).listCollections()).map(c => c.id); },
    async listRootCollections(){ return (await db.listCollections()).map(c => c.id); },
    async setDoc(p, data, merge){ await db.doc(p).set(depuisJson(data), merge ? { merge: true } : {}); },
    async deleteDoc(p){ await db.doc(p).delete(); },
    async addDoc(c, data){ const r = await db.collection(c).add(depuisJson(data)); return r.id; },
    async listFiles(prefix){ const [f] = await bucket.getFiles({ prefix }); return f.map(x => ({ path: x.name, taille: +x.metadata.size || 0, type: x.metadata.contentType || '' })); },
    async download(p){ const [b] = await bucket.file(p).download(); return b; },
    async upload(p, buf, type){ await bucket.file(p).save(buf, { contentType: type || 'application/octet-stream', resumable: false }); },
    async deleteFile(p){ await bucket.file(p).delete({ ignoreNotFound: true }); },
    async fileExists(p){ const [e] = await bucket.file(p).exists(); return e; }
  };
}
module.exports = { creer };
