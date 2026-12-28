#!/usr/bin/env node
/**
 * Menyalin backend & server ke folder deploy src/frontend agar kedua mode deploy
 * (root project ATAU src/frontend sebagai Root Directory di Vercel) memakai kode yang sama.
 *   node scripts/sync-frontend.js
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dest = path.join(root, 'src', 'frontend');

function copy(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  console.log('  ' + path.relative(root, src) + ' -> ' + path.relative(root, dst));
}

// 1. Backend services
const backendSrc = path.join(root, 'src', 'backend');
for (const f of fs.readdirSync(backendSrc)) {
  const p = path.join(backendSrc, f);
  if (fs.statSync(p).isFile()) copy(p, path.join(dest, 'backend', f));
}
// 2. server.js + lib/
copy(path.join(root, 'server.js'), path.join(dest, 'server.js'));
const libSrc = path.join(root, 'lib');
for (const f of fs.readdirSync(libSrc)) copy(path.join(libSrc, f), path.join(dest, 'lib', f));

// 3. Dependencies src/frontend/package.json mengikuti root
const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const fePkgPath = path.join(dest, 'package.json');
const fePkg = JSON.parse(fs.readFileSync(fePkgPath, 'utf8'));
fePkg.dependencies = Object.assign({}, rootPkg.dependencies);
fePkg.engines = rootPkg.engines;
fs.writeFileSync(fePkgPath, JSON.stringify(fePkg, null, 2) + '\n');
console.log('  package.json dependencies synced');
console.log('Sync selesai.');
