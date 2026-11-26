// Локальная проверка орфографии: контракт замечания, действия автора и
// состояние модуля.
//
// Движок (Hunspell + ru_RU) живёт в приложении и отвечает через
// window.AndroidSpelling. Здесь — только политика, контракт замечания и
// действия. Текст статьи никуда не отправляется: в мост уходят отдельные слова.
//
// Правила, которые нельзя нарушать:
//  - замечание привязано к снимку (documentId, revision, textHash);
//  - замена проверяет ревизию и точный фрагмент перед применением;
//  - одна команда — одна отменяемая операция, без частичного применения;
//  - массового исправления без отдельного согласия нет;
//  - «Сохранено» относится к файлу, а не к результату проверки.

const SPELL_MAX_SUGGESTIONS = 5;
const SPELL_MAX_VISIBLE = 160;
const SPELL_SUGGEST_WORDS = 40;
const SPELL_MODULE_VERSION = 'hunspell-ui-2';

let spellPending = null;
let spellSerial = 0;
let spellSkipped = new Set();
let spellLastFix = null;
let spellDiagnostics = {
  state: 'idle', checked: 0, issues: 0, shown: 0, hidden: 0,
  error: '', initMs: 0, durationMs: 0, deferred: 0, moduleVersion: SPELL_MODULE_VERSION,
};

function spellBridge() {
  return (window.AndroidSpelling && typeof window.AndroidSpelling.checkBatch === 'function') ? window.AndroidSpelling : null;
}

function spellBridgeStatus() {
  const bridge = spellBridge();
  if (!bridge) return { state: 'unavailable', error: 'Модуль орфографии недоступен в этой сборке' };
  try {
    const parsed = JSON.parse(bridge.status() || '{}');
    return parsed && typeof parsed === 'object' ? parsed : { state: 'unavailable' };
  } catch (e) {
    return { state: 'error', error: String(e && e.message || e) };
  }
}

