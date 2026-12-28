/**
 * CrocsCircle.ID — Persistence Layer (Unit of Work per request)
 *
 * The business services (src/backend/*.gs) run synchronously against an in-memory
 * spreadsheet (MockSpreadsheet). This module makes that memory durable:
 *
 *   1. Every API request runs inside ONE database transaction, serialized by
 *      pg_advisory_xact_lock (across serverless instances) and an in-process mutex.
 *   2. If another instance wrote since our last look (cc_meta.version changed),
 *      the full state is reloaded from the database first.
 *   3. Sheets are copy-on-write: the first mutation of a sheet in a request takes a
 *      snapshot. At the end only changed rows are written (upsert / delete).
 *   4. On error or a failed business response the transaction is rolled back and
 *      the in-memory sheets are restored from their snapshots, so a half-finished
 *      sale / payment can never be persisted.
 *
 * Drivers:
 *   - "postgres": DATABASE_URL (Neon, Supabase, RDS, local Postgres). Production.
 *   - "pglite"  : embedded Postgres (WASM) stored in PGLITE_DIR (default ./data/pglite). Local dev.
 *   - "memory"  : nothing is persisted. Tests only (STORAGE=memory).
 */
'use strict';

const path = require('path');

const LOCK_KEY = 718202601; // arbitrary constant for pg_advisory_xact_lock

