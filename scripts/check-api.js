'use strict';
// Сверка docs/api.md с реально зарегистрированными маршрутами сервера.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

// 1) Эндпоинты из контракта
const doc = fs.readFileSync(path.join(root, 'docs', 'api.md'), 'utf8');
const docSet = new Set();
for (const m of doc.matchAll(/\|\s*(GET|POST|PATCH|DELETE)\s*\|\s*`([^`]+)`/g)) {
  docSet.add(m[1] + ' ' + m[2].split('?')[0]);
}

// 2) Реальные маршруты из index.js + routes/*
const idx = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
const mounts = [...idx.matchAll(/app\.use\('([^']+)',\s*require\('\.\/routes\/([^']+)'\)\)/g)]
  .map(m => ({ prefix: m[1], mod: m[2] }));

const realSet = new Set();
for (const { prefix, mod } of mounts) {
  const fp = path.join(root, 'server', 'routes', mod + '.js');
  if (!fs.existsSync(fp)) { console.log('НЕТ ФАЙЛА routes/' + mod + '.js'); continue; }
  const src = fs.readFileSync(fp, 'utf8');
  for (const m of src.matchAll(/router\.(get|post|patch|delete)\(\s*'([^']*)'/g)) {
    realSet.add(m[1].toUpperCase() + ' ' + prefix + m[2]);
  }
}
// health и статика в index.js
for (const m of idx.matchAll(/app\.(get|post)\('([^']+)'/g)) {
  realSet.add(m[1].toUpperCase() + ' ' + m[2]);
}

// 3) Нормализация :param
const norm = s => s.replace(/:(\w+)/g, '{id}').replace(/\{id\}\/(\w+)/g, '{id}/$1');
const docN = new Map([...docSet].map(x => [norm(x), x]));
const realN = new Map([...realSet].map(x => [norm(x), x]));

const missing = [...docN.keys()].filter(k => !realN.has(k)).map(k => docN.get(k));
const extra = [...realN.keys()].filter(k => !docN.has(k)).map(k => realN.get(k));

console.log(`В контракте: ${docN.size}, на сервере: ${realN.size}`);
console.log(`\nЗадокументировано, но НЕТ на сервере (${missing.length}):`);
missing.forEach(x => console.log('  - ' + x));
console.log(`\nЕсть на сервере, но не в контракте (${extra.length}):`);
extra.forEach(x => console.log('  + ' + x));
