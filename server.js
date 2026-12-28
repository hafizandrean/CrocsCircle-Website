// CrocsCircle.ID — Web Server, API & Persistent Storage Bridge
// Semua tanggal bisnis dihitung dalam zona waktu WIB (Asia/Jakarta), sama seperti appsscript.json.
process.env.TZ = process.env.APP_TZ || 'Asia/Jakarta';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const url = require('url');

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.VERCEL === '1' || process.env.NODE_ENV === 'production';
const PUBLIC_DIR = fs.existsSync(path.join(__dirname, 'src', 'frontend'))
  ? path.join(__dirname, 'src', 'frontend')
  : __dirname;

// Setup Mock GAS Environment for Backend Execution
class MockRange {
  constructor(sheet, startRow, startCol, numRows = 1, numCols = 1) {
    this.sheet = sheet;
    this.startRow = startRow;
    this.startCol = startCol;
    this.numRows = numRows;
    this.numCols = numCols;
  }
  setValues(values) {
    this.sheet._touch();
    for (let r = 0; r < values.length; r++) {
      const rowIndex = this.startRow + r;
      if (!this.sheet.cells[rowIndex]) this.sheet.cells[rowIndex] = [];
      for (let c = 0; c < values[r].length; c++) {
        const colIndex = this.startCol + c;
        this.sheet.cells[rowIndex][colIndex] = values[r][c];
      }
    }
    return this;
  }
  setValue(val) { return this.setValues([[val]]); }
  getValues() {
    const result = [];
    for (let r = 0; r < this.numRows; r++) {
      const row = [];
      const rowIndex = this.startRow + r;
      for (let c = 0; c < this.numCols; c++) {
        const colIndex = this.startCol + c;
        row.push(this.sheet.cells[rowIndex] ? this.sheet.cells[rowIndex][colIndex] : "");
      }
      result.push(row);
    }
    return result;
  }
  setBackground() { return this; }
  setFontColor() { return this; }
  setFontWeight() { return this; }
  setHorizontalAlignment() { return this; }
  setVerticalAlignment() { return this; }
}

class MockSheet {
  constructor(name) {
    this.name = name;
    this.cells = {};
  }
  getLastRow() {
    const rowKeys = Object.keys(this.cells).map(Number).filter(k => k > 0);
    return rowKeys.length > 0 ? Math.max(...rowKeys) : 0;
  }
  getLastColumn() {
    let maxCol = 0;
    Object.values(this.cells).forEach(rowObj => {
      const colKeys = Object.keys(rowObj).map(Number).filter(k => k > 0);
      if (colKeys.length > 0) maxCol = Math.max(maxCol, ...colKeys);
    });
    return maxCol;
  }
  getRange(row, col, numRows = 1, numCols = 1) {
    return new MockRange(this, row, col, numRows, numCols);
  }
  _touch() {
    if (global.__ccStore) global.__ccStore.beforeMutate(this);
  }
  appendRow(rowValues) {
    this._touch();
    const nextRow = this.getLastRow() + 1;
    this.cells[nextRow] = {};
    rowValues.forEach((val, idx) => {
      this.cells[nextRow][idx + 1] = val;
    });
  }
  deleteRows(rowIndex, howMany) {
    for (let i = 0; i < howMany; i++) this.deleteRow(rowIndex);
  }
  deleteRow(rowIndex) {
    this._touch();
    delete this.cells[rowIndex];
    const newCells = {};
    Object.keys(this.cells).sort((a,b)=>Number(a)-Number(b)).forEach(k => {
      if (Number(k) < rowIndex) newCells[k] = this.cells[k];
      else if (Number(k) > rowIndex) newCells[Number(k) - 1] = this.cells[k];
    });
    this.cells = newCells;
  }
  setRowHeight() {}
  setFrozenRows() {}
  setColumnWidth() {}
  autoResizeColumns() {}
}

class MockSpreadsheet {
  constructor() { this.sheets = {}; }
  getSheetByName(name) { return this.sheets[name] || null; }
  insertSheetRaw(name) {
    const s = new MockSheet(name);
    this.sheets[name] = s;
    return s;
  }
  insertSheet(name) {
    const s = this.insertSheetRaw(name);
    if (global.__ccStore) global.__ccStore.onSheetCreated(s);
    return s;
  }
  deleteSheet(sheet) {
    if (global.__ccStore) global.__ccStore.onSheetDeleted(sheet);
    delete this.sheets[sheet.name];
  }
  getSheets() { return Object.values(this.sheets); }
}

const activeSS = new MockSpreadsheet();
global.SpreadsheetApp = { getActiveSpreadsheet: () => activeSS };
global.LockService = {
  getScriptLock: () => ({
    tryLock: () => true,
    releaseLock: () => {}
  })
};
global.Logger = { log: (...args) => {} };
global.Utilities = {
  computeHmacSha256Signature: (value, key) => {
    const hmac = crypto.createHmac('sha256', key);
    hmac.update(value);
    return Array.from(hmac.digest());
  },
  // Sama dengan GAS: memformat tanggal pada zona waktu yang diminta (GMT+7 / Asia/Jakarta)
  formatDate: (date, tz, fmt) => {
    const d = new Date(date);
    if (isNaN(d.getTime())) return '';
    let zone = String(tz || process.env.TZ || 'Asia/Jakarta');
    const m = zone.match(/^GMT([+-])(\d{1,2})$/);
    if (m) zone = (m[1] === '+' && m[2] === '7') ? 'Asia/Jakarta' : 'Etc/GMT' + (m[1] === '+' ? '-' : '+') + Number(m[2]);
    let parts;
    try {
      parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
      }).formatToParts(d);
    } catch (e) {
      parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
      }).formatToParts(d);
    }
    const p = {};
    parts.forEach(x => { p[x.type] = x.value; });
    const tokens = { yyyy: p.year, MM: p.month, dd: p.day, HH: p.hour, mm: p.minute, ss: p.second };
    return String(fmt || 'yyyyMMdd-HHmmss').replace(/yyyy|MM|dd|HH|mm|ss/g, t => tokens[t]);
  },
  getUuid: () => crypto.randomUUID(),
  computeDigest: (algo, str) => {
    return Array.from(crypto.createHash('sha256').update(str).digest());
  },
  DigestAlgorithm: { SHA_256: 'SHA_256' },
  Charset: { UTF_8: 'UTF_8' }
};

global.ContentService = {
  MimeType: {
    JSON: 'application/json',
    TEXT: 'text/plain'
  },
  createTextOutput: function(content) {
    let currentMimeType = 'text/plain';
    return {
      setMimeType: function(type) {
        currentMimeType = type;
        return this;
      },
      getMimeType: function() { return currentMimeType; },
      getContent: function() { return content; }
    };
  }
};

// Load Backend Scripts
const backendDir = fs.existsSync(path.join(__dirname, 'backend'))
  ? path.join(__dirname, 'backend')
  : path.join(__dirname, 'src', 'backend');
function loadBackendFile(fileName, globalName) {
  const code = fs.readFileSync(path.join(backendDir, fileName), 'utf8');
  const exportStmt = globalName ? `\nglobal.${globalName} = ${globalName};` : '';
  (new Function(code + exportStmt))();
}

loadBackendFile('DatabaseHelper.gs', 'DatabaseHelper');
loadBackendFile('InitDatabase.gs', 'initializeCrocsCircleDatabase');
loadBackendFile('AuthService.gs', 'AuthService');
loadBackendFile('InventoryService.gs', 'InventoryService');
loadBackendFile('SalesService.gs', 'SalesService');
loadBackendFile('POService.gs', 'POService');
loadBackendFile('VendorService.gs', 'VendorService');
loadBackendFile('FinancialService.gs', 'FinancialService');
loadBackendFile('ClosingService.gs', 'ClosingService');
loadBackendFile('ProductService.gs', 'ProductService');
loadBackendFile('AdminController.gs', 'AdminController');
loadBackendFile('StorefrontService.gs', 'StorefrontService');
loadBackendFile('WebAppRouter.gs', 'WebAppRouter');

// ---------------------------------------------------------------------------
// Persistent storage (PostgreSQL / PGlite) — lihat lib/persistence.js
// ---------------------------------------------------------------------------
const { createStore } = require('./lib/persistence.js');
let store = null;
let storeError = null;
try {
  // Saat server.js di-require oleh skrip/tes lokal (bukan dijalankan langsung) tanpa DATABASE_URL,
  // gunakan penyimpanan memori agar tes tidak menyentuh data asli.
  const storeEnv = Object.assign({}, process.env);
  if (!storeEnv.STORAGE && !storeEnv.DATABASE_URL && !IS_PRODUCTION && require.main !== module) storeEnv.STORAGE = 'memory';
  store = createStore(activeSS, { rootDir: __dirname, env: storeEnv });
  global.__ccStore = store;
} catch (e) {
  storeError = e;
}

function seedInitialAccounts() {
  const users = DatabaseHelper.getAllRows("USERS");
  if (users.length > 0) return;

  // Seed pertama kali saja. Di produksi password WAJIB dari environment variables.
  const devDefaults = !IS_PRODUCTION;
  const owner1Pass = process.env.OWNER1_PASSWORD || (devDefaults ? "HafizOwner2026!" : "");
  const owner2Pass = process.env.OWNER2_PASSWORD || (devDefaults ? "HaritsOwner2026!" : "");
  const adminPass = process.env.ADMIN1_PASSWORD || (devDefaults ? "AdminOperasional2026!" : "");
  if (!owner1Pass) {
    console.error("[CrocsCircle] Database masih kosong: atur OWNER1_PASSWORD (dan OWNER2_PASSWORD, ADMIN1_PASSWORD) untuk membuat akun pertama.");
    return;
  }
  try { AuthService.setupOwnerAccount("hafiz", "Hafiz Owner", owner1Pass); } catch (e) { console.error("Seed owner1:", e.message); }
  if (owner2Pass) {
    try { AuthService.setupOwnerAccount("harits", "Harits Owner", owner2Pass); } catch (e) { console.error("Seed owner2:", e.message); }
  }
  if (adminPass) {
    try {
      const login = AuthService.login("hafiz", owner1Pass);
      if (login.success) AuthService.createAdminAccount(login.token, "admin1", "Admin Operasional", adminPass);
    } catch (e) { console.error("Seed admin1:", e.message); }
  }

}

