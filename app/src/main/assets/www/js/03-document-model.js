// Модель документа и снимки ревизий для локальных проверок R2.
//
// Замечание, исправление и «проверено» всегда относятся к конкретному снимку
// текста: (documentId, revision, textHash). Правка применяется только к тому
// снимку, для которого она была рассчитана, и только если точный фрагмент в
// этом месте не изменился. Это защищает от запоздалого ответа словаря и от
// замены в чужой редакции.

function docTextHash(value) {
  const s = String(value == null ? '' : value);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return ('00000000' + h.toString(16)).slice(-8) + ':' + s.length;
}

function docLineRecords(src) {
  const text = String(src == null ? '' : src);
  const out = [];
  let start = 0;
  while (start < text.length) {
    let nl = text.indexOf('\n', start);
    if (nl < 0) nl = text.length;
    let textEnd = nl;
    if (textEnd > start && text.charCodeAt(textEnd - 1) === 13) textEnd--;
    out.push({ start, end: nl < text.length ? nl + 1 : nl, text: text.slice(start, textEnd) });
    start = nl + 1;
  }
  if (!out.length) out.push({ start: 0, end: 0, text: '' });
  return out;
}

function docBlockKind(lineText) {
  const text = String(lineText || '');
  const heading = text.match(/^[ \t]{0,3}(#{1,6})(?:[ \t]+|$)/);
  if (heading) return { type: 'heading', level: heading[1].length };
  if (/^[ \t]{0,3}>/.test(text)) return { type: 'quote' };
  if (/^[ \t]{0,3}(?:[-*+]\s+|\d+[.)]\s+)/.test(text)) return { type: 'list' };
  if (/^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(text)) return { type: 'divider' };
  return { type: 'paragraph' };
}

// Блоки документа и защищённые области (код, адреса, пути) в одной модели.
// Смещения — UTF-16 в исходной строке.
function docModel(src) {
  const text = String(src == null ? '' : src);
  const excluded = protectedRanges(text);
  const lines = docLineRecords(text);
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.text.trim()) { i++; continue; }
    const insideCode = excluded.some(r => line.start >= r.start && line.start < r.end && (text.slice(r.start, Math.min(r.end, r.start + 4)).match(/^(```|~~~|`)/)));
    if (insideCode) {
      const code = excluded.find(r => line.start >= r.start && line.start < r.end);
      if (!blocks.some(b => b.type === 'code' && b.start === code.start)) blocks.push({ type: 'code', start: code.start, end: code.end, excluded: true });
      while (i < lines.length && lines[i].start < code.end) i++;
      continue;
    }
    const kind = docBlockKind(line.text);
    let start = line.start;
    let end = line.end;
    if (kind.type === 'paragraph' || kind.type === 'quote' || kind.type === 'list') {
      let j = i + 1;
      while (j < lines.length) {
        const next = lines[j];
        if (!next.text.trim()) break;
        if (docBlockKind(next.text).type !== kind.type) break;
        if (excluded.some(r => next.start >= r.start && next.start < r.end && r.end - r.start > 1 && r.kind === undefined)) break;
        end = next.end;
        j++;
      }
      i = j;
    } else {
      i++;
    }
    const block = { type: kind.type, start, end, excluded: false };
    if (kind.level) block.level = kind.level;
    blocks.push(block);
  }
  return { textLength: text.length, blocks, excluded };
}

// Читаемые участки: блоки минус код, адреса и пути.
function docAnalysisSpans(src, model) {
  const text = String(src == null ? '' : src);
  const m = model || docModel(text);
  const out = [];
  for (const block of m.blocks) {
    if (block.excluded || block.type === 'code' || block.type === 'divider') continue;
    let cursor = block.start;
    for (const ex of m.excluded) {
      if (ex.end <= block.start) continue;
      if (ex.start >= block.end) break;
      const a = Math.max(block.start, ex.start);
      const b = Math.min(block.end, ex.end);
      if (a > cursor) out.push({ start: cursor, end: a, type: block.type, level: block.level || 0 });
      if (b > cursor) cursor = b;
    }
    if (cursor < block.end) out.push({ start: cursor, end: block.end, type: block.type, level: block.level || 0 });
  }
  return out.filter(span => /\S/.test(text.slice(span.start, span.end)));
}

