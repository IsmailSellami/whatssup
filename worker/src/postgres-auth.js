import pool from './db.js';

const TABLE = 'whatssup_session';

async function ensureSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

async function readRow(key) {
  const { rows } = await pool.query(`SELECT value FROM ${TABLE} WHERE key = $1`, [key]);
  return rows.length ? rows[0].value : null;
}

async function writeRow(key, value) {
  await pool.query(
    `INSERT INTO ${TABLE} (key, value, updated_at)
     VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, value],
  );
}

async function deleteRow(key) {
  await pool.query(`DELETE FROM ${TABLE} WHERE key = $1`, [key]);
}

export async function clearPostgresAuthState() {
  await ensureSchema();
  await pool.query(`DELETE FROM ${TABLE}`);
}

export async function usePostgresAuthState() {
  const [{ initAuthCreds, proto, BufferJSON }] = await Promise.all([
    import('@whiskeysockets/baileys').then(async (m) => ({
      initAuthCreds: m.initAuthCreds,
      proto: m.proto,
      BufferJSON: m.BufferJSON,
    })),
  ]);

  await ensureSchema();

  const readData = async (file) => {
    const value = await readRow(file);
    return value === null ? null : JSON.parse(value, BufferJSON.reviver);
  };
  const writeData = async (file, data) => {
    await writeRow(file, JSON.stringify(data, BufferJSON.replacer));
  };
  const removeData = async (file) => {
    await deleteRow(file);
  };

  const creds = (await readData('creds.json')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          await Promise.all(
            ids.map(async (id) => {
              let value = await readData(`${type}-${id}.json`);
              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value);
              }
              data[id] = value;
            }),
          );
          return data;
        },
        set: async (data) => {
          const tasks = [];
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id];
              const file = `${category}-${id}.json`;
              tasks.push(value ? writeData(file, value) : removeData(file));
            }
          }
          await Promise.all(tasks);
        },
      },
    },
    saveCreds: async () => {
      await writeData('creds.json', creds);
    },
  };
}