let readyPromise = null;
function ensureReady() {
  if (storeError) return Promise.reject(storeError);
  if (!readyPromise) {
    readyPromise = (async () => {
      await store.init();
      await store.run(async () => {
        initializeCrocsCircleDatabase(); // idempoten: membuat tabel / kolom baru yang belum ada
        seedInitialAccounts();
        return { commit: true };
      });
    })().catch(err => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

// Mode memori (tes): siapkan database secara sinkron saat modul dimuat.
if (store && store.kind === 'memory') {
  initializeCrocsCircleDatabase();
  seedInitialAccounts();
  readyPromise = Promise.resolve();
}

// Static File Mime Types
const MIME_TYPES = {
  '.html': 'text/html; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
  '.js': 'application/javascript; charset=UTF-8',
  '.json': 'application/json; charset=UTF-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

// Google Apps Script Live Database Bridge Configuration
const GAS_WEBAPP_URL = process.env.GAS_WEBAPP_URL || 'https://script.google.com/macros/s/AKfycbxBMxGcb-GtocX4hgmgfzsXP9IGgwluTlEttuPsJk0xIay5q3Rjx-TFRw2q2T9XM9QfkQ/exec';
// Mirror ke Google Sheets hanya bila diminta eksplisit (USE_GAS=true). Sumber data utama = PostgreSQL.
const ENABLE_GAS_SYNC = process.env.USE_GAS === 'true';
// Di produksi SESSION_SECRET wajib diatur; tanpa itu API menolak melayani (lihat dispatch()).
const SESSION_SECRET = process.env.SESSION_SECRET || (IS_PRODUCTION ? '' : 'dev-only-session-secret-' + __dirname);

let gasInitPromise = null;
let gasSynced = false;
let cachedGasToken = null;
let cachedGasTokenExp = 0;

function createStatelessToken(user) {
  const payload = {
    user_id: user.user_id,
    username: user.username,
    full_name: user.full_name,
    role: user.role,
    iat: Date.now(),
    exp: user.expires_at ? new Date(user.expires_at).getTime() : (Date.now() + 8 * 60 * 60 * 1000)
  };
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(b64).digest('base64url');
  return 'cc1.' + b64 + '.' + sig;
}

function resolveToken(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return rawToken;
  const trimmed = rawToken.trim();
  if (!trimmed.startsWith('cc1.')) return trimmed;

  const parts = trimmed.split('.');
  if (parts.length !== 3) return trimmed;

  const b64 = parts[1];
  const sig = parts[2];
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(b64).digest('base64url');
  if (sig.length !== expectedSig.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) {
    return trimmed;
  }

  try {
    const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (!payload.user_id || !payload.exp || Date.now() > payload.exp) {
      return trimmed;
    }
    const internalToken = crypto.createHash('sha256').update(trimmed).digest('hex');
    const existingUser = DatabaseHelper.getRowByPk("USERS", "user_id", payload.user_id);
    // Token hanya boleh "menghidupkan" sesi bila diterbitkan SETELAH pencabutan sesi terakhir
    // (logout / ganti password / reset oleh Owner). Token lama tanpa iat tidak dihidupkan kembali.
    const revokedAt = existingUser && existingUser.sessions_revoked_at ? new Date(existingUser.sessions_revoked_at).getTime() : 0;
    const revivable = typeof payload.iat === 'number' && payload.iat > revokedAt;
    if (existingUser && revivable && existingUser.session_token !== internalToken) {
      DatabaseHelper.updateRowByPk("USERS", "user_id", payload.user_id, {
        session_token: internalToken,
        session_expires_at: new Date(payload.exp)
      });
    }
    return internalToken;
  } catch (e) {
    return trimmed;
  }
}

function callGasProxy(payload, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify(payload);
    const timer = setTimeout(() => reject(new Error('GAS request timeout')), timeoutMs);
    const reqGas = https.request(GAS_WEBAPP_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
        'Content-Length': Buffer.byteLength(postData)
      }
    }, (gasRes) => {
      const handleStream = (stream) => {
        let body = '';
        stream.on('data', chunk => body += chunk);
        stream.on('end', () => {
          clearTimeout(timer);
          try { resolve(JSON.parse(body)); } catch (e) { resolve({ raw: body, success: true }); }
        });
      };
      if (gasRes.headers.location) {
        https.get(gasRes.headers.location, handleStream).on('error', err => {
          clearTimeout(timer);
          reject(err);
        });
      } else {
        handleStream(gasRes);
      }
    });
    reqGas.on('error', err => {
      clearTimeout(timer);
      reject(err);
    });
    reqGas.write(postData);
    reqGas.end();
  });
}

async function getGasServiceToken() {
  if (cachedGasToken && Date.now() < cachedGasTokenExp) return cachedGasToken;
  const gasUser = process.env.GAS_SYNC_USER || 'hafiz';
  const gasPass = process.env.GAS_SYNC_PASS || '';
  if (!gasPass) return null;
  const loginRes = await callGasProxy({ action: 'login', username: gasUser, password: gasPass }, 5000);
  if (loginRes && loginRes.success && loginRes.token) {
    cachedGasToken = loginRes.token;
    cachedGasTokenExp = Date.now() + 4 * 60 * 60 * 1000;
    return cachedGasToken;
  }
  return null;
}

async function syncGasDeleteProduct(productId) {
  if (!ENABLE_GAS_SYNC || !productId) return;
  try {
    const gasToken = await getGasServiceToken();
    if (!gasToken) return;
    const delRes = await callGasProxy({ action: 'products/delete', token: gasToken, id: productId, product_id: productId }, 4000);
    if (!delRes || !delRes.success) {
      // Fallback if live GAS Web App hasn't been re-deployed with products/delete yet
      await callGasProxy({ action: 'products/save', token: gasToken, product_id: productId, is_active: false, is_published: false }, 4000);
    }
  } catch (e) {}
}

async function syncGasSaveProduct(data) {
  if (!ENABLE_GAS_SYNC) return;
  try {
    const gasToken = await getGasServiceToken();
    if (!gasToken) return;
    await callGasProxy({ action: 'products/save', token: gasToken, ...data }, 4000);
  } catch (e) {}
}

async function syncGasSaveVariant(data) {
  if (!ENABLE_GAS_SYNC) return;
  try {
    const gasToken = await getGasServiceToken();
    if (!gasToken) return;
    await callGasProxy({ action: 'variants/save', token: gasToken, ...data }, 4000);
  } catch (e) {}
}

// Initial sync from Google Sheets to warm up products on cold start
async function initSyncFromGAS() {
  if (!ENABLE_GAS_SYNC || gasSynced) return;
  try {
    const cat = await callGasProxy({ action: 'storefront/catalog' }, 6000);
    if (cat && cat.success && Array.isArray(cat.products) && cat.products.length > 0) {
      const existing = ProductService.getProductsList();
      if (!existing || existing.length === 0) {
        cat.products.forEach(p => {
          try {
            ProductService.saveProduct({
              product_id: p.product_id,
              product_name: p.product_name,
              category_id: p.category_id,
              model: p.model,
              description: p.description,
              image_url: p.image_url,
              is_active: true,
              is_published: true
            }, "SYSTEM_GAS_SYNC");
            if (p.variants) {
              p.variants.forEach(v => {
                if (!v.variant_id || v.variant_id === 'VAR-DEFAULT') return;
                ProductService.saveVariant({
                  variant_id: v.variant_id,
                  product_id: p.product_id,
                  sku: v.sku,
                  color: v.color,
                  size: v.size,
                  catalog_price: v.catalog_price
                }, "SYSTEM_GAS_SYNC");
                // Stok TIDAK diimpor dari katalog: stok tanpa batch FIFO akan merusak HPP.
              });
            }
          } catch (e) {}
        });
      }
    }
    gasSynced = true;
  } catch (err) {
    gasSynced = true;
  }
}

function ensureSyncedFromGAS() {
  if (!ENABLE_GAS_SYNC || gasSynced) return Promise.resolve();
  if (!gasInitPromise) {
    gasInitPromise = initSyncFromGAS();
  }
  return gasInitPromise;
}

function parseRequestUrl(rawUrl) {
  let u;
  try { u = new URL(rawUrl || '/', 'http://localhost'); } catch (e) { u = new URL('/', 'http://localhost'); }
  const query = Object.create(null);
  for (const [k, v] of u.searchParams) query[k] = v;
  const pathname = u.pathname || '/';
  return { pathname, query };
}