const DOC_WORD_RE = /[A-Za-zА-Яа-яЁё0-9]+(?:[-’'][A-Za-zА-Яа-яЁё0-9]+)*/g;

function docLanguageWords(src, model) {
  const text = String(src == null ? '' : src);
  const out = [];
  for (const span of docAnalysisSpans(text, model)) {
    const slice = text.slice(span.start, span.end);
    let m;
    DOC_WORD_RE.lastIndex = 0;
    while ((m = DOC_WORD_RE.exec(slice))) {
      out.push({
        text: m[0],
        lower: m[0].toLocaleLowerCase('ru-RU'),
        start: m.index + span.start,
        end: m.index + m[0].length + span.start,
        blockType: span.type,
        headingLevel: span.level || 0,
      });
    }
  }
  return out;
}

function docRangeExcluded(model, start, end) {
  const a = Math.max(0, Number(start) || 0);
  const b = Math.max(a, Number(end) || a);
  return !!(model && Array.isArray(model.excluded) && model.excluded.some(r => a < r.end && b > r.start));
}

// Версия настроек и правил входит в снимок: смена настроек проверки делает
// старые результаты неактуальными так же, как изменение текста. Оформление
// (фон, шрифт, размер) в версию не входит — оно не меняет результаты.
const DOC_SETTINGS_KEYS = [
  'spellCheck', 'spellYoMode', 'proofCheck', 'aiStyleCheck', 'dzenCheck',
  'riskCheck', 'riskWords', 'headingCheck', 'headingMin', 'headingMax',
  'sentenceCheck', 'sentenceMax', 'paragraphCheck', 'paragraphMax',
  'frequentCheck', 'frequentMin', 'nearbyCheck', 'structureCheck', 'structureMax',
  'phraseCheck', 'openingCheck', 'headingStructureCheck', 'markdownCheck',
];

function docSettingsVersion() {
  try {
    const picked = {};
    for (const key of DOC_SETTINGS_KEYS) picked[key] = settings ? settings[key] : undefined;
    return docTextHash(JSON.stringify(picked));
  } catch (e) {
    return '';
  }
}

function docRulesVersion() {
  try {
    return typeof dzenRulesVersion === 'function' ? String(dzenRulesVersion() || '') : '';
  } catch (e) {
    return '';
  }
}

function currentDocumentSnapshot() {
  const text = String(editor && editor.value || '');
  const id = (typeof activeArticleId !== 'undefined' && activeArticleId) ? String(activeArticleId) : 'local-draft';
  const revision = (typeof activeArticleRevision !== 'undefined' && activeArticleRevision) ? String(activeArticleRevision) : '0';
  return {
    documentId: id,
    revision,
    textHash: docTextHash(text),
    settingsVersion: docSettingsVersion(),
    rulesVersion: docRulesVersion(),
  };
}

function documentSnapshotMatches(expected) {
  if (!expected) return false;
  const current = currentDocumentSnapshot();
  if (!expected.documentId || String(expected.documentId) !== current.documentId) return false;
  if (String(expected.revision) !== current.revision) return false;
  if (String(expected.textHash) !== current.textHash) return false;
  if (expected.settingsVersion != null && String(expected.settingsVersion) !== current.settingsVersion) return false;
  if (expected.rulesVersion != null && String(expected.rulesVersion) !== current.rulesVersion) return false;
  return true;
}

// Применение правок к снимку. Правки — [{start,end,expected,replacement}].
// Одна команда = одна отменяемая операция: либо применяются все правки, либо
// ни одна. Возвращает {ok, error, count}.
function applyDocumentEdits(edits, snapshot, label) {
  const list = Array.isArray(edits) ? edits : [];
  if (!list.length) return { ok: false, error: 'empty', count: 0 };
  if (typeof articleStorageBlocked !== 'undefined' && articleStorageBlocked) {
    return { ok: false, error: 'storage_blocked', count: 0 };
  }
  if (snapshot && !documentSnapshotMatches(snapshot)) {
    return { ok: false, error: 'stale', count: 0 };
  }
  const src = String(editor && editor.value || '');
  const prepared = [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i] || {};
    const start = Number(e.start);
    const end = Number(e.end);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > src.length) {
      return { ok: false, error: 'range', index: i, count: 0 };
    }
    if (Object.prototype.hasOwnProperty.call(e, 'expected') && src.slice(start, end) !== String(e.expected)) {
      return { ok: false, error: 'fragment', index: i, count: 0 };
    }
    prepared.push({ start, end, replacement: String(e.replacement == null ? '' : e.replacement) });
  }
  prepared.sort((a, b) => b.start - a.start || b.end - a.end);
  for (let i = 1; i < prepared.length; i++) {
    if (prepared[i].end > prepared[i - 1].start) return { ok: false, error: 'overlap', count: 0 };
  }
  let result = src;
  for (const e of prepared) result = result.slice(0, e.start) + e.replacement + result.slice(e.end);
  if (result === src) return { ok: false, error: 'no_change', count: 0 };
  const caret = Math.max(0, prepared[prepared.length - 1].start + String(prepared[prepared.length - 1].replacement).length);
  if (typeof historyCheckpoint === 'function') historyCheckpoint();
  editor.value = result;
  if (typeof editor.setSelectionRange === 'function') {
    try { editor.setSelectionRange(caret, caret); } catch (e) { }
  }
  if (typeof afterProgrammaticEdit === 'function') afterProgrammaticEdit(false);
  else if (typeof markAnalysisStale === 'function') markAnalysisStale();
  if (label && typeof toast === 'function') toast(label);
  return { ok: true, count: prepared.length };
}