const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS cc_rows (
     sheet   TEXT    NOT NULL,
     row_no  INTEGER NOT NULL,
     data    JSONB   NOT NULL,
     PRIMARY KEY (sheet, row_no)
   )`,
  `CREATE TABLE IF NOT EXISTS cc_meta (
     key   TEXT PRIMARY KEY,
     value BIGINT NOT NULL
   )`,
  `INSERT INTO cc_meta (key, value) VALUES ('version', 0) ON CONFLICT (key) DO NOTHING`
];

// ---------------------------------------------------------------------------
// Value encoding (Date objects must survive the JSON round-trip)
// ---------------------------------------------------------------------------
function encodeCell(v) {
  if (v instanceof Date) return { $d: isNaN(v.getTime()) ? null : v.toISOString() };
  if (v === undefined) return null;
  if (typeof v === 'number' && !isFinite(v)) return null;
  return v;
}

function decodeCell(v) {
  if (v && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, '$d')) {
    return v.$d === null ? '' : new Date(v.$d);
  }
  return v === null ? '' : v;
}

function rowToArray(rowObj) {
  if (!rowObj) return [];
  const keys = Object.keys(rowObj).map(Number).filter(k => k > 0);
  const maxCol = keys.length ? Math.max.apply(null, keys) : 0;
  const arr = new Array(maxCol);
  for (let c = 1; c <= maxCol; c++) arr[c - 1] = encodeCell(rowObj[c] === undefined ? '' : rowObj[c]);
  return arr;
}

function arrayToRow(arr) {
  const obj = {};
  (arr || []).forEach((v, i) => { obj[i + 1] = decodeCell(v); });
  return obj;
}

function cloneCells(cells) {
  return typeof structuredClone === 'function' ? structuredClone(cells) : JSON.parse(JSON.stringify(cells));
}

// ---------------------------------------------------------------------------
// Drivers
// ---------------------------------------------------------------------------
function createPostgresDriver(connectionString) {
  const { Pool } = require('pg');
  const needsSsl = !/localhost|127\.0\.0\.1/.test(connectionString) && !/sslmode=disable/.test(connectionString);
  const pool = new Pool({
    connectionString,
    max: Number(process.env.PG_POOL_MAX || 3),
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
    idleTimeoutMillis: 10000
  });
  return {
    name: 'postgres',
    async init() {
      const c = await pool.connect();
      try { for (const sql of SCHEMA_SQL) await c.query(sql); } finally { c.release(); }
    },
    async connect() {
      const c = await pool.connect();
      return {
        query: (sql, params) => c.query(sql, params),
        release: () => c.release()
      };
    },
    async close() { await pool.end(); }
  };
}

function createPgliteDriver(dataDir) {
  let db = null;
  return {
    name: 'pglite',
    async init() {
      const { PGlite } = await import('@electric-sql/pglite');
      require('fs').mkdirSync(dataDir, { recursive: true });
      db = new PGlite(dataDir);
      await db.waitReady;
      for (const sql of SCHEMA_SQL) await db.query(sql);
    },
    async connect() {
      return {
        query: (sql, params) => db.query(sql, params),
        release: () => {}
      };
    },
    async close() { if (db) await db.close(); }
  };
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------
class Store {
  constructor(spreadsheet, driver) {
    this.ss = spreadsheet;
    this.driver = driver; // null => memory
    this.version = -1;
    this.queue = Promise.resolve();
    this.inTx = false;
    this.deletedSheets = new Set();
  }

  get kind() { return this.driver ? this.driver.name : 'memory'; }

  async init() {
    if (this.driver) await this.driver.init();
    this.version = -1;
  }

  /** Called by MockSheet before any mutation. */
  beforeMutate(sheet) {
    if (!this.inTx) return;
    if (!sheet._snap) sheet._snap = cloneCells(sheet.cells);
  }

  onSheetCreated(sheet) {
    if (!this.inTx) return;
    sheet._snap = {};
    sheet._createdInTx = true;
    this.deletedSheets.delete(sheet.name);
  }

  onSheetDeleted(sheet) {
    if (!this.inTx) return;
    this.deletedSheets.add(sheet.name);
  }

  async loadAll(conn) {
    const res = await conn.query('SELECT sheet, row_no, data FROM cc_rows ORDER BY sheet, row_no');
    const sheets = {};
    res.rows.forEach(r => {
      const data = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
      (sheets[r.sheet] = sheets[r.sheet] || {})[Number(r.row_no)] = arrayToRow(data);
    });
    Object.keys(this.ss.sheets).forEach(name => { delete this.ss.sheets[name]; });
    Object.keys(sheets).forEach(name => {
      const s = this.ss.insertSheetRaw(name);
      s.cells = sheets[name];
    });
  }

  dirtySheets() {
    return Object.values(this.ss.sheets).filter(s => s._snap);
  }

  async persistChanges(conn) {
    let changed = 0;
    for (const name of this.deletedSheets) {
      if (!this.ss.sheets[name]) {
        await conn.query('DELETE FROM cc_rows WHERE sheet = $1', [name]);
        changed++;
      }
    }
    for (const sheet of this.dirtySheets()) {
      const before = sheet._snap;
      const after = sheet.cells;
      const rowNos = new Set(Object.keys(before).concat(Object.keys(after)).map(Number).filter(n => n > 0));
      for (const rowNo of rowNos) {
        const a = after[rowNo];
        const b = before[rowNo];
        const aJson = a ? JSON.stringify(rowToArray(a)) : null;
        const bJson = b ? JSON.stringify(rowToArray(b)) : null;
        if (aJson === bJson) continue;
        changed++;
        if (aJson === null) {
          await conn.query('DELETE FROM cc_rows WHERE sheet = $1 AND row_no = $2', [sheet.name, rowNo]);
        } else {
          await conn.query(
            'INSERT INTO cc_rows (sheet, row_no, data) VALUES ($1, $2, $3::jsonb) ' +
            'ON CONFLICT (sheet, row_no) DO UPDATE SET data = EXCLUDED.data',
            [sheet.name, rowNo, aJson]
          );
        }
      }
    }
    return changed;
  }

  clearSnapshots() {
    Object.values(this.ss.sheets).forEach(s => { s._snap = null; s._createdInTx = false; });
    this.deletedSheets.clear();
  }

  restoreSnapshots() {
    const hadDeletes = this.deletedSheets.size > 0;
    Object.values(this.ss.sheets).forEach(s => {
      if (s._snap) s.cells = s._snap;
      s._snap = null;
    });
    // Sheets created in this request had an empty snapshot; drop them entirely.
    Object.keys(this.ss.sheets).forEach(name => {
      const s = this.ss.sheets[name];
      if (s && Object.keys(s.cells).length === 0 && s._createdInTx) delete this.ss.sheets[name];
      if (s) s._createdInTx = false;
    });
    this.deletedSheets.clear();
    // Deleted sheets cannot be restored from memory: force a reload on the next request.
    if (hadDeletes) this.version = -1;
  }

  /**
   * Run fn() exclusively inside a database transaction.
   * fn returns { commit: boolean, value }. Throwing also rolls back.
   */
  run(fn) {
    const job = this.queue.then(() => this._run(fn));
    this.queue = job.catch(() => {});
    return job;
  }

  async _run(fn) {
    if (!this.driver) {
      this.inTx = true;
      try {
        const out = await fn();
        if (out && out.commit === false) this.restoreSnapshots(); else this.clearSnapshots();
        return out ? out.value : undefined;
      } catch (e) {
        this.restoreSnapshots();
        throw e;
      } finally {
        this.inTx = false;
      }
    }

    const conn = await this.driver.connect();
    let began = false;
    try {
      await conn.query('BEGIN');
      began = true;
      if (this.driver.name === 'postgres') {
        await conn.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
      }
      const v = await conn.query("SELECT value FROM cc_meta WHERE key = 'version'");
      const dbVersion = Number(v.rows[0] ? v.rows[0].value : 0);
      if (dbVersion !== this.version) {
        await this.loadAll(conn);
        this.version = dbVersion;
      }

      this.inTx = true;
      let out;
      try {
        out = await fn();
      } catch (e) {
        this.inTx = false;
        this.restoreSnapshots();
        await conn.query('ROLLBACK');
        began = false;
        throw e;
      }
      this.inTx = false;

      if (out && out.commit === false) {
        this.restoreSnapshots();
        await conn.query('ROLLBACK');
        began = false;
        return out.value;
      }

      const changed = await this.persistChanges(conn);
      let newVersion = dbVersion;
      if (changed > 0) {
        const up = await conn.query("UPDATE cc_meta SET value = value + 1 WHERE key = 'version' RETURNING value");
        newVersion = Number(up.rows[0].value);
      }
      await conn.query('COMMIT');
      began = false;
      this.clearSnapshots();
      this.version = newVersion;
      return out ? out.value : undefined;
    } catch (e) {
      this.inTx = false;
      if (began) {
        try { await conn.query('ROLLBACK'); } catch (ignored) {}
        this.restoreSnapshots();
      }
      throw e;
    } finally {
      conn.release();
    }
  }
}

function createStore(spreadsheet, options) {
  const opts = options || {};
  const env = opts.env || process.env;
  const storage = String(env.STORAGE || '').toLowerCase();
  let driver = null;
  if (storage === 'memory') {
    driver = null;
  } else if (env.DATABASE_URL) {
    driver = createPostgresDriver(env.DATABASE_URL);
  } else if (env.VERCEL === '1' || env.NODE_ENV === 'production') {
    const err = new Error('DATABASE_URL belum diatur. Data tidak boleh disimpan di memori server (hilang saat restart). Atur DATABASE_URL (PostgreSQL) di environment variables.');
    err.code = 'NO_DATABASE';
    throw err;
  } else {
    driver = createPgliteDriver(env.PGLITE_DIR || path.join(opts.rootDir || process.cwd(), 'data', 'pglite'));
  }
  return new Store(spreadsheet, driver);
}

module.exports = { createStore, encodeCell, decodeCell };