async function handleRequest(req, res) {
  const parsedUrl = parseRequestUrl(req.url);
  const pathname = parsedUrl.pathname;

  // -------------------------------------------------------------
  // API ROUTING & GAS GATEWAY
  // -------------------------------------------------------------
  if (pathname.startsWith('/api/') || pathname === '/exec') {
    res.setHeader('Content-Type', 'application/json; charset=UTF-8');

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Session-Token');

    if (req.method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }

    // Helper: Parse POST Body
    function getRequestBody(cb) {
      if (req.body && typeof req.body === 'object') {
        cb(req.body);
        return;
      }
      if (req.body && typeof req.body === 'string') {
        try {
          cb(JSON.parse(req.body));
        } catch (e) {
          cb({});
        }
        return;
      }
      let body = '';
      req.on('data', chunk => { body += chunk.toString(); });
      req.on('end', () => {
        try {
          const json = body ? JSON.parse(body) : {};
          cb(json);
        } catch (e) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: "Invalid JSON body" }));
        }
      });
    }

    // Helper: Extract Token from Authorization Header or Query (Header is prioritized for security)
    function extractToken() {
      const authHeader = req.headers['authorization'];
      if (authHeader && authHeader.startsWith('Bearer ')) {
        return resolveToken(authHeader.substring(7).trim());
      }
      if (req.headers['x-session-token']) {
        return resolveToken(req.headers['x-session-token'].trim());
      }
      return parsedUrl.query.token ? resolveToken(parsedUrl.query.token) : null;
    }

    // 0. Google Apps Script Web App Gateway (/exec & /api/gas)
    if (pathname === '/exec' || pathname === '/api/gas') {
      if (req.method === 'GET') {
        const gasEvent = {
          parameter: parsedUrl.query,
          pathInfo: parsedUrl.query.action || ""
        };
        const output = WebAppRouter.handleRequest('GET', gasEvent);
        const json = JSON.parse(output.getContent());
        res.writeHead(json.statusCode || (json.success ? 200 : 400), { 'Content-Type': 'application/json' });
        res.end(output.getContent());
        return;
      }
      if (req.method === 'POST') {
        getRequestBody(data => {
          const gasEvent = {
            parameter: parsedUrl.query,
            postData: { contents: JSON.stringify(data) }
          };
          const output = WebAppRouter.handleRequest('POST', gasEvent);
          const json = JSON.parse(output.getContent());
          res.writeHead(json.statusCode || (json.success ? 200 : 400), { 'Content-Type': 'application/json' });
          res.end(output.getContent());
        });
        return;
      }
    }

    // 1. POST /api/login
    if (pathname === '/api/login' && req.method === 'POST') {
      getRequestBody(data => {
        const result = AdminController.login(data.username, data.password);
        if (result.success && result.user) {
          const statelessToken = createStatelessToken(result.user);
          const internalToken = crypto.createHash('sha256').update(statelessToken).digest('hex');
          DatabaseHelper.updateRowByPk("USERS", "user_id", result.user.user_id, {
            session_token: internalToken,
            session_expires_at: new Date(result.user.expires_at)
          });
          result.token = statelessToken;
        }
        res.writeHead(result.success ? 200 : 401);
        res.end(JSON.stringify(result));
      });
      return;
    }

    // 2. GET /api/session
    if (pathname === '/api/session' && req.method === 'GET') {
      const token = extractToken();
      const result = AdminController.getSessionUser(token);
      res.writeHead(result.success ? 200 : 401);
      res.end(JSON.stringify(result));
      return;
    }

    // 3. POST /api/logout
    if (pathname === '/api/logout' && req.method === 'POST') {
      getRequestBody(data => {
        const token = data.token ? resolveToken(data.token) : extractToken();
        const result = AdminController.logout(token);
        res.writeHead(200);
        res.end(JSON.stringify(result));
      });
      return;
    }

    // 3b. POST /api/auth/change-password  { old_password, new_password, target_username? }
    if (pathname === '/api/auth/change-password' && req.method === 'POST') {
      getRequestBody(data => {
        try {
          const token = extractToken();
          const result = AuthService.changePassword(token, data.old_password, data.new_password, data.target_username);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (e) {
          const msg = e.message || String(e);
          res.writeHead(msg.startsWith('401') ? 401 : msg.startsWith('403') ? 403 : 400);
          res.end(JSON.stringify({ success: false, error: msg }));
        }
      });
      return;
    }

    // 3c. POST /api/auth/create-admin { username, full_name, password }  |  POST /api/auth/user-active { username, active }  (Owner)
    if ((pathname === '/api/auth/create-admin' || pathname === '/api/auth/user-active') && req.method === 'POST') {
      getRequestBody(data => {
        try {
          const token = extractToken();
          const result = pathname === '/api/auth/create-admin'
            ? AuthService.createAdminAccount(token, String(data.username || ''), String(data.full_name || ''), String(data.password || ''))
            : AuthService.setUserActive(token, data.username, data.active);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (e) {
          const msg = e.message || String(e);
          res.writeHead(msg.startsWith('401') ? 401 : msg.startsWith('403') ? 403 : 400);
          res.end(JSON.stringify({ success: false, error: msg }));
        }
      });
      return;
    }

    // 4. GET /api/dashboard
    if (pathname === '/api/dashboard' && req.method === 'GET') {
      await ensureSyncedFromGAS();
      const token = extractToken();
      const month = parsedUrl.query.month;
      const year = parsedUrl.query.year;
      const result = AdminController.getDashboardData(token, month, year);
      res.writeHead(result.success ? 200 : (result.statusCode || 400));
      res.end(JSON.stringify(result));
      return;
    }

    // 5. GET /api/products
    if (pathname === '/api/products' && req.method === 'GET') {
      await ensureSyncedFromGAS();
      const token = extractToken();
      const result = AdminController.getProducts(token, parsedUrl.query);
      res.writeHead(result.success ? 200 : (result.statusCode || 400));
      res.end(JSON.stringify(result));
      return;
    }

    // 6. GET /api/products/detail
    if (pathname === '/api/products/detail' && req.method === 'GET') {
      await ensureSyncedFromGAS();
      const token = extractToken();
      const result = AdminController.getProductDetail(token, parsedUrl.query.id);
      res.writeHead(result.success ? 200 : (result.statusCode || 400));
      res.end(JSON.stringify(result));
      return;
    }

    // 7. POST /api/products (Create / Update Product)
    if (pathname === '/api/products' && req.method === 'POST') {
      getRequestBody(async data => {
        await ensureSyncedFromGAS();
        const token = extractToken();
        const result = AdminController.saveProduct(token, data);
        if (result.success && ENABLE_GAS_SYNC) {
          const syncPayload = Object.assign({}, data, { product_id: result.product_id || data.product_id });
          await syncGasSaveProduct(syncPayload);
        }
        res.writeHead(result.success ? 200 : (result.statusCode || 400));
        res.end(JSON.stringify(result));
      });
      return;
    }

    // 7b. DELETE /api/products or POST /api/products/delete (Delete Product)
    if ((pathname === '/api/products' && req.method === 'DELETE') || (pathname === '/api/products/delete' && req.method === 'POST')) {
      getRequestBody(async data => {
        await ensureSyncedFromGAS();
        const token = extractToken();
        const productId = parsedUrl.query.product_id || data.product_id;
        const result = AdminController.deleteProduct(token, productId);
        if (result.success && ENABLE_GAS_SYNC) {
          await syncGasDeleteProduct(productId);
        }
        res.writeHead(result.success ? 200 : (result.statusCode || 400));
        res.end(JSON.stringify(result));
      });
      return;
    }

    // 7c-pre. POST /api/imgbb-upload (Server-side ImgBB Upload Proxy to bypass Indonesian ISP blocking)
    if (pathname === '/api/imgbb-upload' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      getRequestBody(data => {
        try {
          const rawImage = data.image || data.data || "";
          if (!rawImage) {
            res.writeHead(400);
            res.end(JSON.stringify({ success: false, error: "Data gambar kosong." }));
            return;
          }
          const b64 = rawImage.includes(',') ? rawImage.split(',')[1] : rawImage;
          let imgbbKey = process.env.IMGBB_API_KEY || "";
          if (!imgbbKey) {
            const keyRow = DatabaseHelper.getRowByPk("PENGATURAN", "setting_key", "IMGBB_API_KEY");
            imgbbKey = keyRow && keyRow.setting_value ? String(keyRow.setting_value).trim() : "";
          }
          if (!imgbbKey) {
            res.writeHead(503);
            res.end(JSON.stringify({ success: false, error: "IMGBB_API_KEY belum diatur di environment variables server." }));
            return;
          }
          const formBody = new URLSearchParams({ image: b64 });
          if (data.name) formBody.append('name', String(data.name).slice(0, 60));
          const postStr = formBody.toString();

          const timer = setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(504);
              res.end(JSON.stringify({ success: false, error: "ImgBB upload timeout" }));
            }
          }, 12000);

          const upReq = https.request(`https://api.imgbb.com/1/upload?key=${imgbbKey}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'Content-Length': Buffer.byteLength(postStr)
            }
          }, upRes => {
            let body = '';
            upRes.on('data', chunk => body += chunk);
            upRes.on('end', () => {
              clearTimeout(timer);
              if (res.writableEnded) return;
              try {
                const parsed = JSON.parse(body);
                if (parsed && parsed.success && parsed.data && parsed.data.url) {
                  res.writeHead(200);
                  res.end(JSON.stringify({ success: true, url: parsed.data.url }));
                } else {
                  res.writeHead(400);
                  res.end(JSON.stringify({ success: false, error: (parsed && parsed.error && parsed.error.message) || "Gagal upload ke ImgBB" }));
                }
              } catch (e) {
                res.writeHead(502);
                res.end(JSON.stringify({ success: false, error: "Invalid ImgBB response" }));
              }
            });
          });
          upReq.on('error', err => {
            clearTimeout(timer);
            if (!res.writableEnded) {
              res.writeHead(502);
              res.end(JSON.stringify({ success: false, error: err.message }));
            }
          });
          upReq.write(postStr);
          upReq.end();
        } catch (err) {
          if (!res.writableEnded) {
            res.writeHead(400);
            res.end(JSON.stringify({ success: false, error: err.message }));
          }
        }
      });
      return;
    }

    // 7c. GET /api/image-proxy (Bypass ISP censorship / DNS blocking in Indonesia)
    if (pathname === '/api/image-proxy' && req.method === 'GET') {
      const targetUrl = parsedUrl.query.url;
      if (!targetUrl || !targetUrl.startsWith('http')) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: "Missing or invalid url" }));
        return;
      }
      const client = targetUrl.startsWith('https') ? require('https') : require('http');
      const proxyReq = client.get(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      }, imgRes => {
        if (imgRes.statusCode >= 300 && imgRes.statusCode < 400 && imgRes.headers.location) {
          const redirClient = imgRes.headers.location.startsWith('https') ? require('https') : require('http');
          redirClient.get(imgRes.headers.location, redirRes => {
            res.writeHead(redirRes.statusCode, {
              'Content-Type': redirRes.headers['content-type'] || 'image/jpeg',
              'Cache-Control': 'public, max-age=86400',
              'Access-Control-Allow-Origin': '*'
            });
            redirRes.pipe(res);
          }).on('error', () => { res.writeHead(502); res.end('Proxy redirect error'); });
          return;
        }
        res.writeHead(imgRes.statusCode, {
          'Content-Type': imgRes.headers['content-type'] || 'image/jpeg',
          'Cache-Control': 'public, max-age=86400',
          'Access-Control-Allow-Origin': '*'
        });
        imgRes.pipe(res);
      });
      proxyReq.on('error', err => {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: "Failed to proxy image: " + err.message }));
      });
      return;
    }

    // 8. POST /api/variants (Create / Update Variant)
    if (pathname === '/api/variants' && req.method === 'POST') {
      getRequestBody(async data => {
        await ensureSyncedFromGAS();
        const token = extractToken();
        const result = AdminController.saveVariant(token, data);
        if (result.success && ENABLE_GAS_SYNC) {
          const syncPayload = Object.assign({}, data, { variant_id: result.variant_id || data.variant_id });
          await syncGasSaveVariant(syncPayload);
        }
        res.writeHead(result.success ? 200 : (result.statusCode || 400));
        res.end(JSON.stringify(result));
      });
      return;
    }

    // 8b. POST /api/variants/batch (Create Multiple Variants at Once)
    if (pathname === '/api/variants/batch' && req.method === 'POST') {
      getRequestBody(async data => {
        await ensureSyncedFromGAS();
        const token = extractToken();
        const variants = data.variants || [];
        if (!Array.isArray(variants) || variants.length === 0) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: "Daftar varian kosong." }));
          return;
        }
        const results = [];
        const errors = [];
        const gasSyncPromises = [];
        for (const v of variants) {
          const resV = AdminController.saveVariant(token, v);
          if (resV.success) {
            results.push(resV);
            if (ENABLE_GAS_SYNC) {
              const syncPayload = Object.assign({}, v, { variant_id: resV.variant_id || v.variant_id });
              gasSyncPromises.push(syncGasSaveVariant(syncPayload));
            }
          } else {
            errors.push({ sku: v.sku, error: resV.error });
          }
        }
        if (gasSyncPromises.length > 0) {
          await Promise.allSettled(gasSyncPromises);
        }
        res.writeHead(errors.length > 0 && results.length === 0 ? 400 : 200);
        res.end(JSON.stringify({
          success: errors.length === 0,
          createdCount: results.length,
          errors: errors,
          results: results
        }));
      });
      return;
    }

    // 8c. POST /api/upload-images (Upload Local Images to /uploads/)
    if (pathname === '/api/upload-images' && req.method === 'POST') {
      getRequestBody(data => {
        const token = extractToken();
        const session = AuthService.validateSession(token);
        if (!session.valid) {
          res.writeHead(401);
          res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
          return;
        }

        try {
          const images = data.images || [];
          if (!Array.isArray(images) || images.length === 0) {
            res.writeHead(400);
            res.end(JSON.stringify({ success: false, error: "Tidak ada gambar yang diunggah." }));
            return;
          }

          const uploadsDir = path.join(PUBLIC_DIR, 'uploads');
          if (!fs.existsSync(uploadsDir)) {
            fs.mkdirSync(uploadsDir, { recursive: true });
          }

          const savedUrls = [];
          for (let i = 0; i < images.length; i++) {
            const item = images[i];
            if (!item) continue;
            
            // Check if already an existing URL (e.g. starts with http or /uploads/)
            if (typeof item === 'string' && (item.startsWith('http') || item.startsWith('/uploads/'))) {
              savedUrls.push(item);
              continue;
            }
            if (item.url && (item.url.startsWith('http') || item.url.startsWith('/uploads/'))) {
              savedUrls.push(item.url);
              continue;
            }

            const rawData = item.data || item.base64 || (typeof item === 'string' ? item : null);
            if (!rawData) continue;

            const matches = rawData.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
            let ext = '.jpg';
            let buffer;
            if (matches && matches.length === 3) {
              const mime = matches[1].toLowerCase();
              if (mime.includes('png')) ext = '.png';
              else if (mime.includes('webp')) ext = '.webp';
              else if (mime.includes('gif')) ext = '.gif';
              buffer = Buffer.from(matches[2], 'base64');
            } else {
              buffer = Buffer.from(rawData, 'base64');
            }

            const rawName = item.name || `photo_${i}`;
            const cleanName = rawName.toLowerCase().replace(/[^a-z0-9_-]/g, '_').replace(/\.[^/.]+$/, "");
            const filename = `prod_${Date.now()}_${i}_${cleanName.slice(0, 30)}${ext}`;
            const targetPath = path.join(uploadsDir, filename);
            try {
              fs.writeFileSync(targetPath, buffer);
              savedUrls.push(`/uploads/${filename}`);
            } catch (writeErr) {
              // On read-only serverless environments, retain rawData as fallback
              savedUrls.push(rawData);
            }
          }

          res.writeHead(200);
          res.end(JSON.stringify({ success: true, urls: savedUrls }));
        } catch (err) {
          res.writeHead(500);
          res.end(JSON.stringify({ success: false, error: "Gagal menyimpan gambar: " + err.message }));
        }
      });
      return;
    }

    // 9. GET /api/inventory
    if (pathname === '/api/inventory' && req.method === 'GET') {
      await ensureSyncedFromGAS();
      const token = extractToken();
      const result = AdminController.getInventory(token, parsedUrl.query);
      res.writeHead(result.success ? 200 : (result.statusCode || 400));
      res.end(JSON.stringify(result));
      return;
    }

    // 10. POST /api/stock/receive (Receive Stock In: Owned / Consignment)
    if (pathname === '/api/stock/receive' && req.method === 'POST') {
      getRequestBody(data => {
        const token = extractToken();
        const result = AdminController.receiveStock(token, data);
        res.writeHead(result.success ? 200 : (result.statusCode || 400));
        res.end(JSON.stringify(result));
      });
      return;
    }

    // 10b. POST /api/stock/adjust (Koreksi stok / stock opname: hilang, rusak, selisih hitung — Owner Only)
    if (pathname === '/api/stock/adjust' && req.method === 'POST') {
      const session = AuthService.validateSession(extractToken());
      if (!session.valid) { res.writeHead(401); res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." })); return; }
      if (session.user.role !== 'OWNER') { res.writeHead(403); res.end(JSON.stringify({ success: false, error: "Koreksi stok hanya untuk Owner." })); return; }
      getRequestBody(data => {
        try {
          const r = InventoryService.adjustStock(data.variant_id, data.stock_category, data.quantity, data.reason, session.user.username,
            { unitCost: data.unit_cost, vendorId: data.vendor_id });
          res.writeHead(200); res.end(JSON.stringify(r));
        } catch (err) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: err.message })); }
      });
      return;
    }

    // 11. GET /api/stock/movements
    if (pathname === '/api/stock/movements' && req.method === 'GET') {
      const token = extractToken();
      const result = AdminController.getStockMovements(token, parsedUrl.query);
      res.writeHead(result.success ? 200 : (result.statusCode || 400));
      res.end(JSON.stringify(result));
      return;
    }

    // 12. GET /api/metadata (Categories & Vendors)
    if (pathname === '/api/metadata' && req.method === 'GET') {
      const token = extractToken();
      const result = AdminController.getMasterMetadata(token);
      res.writeHead(result.success ? 200 : (result.statusCode || 400));
      res.end(JSON.stringify(result));
      return;
    }

    // 13. GET /api/storefront/catalog (Public Customer Catalog)
    if (pathname === '/api/storefront/catalog' && req.method === 'GET') {
      await ensureSyncedFromGAS();
      const result = StorefrontService.getCatalog(parsedUrl.query);
      res.writeHead(result.success ? 200 : 400);
      res.end(JSON.stringify(result));
      return;
    }

    // 13b. GET /api/storefront/settings (Public Storefront Contact & Brand Info)
    if (pathname === '/api/storefront/settings' && req.method === 'GET') {
      try {
        const rows = DatabaseHelper.getAllRows("PENGATURAN");
        const map = {};
        rows.forEach(r => {
          if (r.setting_key) map[r.setting_key] = r.setting_value;
        });
        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          store_info: {
            store_name: map.STORE_NAME || "CrocsCircle.ID",
            whatsapp_number: map.WHATSAPP_NUMBER || "6281234567890",
            tiktok_handle: map.TIKTOK_HANDLE || "@crocscircle.id",
            instagram_handle: map.INSTAGRAM_HANDLE || "@crocscircle.id",
            warehouse_location: map.WAREHOUSE_LOCATION || "Jakarta & Tangerang"
          }
        }));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 14. GET /api/storefront/product (Public Product Detail)
    if (pathname === '/api/storefront/product' && req.method === 'GET') {
      try {
        const prodId = parsedUrl.query.id || parsedUrl.query.product_id;
        const result = StorefrontService.getProductDetail(prodId);
        res.writeHead(result.success ? 200 : 404);
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(404);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 15. POST /api/storefront/validate-cart (Server-Side Cart Price & Availability Verification)
    if (pathname === '/api/storefront/validate-cart' && req.method === 'POST') {
      getRequestBody(data => {
        const result = StorefrontService.validateCart(data.items);
        res.writeHead(result.valid ? 200 : 400);
        res.end(JSON.stringify(result));
      });
      return;
    }

    // 16. POST /api/storefront/checkout-whatsapp (WhatsApp Order Inquiry Generator)
    if (pathname === '/api/storefront/checkout-whatsapp' && req.method === 'POST') {
      getRequestBody(data => {
        try {
          const result = StorefrontService.generateWhatsAppOrder(data);
          res.writeHead(result.success ? 200 : 400);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 17. POST /api/sales/create (Kasir & POS Transaction Recording)
    if (pathname === '/api/sales/create' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid atau telah kedaluwarsa." }));
        return;
      }
      getRequestBody(data => {
        try {
          data.created_by = session.user.username;
          data.caller_token = token;
          const result = SalesService.createSale(data);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 18. GET /api/sales/list (Sales History with RBAC Sanitization)
    if (pathname === '/api/sales/list' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      try {
        const result = SalesService.getSalesList(parsedUrl.query, token);
        res.writeHead(200);
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 19. GET /api/sales/detail (Sales Detail by ID)
    if (pathname === '/api/sales/detail' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      try {
        const salesId = parsedUrl.query.id || parsedUrl.query.sales_id;
        const result = SalesService.getSaleById(salesId);
        res.writeHead(result ? 200 : 404);
        res.end(JSON.stringify(result ? { success: true, sale: result.header, details: result.details } : { success: false, error: "Transaksi tidak ditemukan" }));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 20. POST /api/sales/return (Process Sale Item Return)
    if (pathname === '/api/sales/return' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      getRequestBody(data => {
        try {
          const result = SalesService.returnSaleItem(
            data.sales_id,
            data.sales_detail_id || data.detail_id,
            data.quantity,
            data.reason,
            session.user.username,
            data.return_date,
            data.idempotency_key
          );
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 21. POST /api/sales/parse-wa (Parse & Validate Pasted WhatsApp Order Text)
    if (pathname === '/api/sales/parse-wa' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      getRequestBody(data => {
        try {
          const result = StorefrontService.parseWhatsAppOrderText(data.raw_text);
          res.writeHead(result.success ? 200 : 400);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 22. GET /api/pos/variants (Real-Time Variants & Stock Lookup for POS Terminal)
    if (pathname === '/api/pos/variants' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      try {
        const allProds = DatabaseHelper.getAllRows("MASTER_PRODUK", p => p.is_active === true || p.is_active === "true" || p.is_active === 1 || p.is_active === undefined);
        const allVars = DatabaseHelper.getAllRows("VARIAN_PRODUK", v => v.is_active === true || v.is_active === "true" || v.is_active === 1 || v.is_active === undefined);
        const allStocks = DatabaseHelper.getAllRows("STOK");
        const allLots = DatabaseHelper.getAllRows("BATCH_KONSINYASI", l => (l.status === "ACTIVE" || !l.status) && Number(l.remaining_qty) > 0);
        const allVendors = DatabaseHelper.getAllRows("VENDORS");
        const ownedSources = InventoryService.listOwnedBatchSources();

        const prodMap = {};
        allProds.forEach(p => { prodMap[p.product_id] = p; });

        const stockMap = {};
        allStocks.forEach(s => { stockMap[s.variant_id] = s; });

        const vendorMap = {};
        allVendors.forEach(v => { vendorMap[v.vendor_id] = v; });

        const posVariants = allVars.map(v => {
          const p = prodMap[v.product_id] || {};
          const stk = stockMap[v.variant_id] || {};

          const ownedPhys = Number(stk.owned_physical_stock) || 0;
          const ownedRes = Number(stk.owned_reserved_stock) || 0;
          const ownedAvail = Math.max(0, ownedPhys - ownedRes);

          const consPhys = Number(stk.consignment_physical_stock) || 0;
          const consRes = Number(stk.consignment_reserved_stock) || 0;
          const consAvail = Math.max(0, consPhys - consRes);

          const varLots = allLots.filter(l => String(l.variant_id) === String(v.variant_id)).map(l => {
            const vnd = vendorMap[l.vendor_id] || {};
            // Syarat efektif = syarat khusus lot (bila ada) menggantikan syarat vendor — fungsi yang sama dengan backend.
            let share = 0, feeType = "FIXED_PER_UNIT", feeValue = 0, minPrice = 0, termsMissing = false;
            try {
              const eff = InventoryService.resolveEffectiveTerms(l, Object.assign({ vendor_id: l.vendor_id }, vnd));
              share = eff.share; feeType = eff.feeType; feeValue = eff.fee;
              minPrice = eff.minPrice > 0 ? eff.minPrice : (share > 0 ? share + (feeType === "PERCENTAGE" ? 0 : feeValue) : 0);
            } catch (e) { termsMissing = true; }
            return {
              lot_id: l.consignment_lot_id,
              vendor_id: l.vendor_id,
              vendor_name: vnd.vendor_name || l.vendor_id,
              remaining_qty: Number(l.remaining_qty) || 0,
              fixed_share: share,
              min_selling_price: minPrice,
              fee_type: feeType,
              fee_value: feeValue,
              terms_missing: termsMissing
            };
          });

          return {
            variant_id: v.variant_id,
            sku: v.sku,
            product_id: v.product_id,
            product_name: p.product_name || "Produk",
            model: p.model || "",
            image_url: p.image_url || "",
            color: v.color || "-",
            size: v.size || "-",
            catalog_price: Number(v.catalog_price) || 0,
            owned_available_stock: ownedAvail,
            consignment_available_stock: consAvail,
            total_available_stock: ownedAvail + consAvail,
            consignment_lots: varLots,
            owned_batches: ownedSources[v.variant_id] || []
          };
        });

        res.writeHead(200);
        res.end(JSON.stringify({ success: true, count: posVariants.length, variants: posVariants }));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 23. POST /api/po/create (Create Pre-Order)
    if (pathname === '/api/po/create' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      getRequestBody(data => {
        try {
          data.created_by = session.user.username;
          const result = POService.createPreOrder(data);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 24. GET /api/po/list (Filterable Pre-Order List)
    if (pathname === '/api/po/list' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      try {
        const filters = {
          payment_status: parsedUrl.query.payment_status,
          procurement_status: parsedUrl.query.procurement_status,
          fulfillment_status: parsedUrl.query.fulfillment_status,
          startDate: parsedUrl.query.startDate,
          endDate: parsedUrl.query.endDate,
          search: parsedUrl.query.search
        };
        const result = POService.getPOList(filters, token);
        res.writeHead(200);
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 24b. GET /api/po/prospects (Calon pembeli dari CRM, belum bayar)
    if (pathname === '/api/po/prospects' && req.method === 'GET') {
      const session = AuthService.validateSession(extractToken());
      if (!session.valid) { res.writeHead(401); res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." })); return; }
      try { res.writeHead(200); res.end(JSON.stringify(POService.listProspects())); }
      catch (err) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: err.message })); }
      return;
    }

    // 24d. POST /api/po/prospect-add (Catat calon pembeli baru dari chat WA)
    if (pathname === '/api/po/prospect-add' && req.method === 'POST') {
      const session = AuthService.validateSession(extractToken());
      if (!session.valid) { res.writeHead(401); res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." })); return; }
      getRequestBody(data => {
        try {
          const result = POService.addProspect(Object.assign({}, data, { created_by: session.user.username }));
          res.writeHead(200); res.end(JSON.stringify(result));
        } catch (err) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: err.message })); }
      });
      return;
    }

    // 24c. POST /api/po/prospect-stage (Ubah tahap prospek: TANYA / BELUM_BAYAR / JADI_PO / BATAL)
    if (pathname === '/api/po/prospect-stage' && req.method === 'POST') {
      const session = AuthService.validateSession(extractToken());
      if (!session.valid) { res.writeHead(401); res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." })); return; }
      getRequestBody(data => {
        try {
          const result = POService.updateProspectStage(data.prospect_id, data.stage, data.notes, session.user.username, data.converted_po_id);
          res.writeHead(200); res.end(JSON.stringify(result));
        } catch (err) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: err.message })); }
      });
      return;
    }

    // 25. GET /api/po/detail (Pre-Order Detail with Payments)
    if (pathname === '/api/po/detail' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      try {
        const poId = parsedUrl.query.id || parsedUrl.query.po_id;
        const result = POService.getPOById(poId);
        res.writeHead(result ? 200 : 404);
        res.end(JSON.stringify(result ? { success: true, ...result } : { success: false, error: "PO tidak ditemukan" }));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 26. POST /api/po/payment (Record PO Down Payment or Settlement)
    if (pathname === '/api/po/payment' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      getRequestBody(data => {
        try {
          data.created_by = session.user.username;
          const result = POService.recordPayment(data.po_id, data);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 27. POST /api/po/procurement (Update Procurement Status)
    if (pathname === '/api/po/procurement' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      getRequestBody(data => {
        try {
          const result = POService.updateProcurementStatus(data.po_id, data.status, session.user.username);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 28. POST /api/po/allocate (Reserve/Allocate Stock for PO)
    if (pathname === '/api/po/allocate' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      getRequestBody(data => {
        try {
          const result = POService.allocateStockForPO(data.po_id, data.stock_category, session.user.username);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 29. POST /api/po/fulfill (Fulfill/Deliver Item to Customer)
    if (pathname === '/api/po/fulfill' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      getRequestBody(data => {
        try {
          const result = POService.fulfillPO(data.po_id, data.stock_category, session.user.username, data.fulfillment_date, data.source_batch_id);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 30. POST /api/po/cancel (Cancel Pre-Order with Refund Validation)
    if (pathname === '/api/po/cancel' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      getRequestBody(data => {
        try {
          const result = POService.cancelPO(
            data.po_id,
            data.reason,
            data.refund_amount,
            data.payment_method,
            data.stock_category,
            session.user.username,
            data.idempotency_key
          );
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }


    // 31. POST /api/purchases/create (Buat Faktur Pembelian Stok)
    if (pathname === '/api/purchases/create' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      getRequestBody(data => {
        try {
          data.created_by = session.user.username;
          const result = InventoryService.createPurchaseInvoice(data);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 32. POST /api/purchases/receive (Terima Pengiriman Fisik Barang)
    if (pathname === '/api/purchases/receive' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      getRequestBody(data => {
        try {
          data.created_by = session.user.username;
          const result = InventoryService.receivePurchaseShipment(data);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 32b. POST /api/purchases/payment (Perbarui Status Pembayaran Faktur)
    if (pathname === '/api/purchases/payment' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      getRequestBody(data => {
        try {
          const result = InventoryService.updatePurchasePaymentStatus(
            data.purchase_id,
            data.payment_status,
            data.notes,
            session.user.username
          );
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 32c. POST /api/purchases/payment-record (Catat Pembayaran Riil Bertahap Faktur Supplier)
    if (pathname === '/api/purchases/payment-record' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      getRequestBody(data => {
        try {
          data.created_by = session.user.username;
          const result = InventoryService.recordPurchasePayment(data);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 32d. GET /api/purchases/payments (Riwayat Pembayaran per Faktur)
    if (pathname === '/api/purchases/payments' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      try {
        const urlObj = new URL(req.url, 'http://localhost');
        const purchaseId = urlObj.searchParams.get('purchase_id');
        const result = InventoryService.getPurchasePayments(purchaseId);
        res.writeHead(200);
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 32e. GET /api/purchases/detail (Detail Faktur Pembelian + Item + Riwayat Terima)
    if (pathname === '/api/purchases/detail' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      try {
        const urlObj = new URL(req.url, 'http://localhost');
        const purchaseId = urlObj.searchParams.get('purchase_id');
        const result = InventoryService.getPurchaseDetail(purchaseId);
        res.writeHead(result.success ? 200 : 400);
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 33. GET /api/purchases/list (Daftar Faktur Pembelian)
    if (pathname === '/api/purchases/list' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      try {
        const urlObj = new URL(req.url, 'http://localhost');
        const filters = {
          payment_status: urlObj.searchParams.get('payment_status') || undefined,
          receiving_status: urlObj.searchParams.get('receiving_status') || undefined,
          vendor_id: urlObj.searchParams.get('vendor_id') || undefined,
          date_from: urlObj.searchParams.get('date_from') || undefined,
          date_to: urlObj.searchParams.get('date_to') || undefined
        };
        // Remove undefined keys
        Object.keys(filters).forEach(k => { if (!filters[k]) delete filters[k]; });
        const result = InventoryService.getPurchasesList(filters);
        res.writeHead(200);
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 34. POST /api/expenses/create (Catat Pengeluaran Operasional)
    if (pathname === '/api/expenses/create' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      getRequestBody(data => {
        try {
          data.created_by = session.user.username;
          const result = FinancialService.recordOperationalExpense(data);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 35. GET /api/expenses/list (Daftar Pengeluaran Operasional)
    if (pathname === '/api/expenses/list' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      try {
        const urlObj = new URL(req.url, 'http://localhost');
        const filters = {
          month: urlObj.searchParams.get('month') || undefined,
          year: urlObj.searchParams.get('year') || undefined,
          category: urlObj.searchParams.get('category') || undefined,
          payment_method: urlObj.searchParams.get('payment_method') || undefined,
          date_from: urlObj.searchParams.get('date_from') || undefined,
          date_to: urlObj.searchParams.get('date_to') || undefined
        };
        Object.keys(filters).forEach(k => { if (!filters[k]) delete filters[k]; });
        const result = FinancialService.getExpensesList(filters);
        res.writeHead(200);
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 35b. POST /api/expenses/void (Batalkan / Void Pengeluaran Operasional - Owner Only)
    if (pathname === '/api/expenses/void' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang dapat membatalkan pengeluaran." }));
        return;
      }
      getRequestBody(data => {
        try {
          const result = FinancialService.voidOperationalExpense(data.expense_id, data.reason, session.user.username);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // GET /api/reports/balancing (arus kas kumulatif seperti "Sheet Balancing", Owner Only)
    if (pathname === '/api/reports/balancing' && req.method === 'GET') {
      const session = AuthService.validateSession(extractToken());
      if (!session.valid) { res.writeHead(401); res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." })); return; }
      if (session.user.role !== 'OWNER') { res.writeHead(403); res.end(JSON.stringify({ success: false, error: "Balancing hanya untuk Owner." })); return; }
      const qs = parseRequestUrl(req.url).query; const m = parseInt(qs.month, 10), y = parseInt(qs.year, 10);
      if (!(m >= 1 && m <= 12) || !(y >= 2000 && y <= 2100)) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: "Parameter month/year tidak valid." })); return; }
      res.writeHead(200); res.end(JSON.stringify(FinancialService.getCumulativeBalancing(m, y)));
      return;
    }

    // GET /api/reports/monthly-summary (Ringkasan bulanan format sheet perusahaan, Owner Only)
    if (pathname === '/api/reports/monthly-summary' && req.method === 'GET') {
      const session = AuthService.validateSession(extractToken());
      if (!session.valid) { res.writeHead(401); res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." })); return; }
      if (session.user.role !== 'OWNER') { res.writeHead(403); res.end(JSON.stringify({ success: false, error: "Ringkasan keuangan hanya untuk Owner." })); return; }
      const qs = parseRequestUrl(req.url).query; const m = parseInt(qs.month, 10), y = parseInt(qs.year, 10);
      if (!(m >= 1 && m <= 12) || !(y >= 2000 && y <= 2100)) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: "Parameter month/year tidak valid." })); return; }
      res.writeHead(200); res.end(JSON.stringify(ClosingService.getMonthlySummary(m, y)));
      return;
    }

    // GET /api/reports/overview (Ringkasan keuangan bahasa awam: kas 2 kantong → laba → bagi hasil → hutang/piutang, Owner Only)
    if (pathname === '/api/reports/overview' && req.method === 'GET') {
      const session = AuthService.validateSession(extractToken());
      if (!session.valid) { res.writeHead(401); res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." })); return; }
      if (session.user.role !== 'OWNER') { res.writeHead(403); res.end(JSON.stringify({ success: false, error: "Ringkasan keuangan hanya untuk Owner." })); return; }
      const qs = parseRequestUrl(req.url).query; const m = parseInt(qs.month, 10), y = parseInt(qs.year, 10);
      if (!(m >= 1 && m <= 12) || !(y >= 2000 && y <= 2100)) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: "Parameter month/year tidak valid." })); return; }
      try { res.writeHead(200); res.end(JSON.stringify(ClosingService.getFinancialOverview(m, y))); }
      catch (err) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: err.message })); }
      return;
    }

    // 36. GET /api/reports/income-statement (Laporan Laba Rugi Bulanan, Owner Only)
    if (pathname === '/api/reports/income-statement' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang dapat mengakses Laporan Laba Rugi." }));
        return;
      }
      try {
        const urlObj = new URL(req.url, 'http://localhost');
        const now = new Date();
        const month = parseInt(urlObj.searchParams.get('month') || (now.getMonth() + 1), 10);
        const year = parseInt(urlObj.searchParams.get('year') || now.getFullYear(), 10);
        const result = FinancialService.calculateMonthlyIncomeStatement(month, year);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, report: result }));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 37. GET /api/reports/cash-flow (Laporan Arus Kas Bulanan, Owner Only)
    if (pathname === '/api/reports/cash-flow' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang dapat mengakses Laporan Arus Kas." }));
        return;
      }
      try {
        const urlObj = new URL(req.url, 'http://localhost');
        const now = new Date();
        const month = parseInt(urlObj.searchParams.get('month') || (now.getMonth() + 1), 10);
        const year = parseInt(urlObj.searchParams.get('year') || now.getFullYear(), 10);
        const result = FinancialService.getMonthlyCashFlowStatement(month, year);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, report: result }));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 38. GET /api/reports/vendor-reconciliation (Laporan Rekonsiliasi Vendor, Owner Only)
    if (pathname === '/api/reports/vendor-reconciliation' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang dapat mengakses Rekonsiliasi Vendor." }));
        return;
      }
      try {
        const urlObj = new URL(req.url, 'http://localhost');
        const vendorId = urlObj.searchParams.get('vendor_id');
        if (!vendorId) {
          // Jika vendor_id tidak diberikan, kembalikan daftar seluruh vendor aktif beserta ringkasannya
          const vendors = VendorService.getVendorList("ACTIVE");
          const summaries = vendors.map(v => VendorService.getVendorDashboardSummary(v.vendor_id));
          res.writeHead(200);
          res.end(JSON.stringify({ success: true, count: summaries.length, vendors: summaries }));
          return;
        }
        const result = VendorService.getVendorDashboardSummary(vendorId);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, report: result }));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 39. POST /api/finance/opening-cash (Pencatatan & Verifikasi Saldo Awal Kas, Owner Only)
    if (pathname === '/api/finance/opening-cash' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang dapat memverifikasi saldo awal kas." }));
        return;
      }
      getRequestBody(data => {
        try {
          const result = FinancialService.recordOpeningCashBalance(data, token);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 40. GET /api/finance/opening-cash (Query Saldo Awal Kas, Owner Only)
    if (pathname === '/api/finance/opening-cash' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang dapat melihat saldo awal kas." }));
        return;
      }
      try {
        const urlObj = new URL(req.url, 'http://localhost');
        const targetDate = urlObj.searchParams.get('date') || '2026-10-01';
        const result = FinancialService.getOpeningCashBalance(targetDate);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, opening_balance: result }));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 41. GET /api/closing/preview (Preview Laporan & Alokasi Laba Sebelum Tutup Buku, Owner Only)
    if (pathname === '/api/closing/preview' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang dapat mengakses preview tutup buku." }));
        return;
      }
      try {
        const urlObj = new URL(req.url, 'http://localhost');
        const now = new Date();
        const month = parseInt(urlObj.searchParams.get('month') || (now.getMonth() + 1), 10);
        const year = parseInt(urlObj.searchParams.get('year') || now.getFullYear(), 10);
        const result = ClosingService.previewMonthlyReport(month, year);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, preview: result }));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 42. POST /api/closing/close-period (Eksekusi Tutup Buku Bulanan, Owner Only)
    if (pathname === '/api/closing/close-period' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang berwenang menutup buku bulanan." }));
        return;
      }
      getRequestBody(data => {
        try {
          const result = ClosingService.closePeriod(
            data.month,
            data.year,
            token,
            data.notes,
            data.custom_percentages
          );
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 43. POST /api/closing/reopen-period (Membuka Kembali Periode yang Ditutup, Owner Only)
    if (pathname === '/api/closing/reopen-period' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang berwenang membuka kembali periode buku." }));
        return;
      }
      getRequestBody(data => {
        try {
          const result = ClosingService.reopenPeriod(
            data.period_id,
            token,
            data.reason
          );
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 44. GET /api/closing/fund-balances (Saldo Akumulatif 4 Pos Dana, Owner Only)
    if (pathname === '/api/closing/fund-balances' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang dapat mengakses saldo pos dana." }));
        return;
      }
      try {
        const result = ClosingService.getFundBalances();
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, fund_balances: result }));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // GET /api/closing/owner-ledger  |  POST /api/closing/talangan-reimburse  (Owner) — talangan & uang dipegang
    if ((pathname === '/api/closing/owner-ledger' && req.method === 'GET') || ((pathname === '/api/closing/talangan-reimburse' || pathname === '/api/closing/owner-loan') && req.method === 'POST')) {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) { res.writeHead(401); res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." })); return; }
      if (session.user.role !== 'OWNER') { res.writeHead(403); res.end(JSON.stringify({ success: false, error: "Hanya Owner." })); return; }
      if (req.method === 'GET') {
        try { res.writeHead(200); res.end(JSON.stringify(ClosingService.getOwnerLedger())); }
        catch (err) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: err.message })); }
        return;
      }
      getRequestBody(data => {
        try {
          const r = pathname === '/api/closing/owner-loan'
            ? ClosingService.recordOwnerLoan(data.fund_type, data.amount, token, data.notes)
            : ClosingService.reimburseOwnerTalangan(data.fund_type, data.amount, token, data.notes, data.date);
          res.writeHead(200); res.end(JSON.stringify(r));
        }
        catch (err) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: err.message })); }
      });
      return;
    }

    // POST /api/closing/emergency-income (Bunga / uang masuk langsung ke kantong Dana Darurat, Owner Only)
    if (pathname === '/api/closing/emergency-income' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) { res.writeHead(401); res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." })); return; }
      if (session.user.role !== 'OWNER') { res.writeHead(403); res.end(JSON.stringify({ success: false, error: "Hanya Owner." })); return; }
      getRequestBody(data => {
        try { const r = ClosingService.recordEmergencyFundIncome(data.amount, token, data.notes, data.date); res.writeHead(200); res.end(JSON.stringify(r)); }
        catch (err) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: err.message })); }
      });
      return;
    }

    // POST /api/closing/emergency-usage (Pakai Dana Darurat untuk biaya yang sudah dicatat, Owner Only)
    if (pathname === '/api/closing/emergency-usage' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) { res.writeHead(401); res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." })); return; }
      if (session.user.role !== 'OWNER') { res.writeHead(403); res.end(JSON.stringify({ success: false, error: "Hanya Owner." })); return; }
      getRequestBody(data => {
        try { const r = ClosingService.useEmergencyFund(data.amount, token, data.notes, data.date); res.writeHead(200); res.end(JSON.stringify(r)); }
        catch (err) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: err.message })); }
      });
      return;
    }

    // POST /api/closing/owner-repayment (Owner mentransfer balik uang perusahaan yang dipegangnya, Owner Only)
    if (pathname === '/api/closing/owner-repayment' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) { res.writeHead(401); res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." })); return; }
      if (session.user.role !== 'OWNER') { res.writeHead(403); res.end(JSON.stringify({ success: false, error: "Hanya Owner." })); return; }
      getRequestBody(data => {
        try { const r = ClosingService.recordOwnerRepayment(data.fund_type, data.amount, token, data.notes, data.date); res.writeHead(200); res.end(JSON.stringify(r)); }
        catch (err) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: err.message })); }
      });
      return;
    }

    // 45. POST /api/closing/fund-withdrawal (Pencatatan Penarikan Kas Fisik Owner/Darurat, Owner Only)
    if (pathname === '/api/closing/fund-withdrawal' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang berwenang mencatat penarikan dana." }));
        return;
      }
      getRequestBody(data => {
        try {
          const result = ClosingService.recordFundWithdrawal(
            data.fund_type,
            data.amount,
            token,
            data.notes
          );
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 45b. POST /api/vendors/create (Tambah Supplier / Vendor Baru, Owner Only)
    if (pathname === '/api/vendors/create' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang dapat menambah supplier/vendor baru." }));
        return;
      }
      getRequestBody(data => {
        try {
          const vName = String(data.vendor_name || "").trim();
          if (!vName) throw new Error("Nama supplier/vendor wajib diisi.");
          let vId = String(data.vendor_id || "").trim().toUpperCase();
          if (!vId) {
            const slug = vName.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'SUP';
            vId = `VND-${slug}-${Math.floor(100 + Math.random() * 900)}`;
          }
          const payload = Object.assign({}, data, { vendor_id: vId, vendor_name: vName });
          const result = VendorService.createVendor(payload, token);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // POST /api/vendors/update (Owner) — ubah data & syarat kesepakatan vendor
    if (pathname === '/api/vendors/update' && req.method === 'POST') {
      const token = extractToken();
      getRequestBody(data => {
        try {
          const result = VendorService.updateVendor(String(data.vendor_id || ''), data, token);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          const msg = err.message || String(err);
          res.writeHead(msg.startsWith('401') ? 401 : msg.startsWith('403') ? 403 : 400);
          res.end(JSON.stringify({ success: false, error: msg }));
        }
      });
      return;
    }

    // GET /api/vendors/list (Owner & Admin) — daftar vendor + syarat kesepakatan
    if (pathname === '/api/vendors/list' && req.method === 'GET') {
      const session = AuthService.validateSession(extractToken());
      if (!session.valid) { res.writeHead(401); res.end(JSON.stringify({ success: false, error: session.error })); return; }
      const vendors = VendorService.getVendorList(parsedUrl.query.status || '');
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, vendors: vendors }));
      return;
    }

    // POST /api/consignment/lot-terms (Owner) — ubah syarat titip jual satu lot (berlaku untuk penjualan berikutnya)
    if (pathname === '/api/consignment/lot-terms' && req.method === 'POST') {
      const token = extractToken();
      getRequestBody(data => {
        try {
          const result = InventoryService.updateConsignmentLotTerms(String(data.lot_id || ''), data, token);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          const msg = err.message || String(err);
          res.writeHead(msg.startsWith('401') ? 401 : msg.startsWith('403') ? 403 : 400);
          res.end(JSON.stringify({ success: false, error: msg }));
        }
      });
      return;
    }

    // GET /api/finance/other-cash  |  POST /api/finance/other-cash  |  POST /api/finance/other-cash/void  (Owner)
    if (pathname === '/api/finance/other-cash' || pathname === '/api/finance/other-cash/void') {
      const token = extractToken();
      let owner;
      try { owner = AuthService.requireOwner(token); } catch (e) {
        const msg = e.message || String(e);
        res.writeHead(msg.startsWith('401') ? 401 : 403); res.end(JSON.stringify({ success: false, error: msg })); return;
      }
      if (req.method === 'GET' && pathname === '/api/finance/other-cash') {
        res.writeHead(200);
        res.end(JSON.stringify(FinancialService.listOtherCashTransactions(parsedUrl.query)));
        return;
      }
      if (req.method === 'POST') {
        getRequestBody(data => {
          try {
            data.created_by = owner.username;
            const result = pathname.endsWith('/void')
              ? FinancialService.voidOtherCashTransaction(String(data.cash_tx_id || ''), data.reason, owner.username)
              : FinancialService.recordOtherCashTransaction(data);
            res.writeHead(200);
            res.end(JSON.stringify(result));
          } catch (err) {
            res.writeHead(400);
            res.end(JSON.stringify({ success: false, error: err.message }));
          }
        });
        return;
      }
    }

    // 46. POST /api/vendors/settlement (Eksekusi Pembayaran Kewajiban Konsinyasi Vendor, Owner Only)
    if (pathname === '/api/vendors/settlement' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang berwenang mengeksekusi settlement vendor." }));
        return;
      }
      getRequestBody(data => {
        try {
          const result = VendorService.executeSettlement(data, token);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 47. GET /api/settings (Ambil Konfigurasi Pengaturan & Daftar Pengguna, Owner Only)
    if (pathname === '/api/settings' && req.method === 'GET') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang dapat mengakses Pengaturan Sistem." }));
        return;
      }
      try {
        const rows = DatabaseHelper.getAllRows("PENGATURAN");
        const settingsMap = {};
        rows.forEach(r => {
          if (r.setting_key) settingsMap[r.setting_key] = r.setting_value;
        });
        const users = DatabaseHelper.getAllRows("USERS").map(u => ({
          user_id: u.user_id,
          username: u.username,
          full_name: u.full_name,
          role: u.role,
          status: (u.is_active === false || String(u.is_active).toUpperCase() === 'FALSE') ? 'INACTIVE' : 'ACTIVE'
        }));
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, settings: settingsMap, users: users }));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 48. POST /api/settings (Update Konfigurasi Pengaturan Sistem, Owner Only)
    if (pathname === '/api/settings' && req.method === 'POST') {
      const token = extractToken();
      const session = AuthService.validateSession(token);
      if (!session.valid) {
        res.writeHead(401);
        res.end(JSON.stringify({ success: false, error: "Sesi tidak valid." }));
        return;
      }
      if (session.user.role !== 'OWNER') {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, error: "Akses ditolak: Hanya Owner yang dapat mengubah Pengaturan Sistem." }));
        return;
      }
      getRequestBody(data => {
        try {
          const updates = data.settings || {};
          const ALLOWED = { HPP_COST_BASIS: ["FULL", "MODAL_INSENTIF", "MODAL"], PO_REVENUE_RECOGNITION: ["DELIVERY", "SETTLEMENT"] };
          Object.keys(ALLOWED).forEach(k => {
            if (updates[k] === undefined) return;
            updates[k] = String(updates[k]).trim().toUpperCase();
            if (ALLOWED[k].indexOf(updates[k]) === -1) throw new Error("Nilai " + k + " tidak valid. Pilihan: " + ALLOWED[k].join(", "));
          });
          const now = new Date();
          DatabaseHelper.withLock(30000, function() {
            Object.keys(updates).forEach(key => {
              const existing = DatabaseHelper.getRowByPk("PENGATURAN", "setting_key", key);
              if (existing) {
                DatabaseHelper.updateRowByPk("PENGATURAN", "setting_key", key, {
                  setting_value: String(updates[key]),
                  updated_by: session.user.username,
                  updated_at: now
                });
              } else {
                DatabaseHelper.insertRow("PENGATURAN", {
                  setting_key: key,
                  setting_value: String(updates[key]),
                  description: "Custom setting",
                  updated_by: session.user.username,
                  updated_at: now
                });
              }
            });
          });
          res.writeHead(200);
          res.end(JSON.stringify({ success: true, message: "Pengaturan berhasil diperbarui." }));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // API Not Found
    res.writeHead(404);
    res.end(JSON.stringify({ success: false, error: "API endpoint not found" }));
    return;
  }

  // -------------------------------------------------------------
  // STATIC FILES SERVING
  // -------------------------------------------------------------
  let reqPath = pathname;
  if (reqPath === '/') {
    reqPath = '/index.html';
  }

  let decodedPath;
  try { decodedPath = decodeURIComponent(reqPath); } catch (e) { decodedPath = null; }
  const filePath = decodedPath === null ? null : path.resolve(PUBLIC_DIR, '.' + path.posix.normalize('/' + decodedPath.replace(/\\/g, '/')));
  const relPath = filePath ? path.relative(PUBLIC_DIR, filePath).split(path.sep).join('/') : '';
  const firstSeg = relPath.split('/')[0].toLowerCase();
  const BLOCKED_TOP = new Set(['backend', 'lib', 'data', 'api', 'node_modules', 'server.js', 'package.json', 'package-lock.json', 'vercel.json']);

  // Security check: path harus di dalam PUBLIC_DIR, dan kode server / file database / dotfile tidak boleh diunduh
  if (!filePath || relPath.startsWith('..') || path.isAbsolute(relPath) ||
      BLOCKED_TOP.has(firstSeg) || relPath.split('/').some(seg => seg.startsWith('.')) || /\.(gs|db|sqlite|env)$/i.test(relPath)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('403 Forbidden');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('404 Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, { 'Content-Type': contentType });
    const stream = fs.createReadStream(filePath);
    stream.pipe(res);
  });
}

// ---------------------------------------------------------------------------
// Request dispatcher: setiap request API = 1 transaksi database (commit / rollback)
// ---------------------------------------------------------------------------
const NON_TRANSACTIONAL_ROUTES = new Set(['/api/imgbb-upload']);
const ALWAYS_COMMIT_ROUTES = new Set(['/api/login', '/api/auth/login']); // simpan percobaan login gagal (lockout)
const REQUEST_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS || 25000);

function readRawBody(req) {
  if (req.body !== undefined || req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > 15 * 1024 * 1024) { reject(new Error('Body terlalu besar')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => { req.body = Buffer.concat(chunks).toString('utf8'); resolve(); });
    req.on('error', reject);
  });
}

function captureResponse(res) {
  const orig = { writeHead: res.writeHead, write: res.write, end: res.end };
  let status = null;
  let headers = null;
  const chunks = [];
  let resolveDone;
  const done = new Promise(r => { resolveDone = r; });
  res.writeHead = function(code, a, b) {
    status = code;
    headers = (a && typeof a === 'object') ? a : ((b && typeof b === 'object') ? b : null);
    return res;
  };
  res.write = function(chunk) { if (chunk) chunks.push(Buffer.from(chunk)); return true; };
  res.end = function(chunk) {
    if (chunk && typeof chunk !== 'function') chunks.push(Buffer.from(chunk));
    resolveDone({ status: status || res.statusCode || 200, body: Buffer.concat(chunks).toString('utf8') });
    return res;
  };
  function restore() { res.writeHead = orig.writeHead; res.write = orig.write; res.end = orig.end; }
  return {
    done,
    flush(out) {
      restore();
      if (headers) res.writeHead(out.status, headers); else res.writeHead(out.status);
      res.end(out.body);
    },
    fail(code, message) {
      restore();
      if (!res.headersSent) res.writeHead(code, { 'Content-Type': 'application/json; charset=UTF-8' });
      res.end(JSON.stringify({ success: false, error: message }));
    }
  };
}

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=UTF-8', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(obj));
}

async function dispatch(req, res) {
  const pathname = parseRequestUrl(req.url).pathname;
  const isApi = pathname.startsWith('/api/') || pathname === '/exec';
  if (!isApi || req.method === 'OPTIONS') return handleRequest(req, res);

  if (!SESSION_SECRET) {
    return sendJson(res, 503, { success: false, error: 'SESSION_SECRET belum diatur di environment variables server.' });
  }
  try {
    await ensureReady();
  } catch (e) {
    console.error('[CrocsCircle] Storage error:', e.message);
    return sendJson(res, 503, { success: false, error: 'Database tidak tersedia: ' + e.message });
  }
  await readRawBody(req);

  if (NON_TRANSACTIONAL_ROUTES.has(pathname)) return handleRequest(req, res);

  let cap = null;
  try {
    const out = await store.run(async () => {
      cap = captureResponse(res);
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Request melebihi batas waktu ' + REQUEST_TIMEOUT_MS + ' ms')), REQUEST_TIMEOUT_MS);
      });
      try {
        await Promise.race([handleRequest(req, res), timeout]);
        const result = await Promise.race([cap.done, timeout]);
        let ok = result.status < 400;
        try {
          const json = JSON.parse(result.body);
          if (json && json.success === false) ok = false;
        } catch (e) {}
        if (ALWAYS_COMMIT_ROUTES.has(pathname)) ok = result.status < 500;
        return { commit: ok, value: result };
      } finally {
        clearTimeout(timer);
      }
    });
    cap.flush(out);
  } catch (e) {
    console.error('[CrocsCircle] Transaksi dibatalkan:', e && e.message);
    if (cap) cap.fail(500, 'Transaksi dibatalkan, tidak ada data yang tersimpan: ' + (e && e.message));
    else sendJson(res, 500, { success: false, error: e && e.message });
  }
}

const server = http.createServer((req, res) => {
  dispatch(req, res).catch(err => {
    console.error(err);
    if (!res.headersSent) sendJson(res, 500, { success: false, error: 'Internal error' });
  });
});
server.ready = ensureReady;
server.store = () => store;

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`====================================================`);
    console.log(`🚀 CrocsCircle.ID Full Web Platform & API is RUNNING!`);
    console.log(`----------------------------------------------------`);
    console.log(`🛒 Customer Storefront : http://localhost:${PORT}/index.html`);
    console.log(`🔐 Admin Login Screen  : http://localhost:${PORT}/login.html`);
    console.log(`📊 Admin Portal        : http://localhost:${PORT}/admin.html`);
    console.log(`----------------------------------------------------`);
    console.log(`💾 Storage             : ${store ? store.kind : 'ERROR - ' + (storeError && storeError.message)}`);
    console.log(`👤 Owner 1 Account     : hafiz   (Password configured securely)`);
    console.log(`👤 Owner 2 Account     : harits  (Password configured securely)`);
    console.log(`👤 Admin Account       : admin1  (Password configured securely)`);
    console.log(`====================================================`);
  });
}

module.exports = server;
