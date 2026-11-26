// Личный орфографический словарь.
//
// Это НЕ словарь синонимов: здесь только слова, которые автор разрешил для
// проверки орфографии. Список хранится отдельно от встроенного ru_RU, его можно
// посмотреть, удалить по одному, очистить целиком, выгрузить и загрузить снова.
// Формат выгрузки версионирован, импорт ограничен по размеру и числу слов.

const SPELL_DICT_FORMAT = 'dzen-text-spelling-dictionary';
const SPELL_DICT_VERSION = 1;
const SPELL_DICT_MAX_BYTES = 2 * 1024 * 1024;
const SPELL_DICT_MAX_WORDS = 5000;

function spellDictBridge() {
  return (window.AndroidSpelling && typeof window.AndroidSpelling.userWords === 'function') ? window.AndroidSpelling : null;
}

function spellDictValidWord(word) {
  const w = String(word || '').trim();
  if (!w || w.length > 80) return false;
  if (!/^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё'’\-]*$/.test(w)) return false;
  if (!/[А-Яа-яЁё]/.test(w)) return false;
  if (!/[А-Яа-яЁё]/.test(w.replace(/[A-Za-z]/g, ''))) return false;
  return true;
}

function spellDictWords() {
  const bridge = spellDictBridge();
  if (!bridge) return [];
  try {
    const parsed = JSON.parse(bridge.userWords() || '[]');
    return Array.isArray(parsed) ? parsed.map(String).filter(spellDictValidWord) : [];
  } catch (e) {
    return [];
  }
}

function spellDictParseImport(text) {
  const raw = String(text == null ? '' : text);
  if (raw.length > SPELL_DICT_MAX_BYTES) return { ok: false, error: 'Файл больше 2 МБ — импорт отменён', words: [] };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Файл пустой', words: [] };
  let words = [];
  if (trimmed[0] === '{' || trimmed[0] === '[') {
    let data;
    try { data = JSON.parse(trimmed); } catch (e) { return { ok: false, error: 'Некорректный JSON', words: [] }; }
    if (Array.isArray(data)) words = data;
    else if (data && Array.isArray(data.words)) words = data.words;
    else return { ok: false, error: 'В JSON нет списка words', words: [] };
    if (data && typeof data === 'object' && !Array.isArray(data) && data.format && data.format !== SPELL_DICT_FORMAT) {
      return { ok: false, error: 'Неизвестный формат словаря: ' + String(data.format), words: [] };
    }
    if (data && typeof data === 'object' && !Array.isArray(data) && Number(data.version) > SPELL_DICT_VERSION) {
      return { ok: false, error: 'Файл создан более новой версией приложения', words: [] };
    }
  } else {
    words = trimmed.split(/\r?\n/);
  }
  const out = [];
  const seen = new Set();
  for (const item of words) {
    const word = String(item == null ? '' : item).trim();
    if (!spellDictValidWord(word)) continue;
    const key = word.toLocaleLowerCase('ru-RU');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(word);
    if (out.length >= SPELL_DICT_MAX_WORDS) break;
  }
  if (!out.length) return { ok: false, error: 'В файле не найдено ни одного слова', words: [] };
  return { ok: true, words: out, truncated: words.length > out.length };
}

function spellDictStatusHtml() {
  const bridge = spellDictBridge();
  if (!bridge) return '<div class="dictStatus">Личный словарь доступен только в установленном приложении.</div>';
  const words = spellDictWords();
  const status = spellBridgeStatus();
  const engine = status.state === 'ready'
    ? 'Словарь приложения: <b>готов</b>' + (Number(status.initMs) ? ' · загрузка ' + Number(status.initMs) + ' мс' : '')
    : 'Словарь приложения: <b>' + escapeHtml(status.state === 'initializing' ? 'загружается' : status.state === 'unavailable' ? 'недоступен' : status.state) + '</b>' + (status.error ? ' — ' + escapeHtml(String(status.error)) : '');
  const list = words.length
    ? '<div class="spellDictWords">' + words.slice(0, 300).map(w => '<span class="spellDictWord">' + escapeHtml(w) + '<button type="button" class="spellDictRemove" aria-label="Удалить слово ' + escapeHtml(w) + ' из личного словаря" onclick="spellDictRemove(' + spellJsArg(w) + ')">×</button></span>').join('') + '</div>' + (words.length > 300 ? '<div class="smallNote">Показаны первые 300 слов из ' + words.length + '.</div>' : '')
    : '<div class="smallNote">Личных слов пока нет. Слово можно добавить из замечания «В личный словарь».</div>';
  const bundled = Number(status.bundledWords) || 0;
  return '<div class="dictStatus">' + engine + ' · встроенных современных слов: <b>' + bundled + '</b> · своих слов: <b>' + words.length + '</b></div>' + list;
}

function renderSpellDictionary() {
  const box = document.getElementById('spellDictStatus');
  if (!box) return;
  box.innerHTML = spellDictStatusHtml();
}

function spellDictRemove(word) {
  const bridge = spellDictBridge();
  if (!bridge || typeof bridge.removeUserWord !== 'function') { toast('Личный словарь недоступен'); return; }
  let ok = false;
  try { ok = !!bridge.removeUserWord(String(word || '')); } catch (e) { ok = false; }
  renderSpellDictionary();
  toast(ok ? 'Слово удалено из личного словаря' : 'Слово не найдено в личном словаре');
}

function spellDictClear() {
  const bridge = spellDictBridge();
  if (!bridge || typeof bridge.clearUserWords !== 'function') { toast('Личный словарь недоступен'); return; }
  let ok = false;
  try { ok = !!bridge.clearUserWords(); } catch (e) { ok = false; }
  renderSpellDictionary();
  toast(ok ? 'Личный словарь очищен' : 'Не удалось очистить личный словарь');
}

function spellDictExportText() {
  return JSON.stringify({
    format: SPELL_DICT_FORMAT,
    version: SPELL_DICT_VERSION,
    exportedAt: new Date().toISOString(),
    words: spellDictWords(),
  }, null, 2);
}

function spellDictExport() {
  const text = spellDictExportText();
  const name = 'dzen-text-spelling-dictionary.json';
  if (window.AndroidSpellingFile && typeof window.AndroidSpellingFile.save === 'function') {
    try { window.AndroidSpellingFile.save(text, name); return; } catch (e) { }
  }
  try {
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1200);
    toast('Личный словарь сохранён в файл');
  } catch (e) {
    toast('Не удалось сохранить личный словарь');
  }
}

