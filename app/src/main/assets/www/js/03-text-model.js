// Модель текста для локальных проверок: защищённые диапазоны, предложения,
// соседние повторы.
//
// Все функции работают с исходной JS-строкой и возвращают смещения UTF-16 в ней.
// Текст не нормализуется (CRLF, регистр, emoji остаются на месте), поэтому
// диапазон замечания всегда можно применить к редактору без пересчёта.

// Сокращения, после которых точка не завершает предложение.
const RUSSIAN_ABBREVIATIONS = new Set((
  'г гг т тт д п пп им ул пр пер пл наб ш кв корп стр рис табл см напр ок др ед ' +
  'тыс млн млрд руб коп сек мин ч нед мес в вв н э ст акад проф доц англ рус нем ' +
  'фр лат гр обл р пос дер с оз'
).split(/\s+/));

// Области, которые нельзя править как русский текст: код, адреса ссылок, пути.
function protectedRanges(src) {
  const text = String(src == null ? '' : src);
  const ranges = [];
  const push = (start, end) => {
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) ranges.push({ start, end });
  };

  // Огороженный код. Незакрытый блок защищает текст до конца файла.
  let fence = null;
  let lineStart = 0;
  while (lineStart <= text.length) {
    let lineEnd = text.indexOf('\n', lineStart);
    if (lineEnd < 0) lineEnd = text.length;
    const line = text.slice(lineStart, lineEnd);
    const marker = line.match(/^[ \t]*(```+|~~~+)/);
    if (marker) {
      if (!fence) fence = { start: lineStart, marker: marker[1][0] };
      else if (marker[1][0] === fence.marker) { push(fence.start, lineEnd); fence = null; }
    }
    if (lineEnd >= text.length) break;
    lineStart = lineEnd + 1;
  }
  if (fence) push(fence.start, text.length);

  // Строчный код.
  for (const m of text.matchAll(/`[^`\n]*`/g)) push(m.index, m.index + m[0].length);

  // Адрес ссылки: [подпись](адрес) — защищаем только адрес, подпись остаётся
  // читаемой для анализа.
  for (const m of text.matchAll(/\]\(([^()\n]*(?:\([^)\n]*\)[^()\n]*)*)\)/g)) {
    push(m.index + 2, m.index + m[0].length);
  }

  // Голые адреса и пути.
  for (const m of text.matchAll(/(?:https?:\/\/|www\.)[^\s<>"'«»]+/gi)) push(m.index, m.index + m[0].length);
  for (const m of text.matchAll(/(?:^|[\s(])([A-Za-z]:\\[^\s]+|\/(?:[\w.-]+\/)+[\w.-]+)/g)) {
    const offset = m.index + m[0].length - m[1].length;
    push(offset, offset + m[1].length);
  }

  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ start: range.start, end: range.end });
  }
  return merged;
}

function rangeOverlaps(ranges, start, end) {
  for (const range of ranges) {
    if (start < range.end && end > range.start) return true;
    if (range.start >= end) break;
  }
  return false;
}

// Тот же текст с защищёнными областями, заменёнными пробелами: смещения
// сохраняются, поэтому проверки разметки работают по исходным координатам.
function maskProtected(src) {
  const text = String(src == null ? '' : src);
  const ranges = protectedRanges(text);
  if (!ranges.length) return text;
  let out = '';
  let pos = 0;
  for (const range of ranges) {
    if (range.start > pos) out += text.slice(pos, range.start);
    out += text.slice(range.start, range.end).replace(/[^\n]/g, ' ');
    pos = Math.max(pos, range.end);
  }
  return out + text.slice(pos);
}

