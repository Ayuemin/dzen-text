#!/usr/bin/env node
'use strict';
// Собирает уникальные слова корпуса для прогона через Hunspell.
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, 'spell-corpus');
const re = /[A-Za-zА-Яа-яЁё0-9]+(?:[-’'][A-Za-zА-Яа-яЁё0-9]+)*/g;
const words = new Set();
for (const name of ['minimal.json', 'fragments.json']) {
  const data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  for (const item of data.items) {
    for (const m of String(item.text || '').matchAll(re)) {
      words.add(m[0]);
      // Части дефисного слова приложение проверяет отдельно — они тоже нужны.
      if (m[0].includes('-')) {
        for (const part of m[0].split('-')) if (part.length > 1) words.add(part);
      }
    }
  }
}
const out = process.argv[2] || 'build/corpus-words.json';
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(Array.from(words), null, 0));
console.log('words: ' + words.size + ' -> ' + out);