function spellDictImport() {
  if (window.AndroidSpellingFile && typeof window.AndroidSpellingFile.pick === 'function') {
    try { window.AndroidSpellingFile.pick(); return; } catch (e) { }
  }
  const input = document.getElementById('spellDictFileInput');
  if (input) input.click();
  else toast('Выбор файла недоступен');
}

function spellDictApplyImport(text, name) {
  const parsed = spellDictParseImport(text);
  if (!parsed.ok) { toast(parsed.error || 'Не удалось прочитать словарь'); return false; }
  const bridge = spellDictBridge();
  if (!bridge || typeof bridge.addUserWord !== 'function') { toast('Личный словарь недоступен'); return false; }
  let added = 0;
  for (const word of parsed.words) {
    let ok = false;
    try { ok = !!bridge.addUserWord(word); } catch (e) { ok = false; }
    if (ok) added++;
  }
  renderSpellDictionary();
  if (currentAnalysis && Array.isArray(currentAnalysis.issues)) queueSpellingCheck();
  toast('Загружено слов: ' + added + (name ? ' из ' + name : '') + (parsed.truncated ? ' (файл обрезан по лимиту)' : ''));
  return true;
}

function spellDictFileChosen(event) {
  const file = event && event.target && event.target.files && event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => spellDictApplyImport(String(reader.result || ''), file.name);
  reader.onerror = () => toast('Не удалось прочитать файл словаря');
  reader.readAsText(file, 'utf-8');
}

window.onNativeSpellDictLoaded = function (text, name) { spellDictApplyImport(String(text || ''), String(name || '')); };
window.onNativeSpellDictError = function (message) { toast(String(message || 'Не удалось прочитать словарь')); };
window.onNativeSpellDictCancelled = function () { toast('Загрузка словаря отменена'); };
window.onNativeSpellDictExported = function (name) { toast('Личный словарь сохранён' + (name ? ': ' + name : '')); };
window.onNativeSpellDictExportError = function (message) { toast(String(message || 'Не удалось сохранить словарь')); };
window.onNativeSpellDictExportCancelled = function () { toast('Сохранение словаря отменено'); };