const SENTENCE_TERMINATORS = '.!?…';
const CLOSING_MARKS = /[»”"'’)\]]/;

// Сегментация с контекстом: сокращения, инициалы, десятичные числа, версии,
// время, многоточия, ?!. Возвращает диапазоны без ведущих/хвостовых пробелов.
function sentenceSpans(src) {
  const text = String(src == null ? '' : src);
  const ranges = protectedRanges(text);
  const out = [];

  const pushSpan = (start, end) => {
    let a = start;
    let b = end;
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
    if (b <= a) return;
    if (rangeOverlaps(ranges, a, b)) return;
    if (!/[A-Za-zА-Яа-яЁё0-9]/.test(text.slice(a, b))) return;
    out.push({ start: a, end: b, text: text.slice(a, b) });
  };

  let lineStart = 0;
  while (lineStart <= text.length) {
    let lineEnd = text.indexOf('\n', lineStart);
    if (lineEnd < 0) lineEnd = text.length;
    const line = text.slice(lineStart, lineEnd);
    // Заголовки, списки и разделители не считаются предложениями.
    if (/^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|([-*_])(?:\s*\2){2,}\s*$)/.test(line)) {
      if (lineEnd >= text.length) break;
      lineStart = lineEnd + 1;
      continue;
    }
    let contentStart = lineStart;
    const quote = line.match(/^\s*>\s?/);
    if (quote) contentStart += quote[0].length;
    else while (contentStart < lineEnd && /[ \t]/.test(text[contentStart])) contentStart++;

    let segStart = contentStart;
    for (let i = contentStart; i < lineEnd; i++) {
      const ch = text[i];
      if (!SENTENCE_TERMINATORS.includes(ch)) continue;
      if (rangeOverlaps(ranges, i, i + 1)) continue;

      let runEnd = i;
      while (runEnd < lineEnd && SENTENCE_TERMINATORS.includes(text[runEnd])) runEnd++;
      let after = runEnd;
      while (after < lineEnd && CLOSING_MARKS.test(text[after])) after++;
      const next = after < lineEnd ? text[after] : '\n';
      // Граница возможна только на пробеле/конце строки: «3.14», «1.2.3» и
      // «example.com» остаются внутри предложения.
      if (!/\s/.test(next)) { i = runEnd - 1; continue; }

      if (ch === '.') {
        const token = (text.slice(segStart, i).match(/[A-Za-zА-Яа-яЁё0-9]+$/) || [''])[0];
        const lower = token.toLocaleLowerCase('ru-RU');
        if (token && (RUSSIAN_ABBREVIATIONS.has(lower) || /^[A-Za-zА-Яа-яЁё]$/.test(token))) {
          i = runEnd - 1;
          continue;
        }
      }

      pushSpan(segStart, after);
      segStart = after;
      while (segStart < lineEnd && /\s/.test(text[segStart])) segStart++;
      i = segStart - 1;
    }
    pushSpan(segStart, lineEnd);
    if (lineEnd >= text.length) break;
    lineStart = lineEnd + 1;
  }
  return out;
}

// Два одинаковых слова через пробел. Граница предложения, абзаца, защищённый
// диапазон и любой знак между словами разрывают пару.
function adjacentWordRepeats(src) {
  const text = String(src == null ? '' : src);
  const ranges = protectedRanges(text);
  const out = [];
  const re = /[A-Za-zА-Яа-яЁё0-9]+(?:[-’'][A-Za-zА-Яа-яЁё0-9]+)*/g;
  let previous = null;
  let m;
  while ((m = re.exec(text))) {
    const token = { text: m[0], start: m.index, end: m.index + m[0].length };
    if (previous) {
      const gap = text.slice(previous.end, token.start);
      if (/^[ \t\u00a0]+$/.test(gap) &&
          previous.text.toLocaleLowerCase('ru-RU') === token.text.toLocaleLowerCase('ru-RU') &&
          !rangeOverlaps(ranges, previous.start, token.end)) {
        // Диапазон замечания — второе вхождение. Правка удаляет слово вместе с
        // разделителем, иначе в тексте остаётся двойной пробел.
        out.push({ word: token.text, start: token.start, end: token.end, fixStart: previous.end, fixText: '' });
      }
    }
    previous = token;
  }
  return out;
}
