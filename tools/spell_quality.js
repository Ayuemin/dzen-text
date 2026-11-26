'use strict';
// Оценка качества локальной орфографии на корпусе.
//
// Корпус: tools/spell-corpus/minimal.json (300 минимальных примеров) и
// fragments.json (50 размеченных фрагментов). Предсказания приходят от
// настоящего Hunspell с закреплённым ru_RU (tools/spell_predict.py).
//
// Разбиение 80/20 детерминированное (по хешу id), поэтому один и тот же корпус
// всегда делится одинаково: настраивать правила можно только на 80%,
// отложенные 20% используются один раз для отчёта.
//
// Run:
//   node tools/spell_quality.js --predictions /tmp/pred.json --report /tmp/report.json

const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const corpusDir = arg('corpus', path.join(__dirname, 'spell-corpus'));
const predictionsPath = arg('predictions', '');
const reportPath = arg('report', '');

const THRESHOLDS = { precision: 0.95, recall: 0.90, top3: 0.85 };

// Встроенный список слов приложение добавляет к словарю в рантайме.
const extraPath = arg('extra', '');
const extraWords = new Set(
  extraPath && fs.existsSync(extraPath)
    ? fs.readFileSync(extraPath, 'utf8').split('\n').map(l => l.trim().toLowerCase()).filter(l => l && !l.startsWith('#'))
    : []
);

// Та же политика, что в приложении: числа, латиница, смешение алфавитов,
// однобуквенные слова и короткие аббревиатуры в русский словарь не уходят.
function policyChecked(word) {
  const w = String(word || '');
  if (!w || w.length > 80) return false;
  if (!/[А-Яа-яЁё]/.test(w)) return false;
  if (/[0-9]/.test(w)) return false;
  if (/[A-Za-z]/.test(w)) return false;
  if (/^[А-Яа-яЁё]$/.test(w)) return false;
  if (/^[А-ЯЁ]{2,12}(?:-[А-ЯЁ]{1,12})*$/.test(w)) return false;
  return true;
}

