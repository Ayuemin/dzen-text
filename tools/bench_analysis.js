'use strict';
// Замер скорости локальной проверки в Node.
//
// Это НЕ норматив для телефона: здесь другой движок JS, нет WebView и нет
// Android-планировщика. Замер нужен, чтобы (1) видеть порядок величин и
// (2) ловить регрессии в CI на одинаковых текстах.
//
// Сценарии: 50/150/500 тыс. знаков; 20 повторов; отдельно холодный запуск
// документа и «нажатие клавиши» (обработчик ввода без полного анализа).
//
// Run: node tools/bench_analysis.js [--json build/bench.json]

const { createApp, createFakeDocuments } = require('./dom-harness');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const jsonIndex = args.indexOf('--json');
const jsonPath = jsonIndex >= 0 ? args[jsonIndex + 1] : '';

const SIZES = [50000, 150000, 500000];
const REPEATS = 20;

function makeText(size) {
  const paragraph = 'Мы проверяем локальную проверку текста. Автор — редактор, и это не ошибка. '
    + 'Короткий абзац с числом 3.14 и ссылкой [источник](https://example.org/page).\n\n'
    + 'Второй абзац повторяет слово слово и содержит длинное предложение, которое тянется, '
    + 'тянется и тянется, чтобы проверка длинных предложений тоже срабатывала на материале.\n\n';
  let text = '# Проверочная статья\n\n';
  while (text.length < size) text += paragraph;
  return text.slice(0, size);
}

function percentile(values, p) {
  const sorted = values.slice().sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function measure(fn, repeats) {
  const values = [];
  for (let i = 0; i < repeats; i++) {
    const started = process.hrtime.bigint();
    fn();
    values.push(Number(process.hrtime.bigint() - started) / 1e6);
  }
  return { p50: percentile(values, 50), p95: percentile(values, 95), min: Math.min(...values), max: Math.max(...values) };
}

const rows = [];
for (const size of SIZES) {
  const text = makeText(size);
  const native = createFakeDocuments({ files: { a1: text }, activeId: 'a1' });
  const app = createApp({ native, quiet: true });

  // Холодный путь: открытие документа с готовым текстом.
  const open = measure(() => {
    const cold = createApp({ native: createFakeDocuments({ files: { a1: text }, activeId: 'a1' }), quiet: true });
    cold.stop();
  }, Math.min(5, REPEATS));

  // Нажатие клавиши: обработчик ввода без полного анализа.
  const keystroke = measure(() => {
    app.eval("editor.value = editor.value + 'а'; render(false); markAnalysisStale();");
  }, REPEATS);

  // Полная локальная проверка.
  const analysis = measure(() => {
    app.eval('analyzeText()');
  }, REPEATS);

  rows.push({ size, open, keystroke, analysis });
  app.stop();
}

const lines = [];
lines.push('Локальная проверка: замеры в Node ' + process.version + ' (не телефон)');
lines.push('Тексты: повторяющиеся абзацы с заголовком, ссылкой, числом и длинным предложением.');
lines.push('Повторов на сценарий: ' + REPEATS + ' (холодное открытие — 5).');
lines.push('');
lines.push('Знаков   | открытие p50/p95, мс | клавиша p50/p95, мс | проверка p50/p95, мс');
for (const row of rows) {
  lines.push(
    String(row.size).padEnd(8) + ' | '
    + (row.open.p50.toFixed(1) + ' / ' + row.open.p95.toFixed(1)).padEnd(20) + ' | '
    + (row.keystroke.p50.toFixed(1) + ' / ' + row.keystroke.p95.toFixed(1)).padEnd(19) + ' | '
    + (row.analysis.p50.toFixed(1) + ' / ' + row.analysis.p95.toFixed(1))
  );
}
lines.push('');
lines.push('Цель на телефоне TECNO LJ7: клавиша p95 ≤ 50 мс, открытие 150 тыс. знаков p95 ≤ 1,5 с.');
lines.push('Эти числа получены на настольном Node и не подтверждают цель: нужен замер на устройстве.');
console.log(lines.join('\n'));

if (jsonPath) {
  fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
  fs.writeFileSync(jsonPath, JSON.stringify({ generatedAt: new Date().toISOString(), node: process.version, repeats: REPEATS, rows }, null, 2));
  console.log('\nJSON: ' + jsonPath);
}
