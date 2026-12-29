// In-memory store for the browser sandbox and tests. Optional onWrite hook persists changes.
export class MemoryStore {
  constructor(rows = [], onWrite) { this.maps = new Map(); this.onWrite = onWrite; this.lock = Promise.resolve(); this.load(rows); }
  bucket(t, m, c) { const k = `${t}|${m}|${c}`; let b = this.maps.get(k); if (!b) this.maps.set(k, b = new Map()); return b; }
  load(rows) { for (const { tenant, mod, coll, id, data } of rows) { const b = this.bucket(tenant, mod, coll); data ? b.set(id, data) : b.delete(id); } }
  tx(_tenant, _readOnly, fn) {
    const run = this.lock.then(() => fn(this.api));
    this.lock = run.catch(() => {});
    return run;
  }
  api = {
    get: async (t, m, c, id) => { const v = this.bucket(t, m, c).get(id); return v ? structuredClone(v) : null; },
    list: async (t, m, c, where) => { const w = where && Object.entries(where), out = []; for (const v of this.bucket(t, m, c).values()) if (!w || w.every(([k, x]) => v[k] === x)) out.push(structuredClone(v)); return out; },
    putAll: async rows => { const copy = rows.map(r => ({ ...r, data: r.data && structuredClone(r.data) })); this.load(copy); this.onWrite?.(copy); },
  };
  dump() { const out = []; for (const [k, b] of this.maps) { const [tenant, mod, coll] = k.split('|'); for (const [id, data] of b) out.push({ tenant, mod, coll, id, data }); } return out; }
}