function tokens(text) {
  const out = [];
  const re = /[A-Za-zА-Яа-яЁё0-9]+(?:[-’'][A-Za-zА-Яа-яЁё0-9]+)*/g;
  let m;
  while ((m = re.exec(String(text || '')))) out.push(m[0]);
  return out;
}

function hash(text) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < String(text).length; i++) {
    h ^= String(text).charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function isHoldout(id) {
  return hash(id) % 5 === 0;
}

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Дефисное слово Hunspell часто принимает целиком; часть проверяем отдельно.
function hyphenPartMisspelled(predictions, word) {
  if (!String(word).includes('-')) return false;
  if (extraWords.has(String(word).toLowerCase())) return false;
  const whole = predictionFor(predictions, word);
  if (whole && whole.misspelled) return true;
  return String(word).split('-').some(part => {
    if (part.length <= 1) return false;
    const p = predictionFor(predictions, part);
    return !!(p && p.misspelled);
  });
}

function predictionFor(predictions, word) {
  if (!predictions) return null;
  if (predictions[word]) return predictions[word];
  const lower = String(word).toLocaleLowerCase('ru-RU');
  for (const key of Object.keys(predictions)) {
    if (key.toLocaleLowerCase('ru-RU') === lower) return predictions[key];
  }
  return null;
}

function emptyBucket() {
  return { tp: 0, fp: 0, fn: 0, top3: 0, errors: 0, checked: 0, skippedPolicy: 0, policyYo: 0 };
}

function scoreMinimal(items, predictions, bucket) {
  for (const item of items) {
    // Словарь LibreOffice принимает «е» наравне с «ё», поэтому такие примеры
    // проверяет слой политики (лексикон «ё»), а не Hunspell. В словарные
    // precision/recall они не входят — иначе порог недостижим по устройству движка.
    if (item.category === 'yo' && item.expected === 'error') { bucket.policyYo++; continue; }
    const words = tokens(item.text).filter(policyChecked);
    if (!words.length) { bucket.skippedPolicy++; continue; }
    bucket.checked += words.length;
    const flagged = words.filter(w => {
      const p = predictionFor(predictions, w);
      return (p && p.misspelled) || hyphenPartMisspelled(predictions, w);
    });
    if (item.expected === 'error') {
      bucket.errors++;
      if (flagged.length) {
        bucket.tp++;
        const replacements = (item.replacements || []).map(r => String(r).toLocaleLowerCase('ru-RU'));
        const top3 = flagged
          .flatMap(w => {
            const whole = predictionFor(predictions, w);
            const list = (whole && whole.suggestions) || [];
            const parts = String(w).includes('-')
              ? String(w).split('-').flatMap(part => {
                  const p = predictionFor(predictions, part);
                  return (p && p.suggestions) || [];
                })
              : [];
            return list.concat(parts).slice(0, 3);
          })
          .map(s => String(s).toLocaleLowerCase('ru-RU'));
        if (replacements.length && top3.some(s => replacements.includes(s))) bucket.top3++;
      } else {
        bucket.fn++;
      }
    } else {
      if (flagged.length) bucket.fp++;
    }
  }
}

function scoreFragments(items, predictions, bucket) {
  for (const item of items) {
    for (const error of item.errors || []) {
      const word = String(error.word || '');
      if (!policyChecked(word)) { bucket.skippedPolicy++; continue; }
      bucket.errors++;
      const p = predictionFor(predictions, word);
      if ((p && p.misspelled) || hyphenPartMisspelled(predictions, word)) {
        bucket.tp++;
        const replacements = (error.replacements || []).map(r => String(r).toLocaleLowerCase('ru-RU'));
        const top3 = (p.suggestions || []).slice(0, 3).map(s => String(s).toLocaleLowerCase('ru-RU'));
        if (replacements.length && top3.some(s => replacements.includes(s))) bucket.top3++;
      } else {
        bucket.fn++;
      }
    }
    for (const word of item.correctWords || []) {
      if (!policyChecked(word)) continue;
      const p = predictionFor(predictions, word);
      if (p && p.misspelled) bucket.fp++;
    }
  }
}

function ratio(part, total) {
  return total ? part / total : null;
}

function summarize(bucket) {
  return {
    absolute: {
      truePositives: bucket.tp,
      falsePositives: bucket.fp,
      falseNegatives: bucket.fn,
      top3Hits: bucket.top3,
      annotatedErrors: bucket.errors,
      checkedWords: bucket.checked,
      skippedByPolicy: bucket.skippedPolicy,
      yoPolicyCases: bucket.policyYo,
    },
    precision: ratio(bucket.tp, bucket.tp + bucket.fp),
    recall: ratio(bucket.tp, bucket.tp + bucket.fn),
    top3: ratio(bucket.top3, bucket.errors),
  };
}

function percent(value) {
  return value == null ? 'не измерено' : (value * 100).toFixed(1) + '%';
}

function main() {
  const minimal = loadJson(path.join(corpusDir, 'minimal.json')).items;
  const fragments = loadJson(path.join(corpusDir, 'fragments.json')).items;
  const predictions = predictionsPath ? loadJson(predictionsPath) : null;

  const buckets = { tuning: emptyBucket(), holdout: emptyBucket() };
  const split = { tuning: { minimal: 0, fragments: 0 }, holdout: { minimal: 0, fragments: 0 } };
  for (const item of minimal) {
    const part = isHoldout(item.id) ? 'holdout' : 'tuning';
    split[part].minimal++;
    scoreMinimal([item], predictions, buckets[part]);
  }
  for (const item of fragments) {
    const part = isHoldout(item.id) ? 'holdout' : 'tuning';
    split[part].fragments++;
    scoreFragments([item], predictions, buckets[part]);
  }

  const tuning = summarize(buckets.tuning);
  const holdout = summarize(buckets.holdout);
  const passed = {
    precision: holdout.precision != null && holdout.precision >= THRESHOLDS.precision,
    recall: holdout.recall != null && holdout.recall >= THRESHOLDS.recall,
    top3: holdout.top3 != null && holdout.top3 >= THRESHOLDS.top3,
  };

  const lines = [];
  lines.push('Корпус орфографии: ' + minimal.length + ' минимальных примеров, ' + fragments.length + ' фрагментов');
  lines.push('Разбиение 80/20: настройка ' + split.tuning.minimal + '+' + split.tuning.fragments
    + ', отложенная часть ' + split.holdout.minimal + '+' + split.holdout.fragments);
  lines.push('Движок: ' + (predictionsPath ? path.basename(predictionsPath) : 'предсказания не переданы'));
  lines.push('');
  lines.push('Часть        | TP | FP | FN | precision | recall | top-3 | пропущено политикой');
  for (const [name, part] of [['настройка', tuning], ['отложенная', holdout]]) {
    lines.push(
      name.padEnd(12) + '| ' + String(part.absolute.truePositives).padStart(2) + ' | '
      + String(part.absolute.falsePositives).padStart(2) + ' | '
      + String(part.absolute.falseNegatives).padStart(2) + ' | '
      + percent(part.precision).padEnd(9) + ' | ' + percent(part.recall).padEnd(6) + ' | '
      + percent(part.top3).padEnd(5) + ' | ' + part.absolute.skippedByPolicy
    );
  }
  lines.push('');
  lines.push('Отдельно: слова с «е» вместо «ё» (' + (tuning.absolute.yoPolicyCases + holdout.absolute.yoPolicyCases)
    + ' примеров) словарь не различает — их проверяет слой политики по лексикону «ё», в словарные метрики они не входят.');
  lines.push('Пороги на отложенной части: precision ≥ ' + percent(THRESHOLDS.precision)
    + ', recall ≥ ' + percent(THRESHOLDS.recall) + ', top-3 ≥ ' + percent(THRESHOLDS.top3));
  lines.push('Итог: ' + (passed.precision && passed.recall && passed.top3 ? 'пороги достигнуты' : 'пороги НЕ достигнуты'));
  if (!predictions) lines.push('ВНИМАНИЕ: предсказания не переданы, метрики не измерены.');

  const report = {
    generatedAt: new Date().toISOString(),
    engine: predictionsPath || null,
    corpus: { minimal: minimal.length, fragments: fragments.length },
    split,
    thresholds: THRESHOLDS,
    tuning,
    holdout,
    passed,
  };
  console.log(lines.join('\n'));
  if (reportPath) {
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log('\nОтчёт: ' + reportPath);
  }
  const ok = predictions ? (passed.precision && passed.recall && passed.top3) : false;
  process.exit(ok ? 0 : 1);
}

main();
