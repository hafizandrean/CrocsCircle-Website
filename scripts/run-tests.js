#!/usr/bin/env node
/**
 * Menjalankan seluruh test offline (tanpa jaringan / tanpa Google Sheets asli).
 * Dikecualikan: test_phase_3e3_live_sandbox (menulis ke GAS produksi),
 * test_settings_and_buttons & test_vendor_settlement (smoke HTTP ke server port 3000).
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const EXCLUDE = new Set([
  'test_phase_3e3_live_sandbox.js',
  'test_settings_and_buttons.js',
  'test_vendor_settlement.js'
]);
const dir = path.join(__dirname, '..', 'tests');
const files = fs.readdirSync(dir).filter(f => /^test_.*\.js$/.test(f) && !EXCLUDE.has(f)).sort();

const env = Object.assign({}, process.env, { STORAGE: 'memory', NODE_ENV: 'test' });
delete env.DATABASE_URL;
delete env.VERCEL;

const failed = [];
for (const f of files) {
  const r = spawnSync(process.execPath, [path.join(dir, f)], { env, encoding: 'utf8', timeout: 180000 });
  const out = (r.stdout || '') + (r.stderr || '');
  // Sebagian test lama mencetak "FAIL" tanpa exit code != 0, jadi cek keduanya.
  const failLine = out.split(/\r?\n/).find(l => /(\bFAIL(ED)?\b|❌)/.test(l) && !/\b0 (failed|fail)\b/i.test(l) && !/FAIL(ED)?\)?\s*:\s*0\b/i.test(l));
  const ok = r.status === 0 && !failLine;
  console.log((ok ? 'PASS ' : 'FAIL ') + f + (ok ? '' : '  -> ' + (failLine || ('exit ' + r.status)).trim().slice(0, 160)));
  if (!ok) failed.push(f);
}
console.log('\n' + (files.length - failed.length) + '/' + files.length + ' file test lulus.');
process.exit(failed.length ? 1 : 0);