// Что вообще имеет смысл отправлять в русский словарь. Числа, латиница,
// смешение алфавитов и аббревиатуры — не орфография этого словаря.
function spellPolicy(word) {
  const w = String(word || '');
  if (!w || w.length > 80) return { check: false };
  if (!/[А-Яа-яЁё]/.test(w)) return { check: false };
  if (/[0-9]/.test(w)) return { check: false };
  if (/[A-Za-z]/.test(w)) return { check: false };
  if (/^[А-Яа-яЁё]$/.test(w)) return { check: false };
  if (/^[А-ЯЁ]{2,12}(?:-[А-ЯЁ]{1,12})*$/.test(w)) return { check: false };
  if (/[-’']/.test(w)) return { check: true, hyphenated: true };
  return { check: true };
}

function spellOccurrenceKey(snapshot, start, end, word) {
  return [snapshot && snapshot.documentId || '', snapshot && snapshot.textHash || '', Number(start), Number(end), String(word || '').toLocaleLowerCase('ru-RU')].join('|');
}

function spellNormalize(word) {
  return String(word || '').trim().toLocaleLowerCase('ru-RU').replace(/ё/g, 'е');
}

function spellYoMode() {
  return settings && settings.spellYoMode === 'strict' ? 'strict' : 'normal';
}

// Словарь LibreOffice принимает формы с «е» наравне с «ё», поэтому Hunspell не
// может отличить «лес» от «лёс». Строгий режим сравнивает слово с отдельным
// лексиконом слов с «ё», собранным из того же закреплённого .dic.
let spellYoSet = null;

function spellYoLexicon() {
  if (spellYoSet) return spellYoSet;
  const bridge = spellBridge();
  if (!bridge || typeof bridge.yoLexicon !== 'function') { spellYoSet = new Set(); return spellYoSet; }
  try {
    const list = JSON.parse(bridge.yoLexicon() || '[]');
    spellYoSet = new Set(Array.isArray(list) ? list.map(String) : []);
  } catch (e) {
    spellYoSet = new Set();
  }
  return spellYoSet;
}

// Варианты записи через «ё»: заменяем каждое «е» отдельно и все сразу.
// Больше четырёх «е» в слове не разворачиваем — это не наш случай.
function spellYoVariants(word) {
  const text = String(word || '');
  const positions = [];
  for (let i = 0; i < text.length; i++) if (text[i] === 'е') positions.push(i);
  if (!positions.length || positions.length > 4) return [];
  const out = [];
  const total = 1 << positions.length;
  for (let mask = 1; mask < total; mask++) {
    let variant = '';
    for (let i = 0; i < text.length; i++) {
      const slot = positions.indexOf(i);
      variant += (slot >= 0 && (mask & (1 << slot))) ? 'ё' : text[i];
    }
    out.push(variant);
  }
  return out;
}

function spellYoRecommendation(token) {
  const variants = spellYoVariants(token.text);
  if (!variants.length) return null;
  const lexicon = spellYoLexicon();
  if (!lexicon.size) return null;
  const match = variants.find(v => lexicon.has(v.toLocaleLowerCase('ru-RU')));
  if (!match) return null;
  return {
    type: 'spelling',
    category: 'spelling',
    kind: 'recommendation',
    severity: 'info',
    confidence: 0.55,
    ruleId: 'spelling.yo',
    title: 'Возможна «ё»: «' + token.text + '»',
    detail: 'В словаре есть форма «' + match + '». Это рекомендация, а не обязательная замена.',
    start: token.start,
    end: token.end,
    fragment: String(token.text),
    word: String(token.text),
    expected: String(token.text),
    suggestions: [match],
    fixes: [{ label: match, replacement: match }],
    documentId: '',
    revision: '',
    textHash: '',
    settingsVersion: '',
    rulesVersion: '',
    moduleVersion: SPELL_MODULE_VERSION,
  };
}

function spellTokensFor(src) {
  const text = String(src == null ? '' : src);
  const model = docModel(text);
  const out = [];
  for (const token of docLanguageWords(text, model)) {
    if (spellPolicy(token.text).check) out.push(token);
  }
  return out;
}

function spellUniqueWords(tokens) {
  const seen = new Set();
  const out = [];
  const push = value => {
    const word = String(value);
    if (!word || seen.has(word)) return;
    seen.add(word);
    out.push(word);
  };
  for (const token of tokens) {
    push(token.text);
    // Дефисное слово Hunspell часто принимает целиком, даже если часть написана
    // с ошибкой. Части отправляем отдельно и сверяем их сами.
    if (/-/.test(token.text)) {
      for (const part of String(token.text).split('-')) {
        if (part.length > 1) push(part);
      }
    }
  }
  return out;
}

function spellClearIssues() {
  if (!currentAnalysis || !Array.isArray(currentAnalysis.issues)) return;
  for (let i = currentAnalysis.issues.length - 1; i >= 0; i--) {
    if (currentAnalysis.issues[i] && currentAnalysis.issues[i].type === 'spelling') currentAnalysis.issues.splice(i, 1);
  }
}

function spellRecount() {
  if (currentAnalysis && Array.isArray(currentAnalysis.issues)) {
    const issues = currentAnalysis.issues;
    const overflow = { ...(currentAnalysis.issueOverflow || {}) };
    const count = type => issues.filter(x => x && x.type === type).length + (Number(overflow[type]) || 0);
    const overflowTotal = Object.keys(overflow).reduce((sum, key) => sum + (Number(overflow[key]) || 0), 0);
    const typographic = count('aiStyle');
    const dzen = count('dzen');
    currentAnalysis.spellingCount = count('spelling');
    currentAnalysis.issueOverflow = overflow;
    currentAnalysis.overflowTotal = overflowTotal;
    currentAnalysis.warningCount = issues.length + overflowTotal - typographic;
    currentAnalysis.editorCount = currentAnalysis.warningCount - dzen;
  }
  if (typeof renderAnalysis === 'function') renderAnalysis();
  if (typeof updateAnalysisDot === 'function') updateAnalysisDot();
  if (typeof updateCurrentArticleUi === 'function') updateCurrentArticleUi();
}

// Запрос проверки. Вызывается после локального анализа; сама проверка не
// блокирует ввод, ответ приходит из нативного потока.
function queueSpellingCheck() {
  if (!settings || settings.spellCheck === false) {
    spellDiagnostics = { ...spellDiagnostics, state: 'disabled', checked: 0, issues: 0, shown: 0, hidden: 0, error: '' };
    spellClearIssues();
    spellRecount();
    return;
  }
  if (!currentAnalysis || !Array.isArray(currentAnalysis.issues)) return;
  const status = spellBridgeStatus();
  if (status.state !== 'ready') {
    spellDiagnostics = {
      ...spellDiagnostics, state: status.state || 'unavailable', checked: 0, issues: 0,
      shown: 0, hidden: 0, error: String(status.error || ''), initMs: Number(status.initMs) || 0,
    };
    spellRecount();
    return;
  }
  const src = String(editor && editor.value || '');
  const snapshot = currentDocumentSnapshot();
  const tokens = spellTokensFor(src);
  const words = spellUniqueWords(tokens);
  if (!words.length) {
    spellPending = null;
    spellDiagnostics = { ...spellDiagnostics, state: 'ready', checked: 0, issues: 0, shown: 0, hidden: 0, error: '', initMs: Number(status.initMs) || 0 };
    spellClearIssues();
    spellRecount();
    return;
  }
  const requestId = 'spell-' + (++spellSerial) + '-' + snapshot.documentId + '-' + snapshot.revision;
  spellPending = { requestId, snapshot, src, tokens, suggestionsAsked: false };
  spellDiagnostics = {
    ...spellDiagnostics, state: 'checking', checked: 0, issues: 0, shown: 0, hidden: 0,
    error: '', initMs: Number(status.initMs) || 0, deferred: 0,
  };
  try {
    if (typeof window.AndroidSpelling.cancel === 'function') window.AndroidSpelling.cancel();
    window.AndroidSpelling.checkBatch(requestId, JSON.stringify(words), SPELL_MAX_SUGGESTIONS);
  } catch (e) {
    spellDiagnostics = { ...spellDiagnostics, state: 'error', error: String(e && e.message || e) };
    spellPending = null;
  }
  spellRecount();
}

function spellIssueTitle(token, kind) {
  if (kind === 'spelling.yo') return 'Проверить «ё»: «' + token.text + '»';
  if (kind === 'spelling.hyphenated-word') return 'Проверить написание: «' + token.text + '»';
  return 'Возможно, опечатка: «' + token.text + '»';
}

function spellCreateIssue(token, entry, snapshot) {
  const suggestions = Array.isArray(entry && entry.suggestions)
    ? entry.suggestions.map(String).filter(Boolean).slice(0, SPELL_MAX_SUGGESTIONS) : [];
  const hyphenated = !!spellPolicy(token.text).hyphenated;
  return {
    type: 'spelling',
    category: 'spelling',
    kind: hyphenated ? 'recommendation' : 'error',
    severity: hyphenated ? 'info' : 'warning',
    confidence: hyphenated ? 0.6 : 0.99,
    ruleId: hyphenated ? 'spelling.hyphenated-word' : 'spelling.unknown-word',
    title: spellIssueTitle(token, hyphenated ? 'spelling.hyphenated-word' : 'spelling.unknown-word'),
    detail: suggestions.length ? 'Варианты: ' + suggestions.join(', ') : 'Слово не найдено во встроенном словаре.',
    start: token.start,
    end: token.end,
    fragment: String(token.text),
    word: String(token.text),
    expected: String(token.text),
    suggestions,
    fixes: suggestions.map(x => ({ label: x, replacement: x })),
    documentId: String(snapshot.documentId || ''),
    revision: String(snapshot.revision || ''),
    textHash: String(snapshot.textHash || ''),
    settingsVersion: String(snapshot.settingsVersion || ''),
    rulesVersion: String(snapshot.rulesVersion || ''),
    moduleVersion: SPELL_MODULE_VERSION,
  };
}

function spellHandleBatch(requestId, payload) {
  const request = spellPending;
  if (!request || String(requestId) !== request.requestId) return;
  let data = {};
  try { data = JSON.parse(String(payload || '{}')); } catch (e) { data = { state: 'error', error: 'Некорректный ответ модуля орфографии' }; }
  if (data.state !== 'ready') {
    spellDiagnostics = {
      ...spellDiagnostics, state: data.state || 'error', error: String(data.error || 'Словарь не ответил'),
      checked: Number(data.checked) || 0, durationMs: Number(data.durationMs) || 0,
    };
    spellPending = null;
    spellRecount();
    return;
  }
  // Запоздалый ответ не должен менять ни отчёт, ни текст другой статьи.
  if (!documentSnapshotMatches(request.snapshot)) { spellPending = null; return; }
  if (String(editor && editor.value || '') !== request.src) { spellPending = null; return; }

  const misspelled = new Map();
  for (const item of Array.isArray(data.misspelled) ? data.misspelled : []) {
    if (item && item.word) misspelled.set(String(item.word), item);
  }
  spellClearIssues();
  const issues = currentAnalysis.issues;
  let shown = 0;
  let hidden = 0;
  for (const token of request.tokens) {
    const entry = misspelled.get(String(token.text));
    if (!entry) continue;
    if (spellSkipped.has(spellOccurrenceKey(request.snapshot, token.start, token.end, token.text))) continue;
    if (shown >= SPELL_MAX_VISIBLE) { hidden++; continue; }
    issues.push(spellCreateIssue(token, entry, request.snapshot));
    shown++;
  }
  // Дефисные слова: если часть написана с ошибкой, показываем рекомендацию для
  // всего слова. Целиком такие слова Hunspell нередко принимает.
  for (const token of request.tokens) {
    if (!/-/.test(token.text)) continue;
    if (misspelled.has(String(token.text))) continue;
    if (typeof window.AndroidSpelling.isBundledWord === 'function') {
      let bundled = false;
      try { bundled = !!window.AndroidSpelling.isBundledWord(token.text); } catch (e) { bundled = false; }
      if (bundled) continue;
    }
    const parts = String(token.text).split('-');
    let brokenPart = '';
    let replacement = '';
    for (const part of parts) {
      if (part.length <= 1) continue;
      const entry = misspelled.get(part);
      if (!entry) continue;
      brokenPart = part;
      replacement = Array.isArray(entry.suggestions) && entry.suggestions.length ? String(entry.suggestions[0]) : '';
      break;
    }
    if (!brokenPart) continue;
    if (spellSkipped.has(spellOccurrenceKey(request.snapshot, token.start, token.end, token.text))) continue;
    if (shown >= SPELL_MAX_VISIBLE) { hidden++; continue; }
    const fixed = replacement ? String(token.text).replace(brokenPart, replacement) : '';
    issues.push({
      type: 'spelling',
      category: 'spelling',
      kind: 'recommendation',
      severity: 'info',
      confidence: 0.8,
      ruleId: 'spelling.hyphenated-part',
      title: 'Проверьте часть слова: «' + brokenPart + '» в «' + token.text + '»',
      detail: fixed ? 'Возможное написание: «' + fixed + '».' : 'Часть «' + brokenPart + '» не найдена в словаре.',
      start: token.start,
      end: token.end,
      fragment: String(token.text),
      word: String(token.text),
      expected: String(token.text),
      suggestions: fixed ? [fixed] : [],
      fixes: fixed ? [{ label: fixed, replacement: fixed }] : [],
      documentId: String(request.snapshot.documentId || ''),
      revision: String(request.snapshot.revision || ''),
      textHash: String(request.snapshot.textHash || ''),
      settingsVersion: String(request.snapshot.settingsVersion || ''),
      rulesVersion: String(request.snapshot.rulesVersion || ''),
      moduleVersion: SPELL_MODULE_VERSION,
    });
    shown++;
  }

  // Строгий режим: слова, которые словарь принял, но в словаре есть форма с «ё».
  if (spellYoMode() === 'strict') {
    for (const token of request.tokens) {
      if (misspelled.has(String(token.text))) continue;
      if (!/е/.test(token.text)) continue;
      if (spellSkipped.has(spellOccurrenceKey(request.snapshot, token.start, token.end, token.text))) continue;
      const recommendation = spellYoRecommendation(token);
      if (!recommendation) continue;
      recommendation.documentId = String(request.snapshot.documentId || '');
      recommendation.revision = String(request.snapshot.revision || '');
      recommendation.textHash = String(request.snapshot.textHash || '');
      recommendation.settingsVersion = String(request.snapshot.settingsVersion || '');
      recommendation.rulesVersion = String(request.snapshot.rulesVersion || '');
      if (shown >= SPELL_MAX_VISIBLE) { hidden++; continue; }
      issues.push(recommendation);
      shown++;
    }
  }
  if (hidden) currentAnalysis.issueOverflow = { ...(currentAnalysis.issueOverflow || {}), spelling: hidden };
  else if (currentAnalysis.issueOverflow) { delete currentAnalysis.issueOverflow.spelling; }
  spellDiagnostics = {
    ...spellDiagnostics, state: hidden ? 'partial' : 'ready',
    checked: Number(data.checked) || request.tokens.length,
    issues: shown + hidden, shown, hidden,
    durationMs: Number(data.durationMs) || 0, deferred: 0, error: '',
    moduleVersion: String(data.moduleVersion || SPELL_MODULE_VERSION),
  };
  spellPending = request;
  request.suggestionsAsked = false;
  spellRecount();
  spellRequestSuggestions();
}

// Подсказки запрашиваются отдельно и порциями: поиск вариантов заметно дороже
// проверки по словарю и не должен задерживать саму проверку.
function spellRequestSuggestions() {
  const request = spellPending;
  if (!request || request.suggestionsAsked) return;
  const bridge = spellBridge();
  if (!bridge || typeof bridge.suggestBatch !== 'function') return;
  if (!currentAnalysis || !Array.isArray(currentAnalysis.issues)) return;
  const words = [];
  const seen = new Set();
  for (const issue of currentAnalysis.issues) {
    if (!issue || issue.type !== 'spelling' || !issue.word) continue;
    if (issue.suggestions && issue.suggestions.length) continue;
    if (seen.has(issue.word)) continue;
    seen.add(issue.word);
    words.push(issue.word);
    if (words.length >= SPELL_SUGGEST_WORDS) break;
  }
  if (!words.length) return;
  request.suggestionsAsked = true;
  try {
    bridge.suggestBatch(request.requestId + '-suggest', JSON.stringify(words), SPELL_MAX_SUGGESTIONS);
  } catch (e) {
    request.suggestionsAsked = false;
  }
}

function spellHandleSuggestions(requestId, payload) {
  const request = spellPending;
  if (!request || String(requestId) !== request.requestId + '-suggest') return;
  if (!documentSnapshotMatches(request.snapshot)) return;
  let data = {};
  try { data = JSON.parse(String(payload || '{}')); } catch (e) { return; }
  if (data.state !== 'ready' || !Array.isArray(data.items)) {
    if (Number(data.deferred) > 0) spellDiagnostics = { ...spellDiagnostics, deferred: Number(data.deferred) || 0 };
    return;
  }
  const byWord = new Map();
  for (const item of data.items) if (item && item.word) byWord.set(String(item.word), Array.isArray(item.suggestions) ? item.suggestions.map(String).filter(Boolean).slice(0, SPELL_MAX_SUGGESTIONS) : []);
  let suppressed = 0;
  if (currentAnalysis && Array.isArray(currentAnalysis.issues)) {
    const issues = currentAnalysis.issues;
    for (let i = issues.length - 1; i >= 0; i--) {
      const issue = issues[i];
      if (!issue || issue.type !== 'spelling') continue;
      const list = byWord.get(String(issue.word));
      if (list && list.length) {
        issue.suggestions = list;
        issue.fixes = list.map(x => ({ label: x, replacement: x }));
        issue.detail = 'Варианты: ' + list.join(', ');
      }
      // Различие «е»/«ё» проверяется отдельно (spellYoRecommendation): сам
      // словарь принимает обе формы и подсказку с «ё» не даёт.
    }
    if (suppressed) spellDiagnostics = { ...spellDiagnostics, issues: Math.max(0, spellDiagnostics.issues - suppressed), suppressedYo: (spellDiagnostics.suppressedYo || 0) + suppressed };
  }
  if (Number(data.deferred) > 0) spellDiagnostics = { ...spellDiagnostics, deferred: Number(data.deferred) || 0 };
  spellRecount();
}

// --- Действия автора ------------------------------------------------------

function spellFix(start, end, fragment, replacement, ruleId) {
  const issue = currentAnalysis && Array.isArray(currentAnalysis.issues)
    ? currentAnalysis.issues.find(x => x && x.type === 'spelling' && Number(x.start) === Number(start) && Number(x.end) === Number(end)) : null;
  const snapshot = issue ? {
    documentId: issue.documentId, revision: issue.revision, textHash: issue.textHash,
    settingsVersion: issue.settingsVersion, rulesVersion: issue.rulesVersion,
  } : null;
  const result = applyDocumentEdits([{ start: Number(start), end: Number(end), expected: String(fragment), replacement: String(replacement) }], snapshot, '');
  if (!result.ok) {
    if (result.error === 'stale' || result.error === 'fragment') toast('Текст изменился — замечание пересчитано, замена не применена');
    else if (result.error === 'storage_blocked') toast('Статья не прочитана — правка заблокирована');
    else toast('Не удалось применить замену');
    queueSpellingCheck();
    return false;
  }
  spellLastFix = { start: Number(start), end: Number(end), fragment: String(fragment), replacement: String(replacement), ruleId: ruleId || 'spelling.unknown-word' };
  spellSkipped = new Set();
  if (currentAnalysis && Array.isArray(currentAnalysis.issues)) {
    currentAnalysis.issues = currentAnalysis.issues.filter(x => !(x && x.type === 'spelling' && Number(x.start) === Number(start) && Number(x.end) === Number(end)));
  }
  toast('Исправлено: ' + replacement);
  queueSpellingCheck();
  return true;
}

function spellUndoLastFix() {
  if (!spellLastFix) { toast('Нечего отменять'); return false; }
  spellLastFix = null;
  if (typeof undoEdit === 'function') { undoEdit(); return true; }
  toast('Отмена недоступна');
  return false;
}

function spellSkipOccurrence(start, end, word) {
  const snapshot = currentDocumentSnapshot();
  spellSkipped.add(spellOccurrenceKey(snapshot, start, end, word));
  if (currentAnalysis && Array.isArray(currentAnalysis.issues)) {
    currentAnalysis.issues = currentAnalysis.issues.filter(x => !(x && x.type === 'spelling' && Number(x.start) === Number(start) && Number(x.end) === Number(end)));
    spellDiagnostics = { ...spellDiagnostics, issues: Math.max(0, spellDiagnostics.issues - 1) };
  }
  spellRecount();
  toast('Оставлено здесь: в этой редакции больше не показывается');
  return true;
}

function spellAddUserWord(word) {
  const bridge = spellBridge();
  if (!bridge || typeof bridge.addUserWord !== 'function') { toast('Личный словарь недоступен'); return false; }
  let ok = false;
  try { ok = !!bridge.addUserWord(String(word || '')); } catch (e) { ok = false; }
  if (!ok) { toast('Не удалось добавить слово в личный словарь'); return false; }
  const key = String(word || '').toLocaleLowerCase('ru-RU');
  if (currentAnalysis && Array.isArray(currentAnalysis.issues)) {
    currentAnalysis.issues = currentAnalysis.issues.filter(x => !(x && x.type === 'spelling' && String(x.word || '').toLocaleLowerCase('ru-RU') === key));
  }
  spellRecount();
  toast('Добавлено в личный словарь — можно удалить в настройках');
  return true;
}

// --- Отображение ----------------------------------------------------------

function spellJsArg(value) {
  return JSON.stringify(String(value == null ? '' : value)).replace(/'/g, '\\u0027').replace(/</g, '\\u003c');
}

function spellIssueHtml(issue) {
  const suggestions = Array.isArray(issue.suggestions) ? issue.suggestions.slice(0, SPELL_MAX_SUGGESTIONS) : [];
  const start = Number(issue.start);
  const end = Number(issue.end);
  const fragment = String(issue.fragment || issue.word || '');
  let actions = '';
  suggestions.forEach((suggestion, index) => {
    actions += '<button class="nativeBtn spellFixBtn" type="button" aria-label="Исправить на ' + escapeHtml(suggestion) + '" onclick=\'event.stopPropagation();spellFix(' + start + ',' + end + ',' + spellJsArg(fragment) + ',' + spellJsArg(suggestion) + ',' + spellJsArg(issue.ruleId) + ')\'>' + (index === 0 ? 'Исправить → ' : '') + escapeHtml(suggestion) + '</button>';
  });
  actions += '<button class="nativeBtn" type="button" onclick=\'event.stopPropagation();spellSkipOccurrence(' + start + ',' + end + ',' + spellJsArg(issue.word || fragment) + ')\'>Оставить здесь</button>';
  actions += '<button class="nativeBtn" type="button" onclick=\'event.stopPropagation();spellAddUserWord(' + spellJsArg(issue.word || fragment) + ')\'>В личный словарь</button>';
  actions += '<button class="nativeBtn" type="button" onclick="event.stopPropagation();spellUndoLastFix()">Отменить</button>';
  const note = suggestions.length ? '' : '<span class="meta">Варианты не подгружены — можно оставить как есть или добавить слово в личный словарь.</span>';
  return '<div class="spellingCard">' +
    '<button class="analysisRow jump" type="button" onclick="jumpTo(' + start + ',' + end + ')">' +
    '<span class="warn">' + escapeHtml(issue.title) + '</span>' +
    '<span class="meta">' + escapeHtml(issue.detail || '') + ' · ' + (issue.kind === 'recommendation' ? 'рекомендация' : 'ошибка') + ' · нажмите для перехода</span>' +
    '</button>' + note + '<div class="settingActions">' + actions + '</div></div>';
}

// Текст состояния рядом с результатом. «Проверено» без словаря не выдаётся.
function spellStatusText() {
  const d = spellDiagnostics;
  if (d.state === 'disabled') return 'Орфография: выключена в настройках — слова по словарю не проверялись.';
  if (d.state === 'initializing') return 'Орфография: словарь загружается…';
  if (d.state === 'checking') return 'Орфография: проверяется…';
  if (d.state === 'ready') return 'Орфография: проверено ' + Number(d.checked || 0) + ' слов' + (Number(d.durationMs) ? ' за ' + Number(d.durationMs).toFixed(0) + ' мс' : '') + '.';
  if (d.state === 'partial') return 'Орфография: проверено ' + Number(d.checked || 0) + ' слов, показано ' + Number(d.shown || 0) + ' из ' + Number(d.issues || 0) + ' замечаний.';
  if (d.state === 'cancelled') return 'Орфография: проверка прервана — часть слов не проверена.';
  if (d.state === 'unavailable') return 'Орфография недоступна' + (d.error ? ': ' + d.error : '') + '. Слова по словарю не проверялись.';
  if (d.state === 'error') return 'Орфография: ошибка словаря' + (d.error ? ' — ' + d.error : '') + '. Слова по словарю не проверялись.';
  return 'Орфография: не проверялась.';
}

function spellStatusShort() {
  const d = spellDiagnostics;
  if (d.state === 'checking' || d.state === 'initializing') return 'проверяется';
  if (d.state === 'ready' || d.state === 'partial') return 'проверено ' + Number(d.checked || 0) + ' слов';
  if (d.state === 'disabled') return 'выключена';
  if (d.state === 'unavailable' || d.state === 'error') return 'недоступна';
  return 'не проверялась';
}

window.onNativeSpellingBatch = function (requestId, payload) { spellHandleBatch(requestId, payload); };
window.onNativeSpellingSuggestions = function (requestId, payload) { spellHandleSuggestions(requestId, payload); };
window.onNativeSpellingReady = function (payload) {
  let status = {};
  try { status = JSON.parse(String(payload || '{}')); } catch (e) { status = { state: 'error' }; }
  spellDiagnostics = { ...spellDiagnostics, state: status.state || 'unavailable', error: String(status.error || ''), initMs: Number(status.initMs) || 0 };
  if (status.state === 'ready' && currentAnalysis && Array.isArray(currentAnalysis.issues)) queueSpellingCheck();
  else spellRecount();
};
window.onNativeSpellingUserWordsChanged = function () {
  if (currentAnalysis && Array.isArray(currentAnalysis.issues)) queueSpellingCheck();
};
