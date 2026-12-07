// Postgres-backed Baileys auth state, so a restart (Render free instances have no disk)
// never logs the phone out and never needs a new pairing code.
// Same shape as useMultiFileAuthState: { state, saveCreds }.
import pg from 'pg';
import { initAuthCreds, BufferJSON, proto } from 'baileys';

export async function usePgAuthState(connectionString) {
  const pool = new pg.Pool({
    connectionString,
    ssl: connectionString.includes('localhost') ? undefined : { rejectUnauthorized: false },
    max: 3,
  });

  await pool.query('create table if not exists wa_auth (k text primary key, v text not null)');

  const read = async (k) => {
    const r = await pool.query('select v from wa_auth where k = $1', [k]);
    if (!r.rows.length) return null;
    try { return JSON.parse(r.rows[0].v, BufferJSON.reviver); } catch { return null; }
  };
  const write = async (k, v) => {
    await pool.query(
      'insert into wa_auth (k, v) values ($1, $2) on conflict (k) do update set v = excluded.v',
      [k, JSON.stringify(v, BufferJSON.replacer)]
    );
  };
  const del = async (k) => { await pool.query('delete from wa_auth where k = $1', [k]); };

  const creds = (await read('creds')) || initAuthCreds();

  const keys = {
    get: async (type, ids) => {
      const data = {};
      for (const id of ids) {
        let value = await read(`${type}-${id}`);
        if (type === 'app-state-sync-key' && value && proto?.Message?.AppStateSyncKeyData) {
          try { value = proto.Message.AppStateSyncKeyData.fromObject(value); } catch {}
        }
        data[id] = value;
      }
      return data;
    },
    set: async (data) => {
      for (const type of Object.keys(data)) {
        for (const id of Object.keys(data[type] || {})) {
          const value = data[type][id];
          if (value) await write(`${type}-${id}`, value);
          else await del(`${type}-${id}`);
        }
      }
    },
  };

  return {
    state: { creds, keys },
    saveCreds: async () => { await write('creds', creds); },
  };
}
