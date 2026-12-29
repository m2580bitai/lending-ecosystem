// Postgres store. Writes in one workspace run one at a time (advisory lock), so balances never race.
import pg from 'pg';
import { readFile } from 'node:fs/promises';
const MODS = new Set(['platform', 'crm', 'los', 'lms', 'collections']);
const table = m => { if (!MODS.has(m)) throw new Error('Bad module'); return `${m}.records`; };

export class PgStore {
  constructor(url) { this.pool = new pg.Pool({ connectionString: url, max: +process.env.DB_POOL || 10, ssl: process.env.DB_SSL === '1' ? { rejectUnauthorized: true } : undefined }); this.pool.on('error', e => console.error('Database connection lost:', e.message)); }
  async migrate() { await this.pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8')); }
  async tx(tenant, readOnly, fn) {
    const c = await this.pool.connect();
    const lock = key => c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 7))', [key]), setTenant = t => c.query("SELECT set_config('app.tenant', $1, true)", [t]);
    let sharedLocked = false;
    const api = {
      get: async (t, m, coll, id) => {
        // Emails are unique across workspaces, so creating a login also takes the shared lock.
        if (!readOnly && t === '_' && !sharedLocked) { sharedLocked = true; await lock('_'); }
        return (await c.query(`SELECT data FROM ${table(m)} WHERE tenant=$1 AND coll=$2 AND id=$3`, [t, coll, id])).rows[0]?.data ?? null;
      },
      list: async (t, m, coll, where) => (await c.query(`SELECT data FROM ${table(m)} WHERE tenant=$1 AND coll=$2 ${where ? 'AND data @> $3::jsonb' : ''}`, where ? [t, coll, JSON.stringify(where)] : [t, coll])).rows.map(r => r.data),
      putAll: async rows => {
        const groups = new Map(); for (const r of rows) { const k = `${r.tenant}|${r.mod}|${r.data ? 1 : 0}`; groups.set(k, [...(groups.get(k) || []), r]); }
        for (const [k, g] of groups) {
          const [t, m, up] = k.split('|'); if (t !== tenant && t !== '_') await setTenant(t);
          if (up === '1') for (let i = 0; i < g.length; i += 500) { const s = g.slice(i, i + 500); await c.query(`INSERT INTO ${table(m)} (tenant, coll, id, data) SELECT $1, * FROM unnest($2::text[], $3::text[], $4::jsonb[]) ON CONFLICT (tenant, coll, id) DO UPDATE SET data=excluded.data, updated_at=now()`, [t, s.map(r => r.coll), s.map(r => r.id), s.map(r => JSON.stringify(r.data))]); }
          else for (const r of g) await c.query(`DELETE FROM ${table(m)} WHERE tenant=$1 AND coll=$2 AND id=$3`, [t, r.coll, r.id]);
          if (t !== tenant && t !== '_') await setTenant(tenant);
        }
      },
    };
    try {
      await c.query(readOnly ? 'BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ' : 'BEGIN'); await setTenant(tenant); if (!readOnly) await lock(tenant);
      const out = await fn(api); await c.query('COMMIT'); return out;
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }
}
