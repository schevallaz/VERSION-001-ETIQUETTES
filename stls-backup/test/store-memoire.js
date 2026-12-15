'use strict';
// Faux Firestore + Storage en mémoire, même interface que store-firebase.js (pour les tests)
function creer(){
  const docs = new Map(), files = new Map();
  const clone = v => v == null ? v : JSON.parse(JSON.stringify(v));
  const enfants = col => [...docs.keys()].filter(p => p.startsWith(col + '/') && p.slice(col.length + 1).indexOf('/') < 0);
  return {
    _docs: docs, _files: files,
    async getDoc(p){ return docs.has(p) ? clone(docs.get(p)) : null; },
    async listDocs(c){ return enfants(c).map(p => ({ id: p.split('/').pop(), path: p, data: clone(docs.get(p)) })); },
    async listWhere(c, champ, op, val){ return (await this.listDocs(c)).filter(d => d.data[champ] === val); },
    async listSubcollections(p){ const s = new Set(); for(const k of docs.keys()) if(k.startsWith(p + '/')){ const r = k.slice(p.length + 1).split('/'); if(r.length >= 2) s.add(r[0]); } return [...s]; },
    async listRootCollections(){ const s = new Set(); for(const k of docs.keys()) s.add(k.split('/')[0]); return [...s]; },
    async setDoc(p, data, merge){ docs.set(p, merge && docs.has(p) ? Object.assign(clone(docs.get(p)), clone(data)) : clone(data)); },
    async deleteDoc(p){ docs.delete(p); },
    async addDoc(c, data){ const id = 'x' + Math.random().toString(36).slice(2, 10); docs.set(c + '/' + id, clone(data)); return id; },
    async listFiles(prefix){ return [...files.keys()].filter(k => k.startsWith(prefix)).map(k => ({ path: k, taille: files.get(k).length })); },
    async download(p){ if(!files.has(p)) throw new Error('absent ' + p); return Buffer.from(files.get(p)); },
    async upload(p, buf){ files.set(p, Buffer.from(buf)); },
    async deleteFile(p){ files.delete(p); },
    async fileExists(p){ return files.has(p); }
  };
}
module.exports = { creer };
