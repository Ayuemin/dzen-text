// Архив библиотеки: один файл со статьями, версиями, идеями, настройками и
// личными словарями.
//
// Политика данных R2: облачная копия и системный перенос отключены в manifest,
// поэтому перенос между устройствами делается только явным архивом. Архив не
// шифруется — это обычный JSON, и об этом сказано прямо. Импорт сначала
// проверяется целиком, затем применяется; по умолчанию ничего не перезаписывает.

const ARCHIVE_FORMAT = 'dzen-text-library-archive';
const ARCHIVE_VERSION = 1;
const ARCHIVE_APP_VERSION = '1.12.0';
const ARCHIVE_MAX_BYTES = 64 * 1024 * 1024;
const ARCHIVE_MAX_VERSIONS_PER_ARTICLE = 200;

function archiveHash(value) {
  return docTextHash(String(value == null ? '' : value));
}

function archiveDocuments() {
  return (window.AndroidDocuments && typeof window.AndroidDocuments.listArticles === 'function') ? window.AndroidDocuments : null;
}

function archiveCollectLibrary() {
  const docs = archiveDocuments();
  const articles = [];
  if (docs) {
    let list = [];
    try { list = JSON.parse(docs.listArticles() || '[]'); } catch (e) { list = []; }
    for (const item of Array.isArray(list) ? list : []) {
      const id = String(item && item.id || '');
      if (!id) continue;
      let loaded = null;
      try { loaded = JSON.parse(docs.loadArticle(id) || '{}'); } catch (e) { loaded = null; }
      if (!loaded || loaded.status !== 'ok') continue;
      const versions = [];
      let listed = [];
      try { listed = (JSON.parse(docs.listVersions(id) || '{}').versions) || []; } catch (e) { listed = []; }
      for (const version of listed.slice(0, ARCHIVE_MAX_VERSIONS_PER_ARTICLE)) {
        let text = '';
        try { text = String(docs.loadVersion(id, version.id) || ''); } catch (e) { text = ''; }
        if (!text) continue;
        versions.push({ reason: String(version.reason || ''), ts: Number(version.ts) || 0, text });
      }
      articles.push({ id, title: String(item.title || ''), text: String(loaded.text || ''), versions });
    }
  }
  let ideas = [];
  try { ideas = JSON.parse(localStorage.getItem('dzenQuickIdeasV1') || '[]'); } catch (e) { ideas = []; }
  let settingsRaw = null;
  try { settingsRaw = JSON.parse(localStorage.getItem('dzenSettings') || 'null'); } catch (e) { settingsRaw = null; }
  let synonyms = {};
  try { synonyms = JSON.parse(localStorage.getItem('dzenUserSynonymsV1') || '{}'); } catch (e) { synonyms = {}; }
  let marks = {};
  try { marks = JSON.parse(localStorage.getItem('reviewManualMarksV1') || '{}'); } catch (e) { marks = {}; }
  const dictionary = (typeof spellDictWords === 'function') ? spellDictWords() : [];
  return {
    articles,
    ideas: Array.isArray(ideas) ? ideas : [],
    settings: settingsRaw && typeof settingsRaw === 'object' ? settingsRaw : {},
    spellingDictionary: dictionary,
    reviewMarks: marks,
    userSynonyms: synonyms && typeof synonyms === 'object' ? synonyms : {},
  };
}

function archiveBuild() {
  const library = archiveCollectLibrary();
  const parts = {
    articles: library.articles.length,
    versions: library.articles.reduce((sum, a) => sum + a.versions.length, 0),
    ideas: library.ideas.length,
    spellingDictionary: library.spellingDictionary.length,
  };
  return {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    appVersion: ARCHIVE_APP_VERSION,
    createdAt: new Date().toISOString(),
    manifest: parts,
    checksums: {
      articles: archiveHash(JSON.stringify(library.articles)),
      ideas: archiveHash(JSON.stringify(library.ideas)),
      settings: archiveHash(JSON.stringify(library.settings)),
      spellingDictionary: archiveHash(JSON.stringify(library.spellingDictionary)),
    },
    library,
  };
}

// Проверка архива до любых записей. Повреждённый архив не меняет библиотеку.
function archiveValidate(text) {
  const raw = String(text == null ? '' : text);
  if (raw.length > ARCHIVE_MAX_BYTES) return { ok: false, error: 'Архив больше 64 МБ — импорт отменён' };
  if (!raw.trim()) return { ok: false, error: 'Файл архива пустой' };
  let data;
  try { data = JSON.parse(raw); } catch (e) { return { ok: false, error: 'Файл не является архивом «Дзен Текст»: некорректный JSON' }; }
  if (!data || data.format !== ARCHIVE_FORMAT) return { ok: false, error: 'Неизвестный формат файла — это не архив библиотеки' };
  if (Number(data.version) > ARCHIVE_VERSION) return { ok: false, error: 'Архив создан более новой версией приложения' };
  const library = data.library;
  if (!library || !Array.isArray(library.articles)) return { ok: false, error: 'В архиве нет списка статей' };
  for (const article of library.articles) {
    if (!article || typeof article.text !== 'string') return { ok: false, error: 'Повреждена статья в архиве' };
    if (!Array.isArray(article.versions)) return { ok: false, error: 'Повреждён список версий в архиве' };
    for (const version of article.versions) {
      if (!version || typeof version.text !== 'string') return { ok: false, error: 'Повреждена версия в архиве' };
    }
  }
  if (data.checksums) {
    if (data.checksums.articles && archiveHash(JSON.stringify(library.articles)) !== data.checksums.articles) {
      return { ok: false, error: 'Контрольная сумма статей не совпадает: файл повреждён' };
    }
    if (data.checksums.ideas && Array.isArray(library.ideas) && archiveHash(JSON.stringify(library.ideas)) !== data.checksums.ideas) {
      return { ok: false, error: 'Контрольная сумма идей не совпадает: файл повреждён' };
    }
    if (data.checksums.spellingDictionary && Array.isArray(library.spellingDictionary)
        && archiveHash(JSON.stringify(library.spellingDictionary)) !== data.checksums.spellingDictionary) {
      return { ok: false, error: 'Контрольная сумма личного словаря не совпадает: файл повреждён' };
    }
  }
  return { ok: true, archive: data };
}

function archivePreflight(archive) {
  const docs = archiveDocuments();
  let existing = [];
  if (docs) {
    try { existing = JSON.parse(docs.listArticles() || '[]'); } catch (e) { existing = []; }
  }
  const existingIds = new Set((Array.isArray(existing) ? existing : []).map(item => String(item && item.id || '')));
  const articles = (archive && archive.library && archive.library.articles) || [];
  const conflicts = articles.filter(a => existingIds.has(String(a.id))).map(a => String(a.title || a.id));
  return {
    articles: articles.length,
    versions: articles.reduce((sum, a) => sum + ((a.versions || []).length), 0),
    ideas: ((archive && archive.library && archive.library.ideas) || []).length,
    dictionaryWords: ((archive && archive.library && archive.library.spellingDictionary) || []).length,
    conflicts,
    canWrite: !!docs,
  };
}

function archiveCompositionText(archive) {
  const info = archivePreflight(archive);
  const lines = [];
  lines.push('Статей: ' + info.articles + ', версий: ' + info.versions + ', идей: ' + info.ideas + ', слов личного словаря: ' + info.dictionaryWords + '.');
  if (info.conflicts.length) lines.push('Совпадают с текущими: ' + info.conflicts.slice(0, 5).join(', ') + (info.conflicts.length > 5 ? ' …' : '') + '. Они будут добавлены копиями, существующие статьи не изменятся.');
  lines.push('Настройки оформления и личные словари не перезаписываются: слова добавляются к текущим.');
  return lines.join(' ');
}

async function archiveApply(archive) {
  const docs = archiveDocuments();
  if (!docs) { toast('Хранилище статей недоступно'); return { ok: false }; }
  const library = archive.library || {};
  const result = { ok: true, createdArticles: 0, createdVersions: 0, addedIdeas: 0, addedWords: 0 };
  const articles = Array.isArray(library.articles) ? library.articles : [];

  // Сначала статьи и версии: если запись не удалась, библиотека остаётся как была,
  // потому что ни одна существующая статья не перезаписывается.
  for (const article of articles) {
    let created;
    try { created = JSON.parse(docs.createArticle() || '{}'); } catch (e) { created = null; }
    if (!created || created.status !== 'ok' || !created.documentId) { toast('Не удалось создать статью из архива'); result.ok = false; break; }
    let saved;
    try { saved = JSON.parse(docs.saveArticle(created.documentId, String(created.revision || ''), String(article.text || '')) || '{}'); } catch (e) { saved = null; }
    if (!saved || (saved.status !== 'ok' && saved.status !== 'missing')) { toast('Не удалось записать статью из архива'); result.ok = false; break; }
    result.createdArticles++;
    for (const version of article.versions || []) {
      try {
        const answer = JSON.parse(docs.saveVersion(created.documentId, String(version.reason || 'Из архива'), String(version.text || '')) || '{}');
        if (answer && answer.ok) result.createdVersions++;
      } catch (e) { }
    }
  }

  if (result.ok) {
    const ideas = Array.isArray(library.ideas) ? library.ideas : [];
    if (ideas.length) {
      let current = [];
      try { current = JSON.parse(localStorage.getItem('dzenQuickIdeasV1') || '[]'); } catch (e) { current = []; }
      const seen = new Set((Array.isArray(current) ? current : []).map(x => String(x && (x.text || x.title) || x)));
      for (const idea of ideas) {
        const key = String(idea && (idea.text || idea.title) || idea);
        if (seen.has(key)) continue;
        seen.add(key);
        current.push(idea);
        result.addedIdeas++;
      }
      try { localStorage.setItem('dzenQuickIdeasV1', JSON.stringify(current)); } catch (e) { }
    }
    const words = Array.isArray(library.spellingDictionary) ? library.spellingDictionary : [];
    if (words.length && typeof spellDictBridge === 'function') {
      const bridge = spellDictBridge();
      for (const word of words) {
        let ok = false;
        try { ok = !!bridge.addUserWord(String(word)); } catch (e) { ok = false; }
        if (ok) result.addedWords++;
      }
      if (typeof renderSpellDictionary === 'function') renderSpellDictionary();
    }
  }

  if (typeof renderSavedArticles === 'function') renderSavedArticles();
  if (typeof renderIdeas === 'function') renderIdeas();
  return result;
}

function archiveExport() {
  const archive = archiveBuild();
  const text = JSON.stringify(archive, null, 1);
  const name = 'dzen-text-library-' + new Date().toISOString().slice(0, 10) + '.json';
  if (window.AndroidArchive && typeof window.AndroidArchive.save === 'function') {
    try { window.AndroidArchive.save(text, name); return; } catch (e) { }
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
    toast('Архив сохранён: ' + name);
  } catch (e) {
    toast('Не удалось сохранить архив');
  }
}

function archiveImport() {
  if (window.AndroidArchive && typeof window.AndroidArchive.pick === 'function') {
    try { window.AndroidArchive.pick(); return; } catch (e) { }
  }
  const input = document.getElementById('archiveFileInput');
  if (input) input.click();
  else toast('Выбор файла архива недоступен');
}

async function archiveImportText(text, name) {
  const checked = archiveValidate(text);
  if (!checked.ok) { toast(checked.error); return false; }
  const info = archivePreflight(checked.archive);
  if (!info.canWrite) { toast('Хранилище статей недоступно — импорт отменён'); return false; }
  const ok = await appConfirm('Загрузить архив библиотеки?',
    archiveCompositionText(checked.archive) + '\n\nФайл «' + (name || 'архив') + '» содержит тексты статей в открытом виде.',
    'Загрузить', false);
  if (!ok) { toast('Импорт отменён'); return false; }
  const result = await archiveApply(checked.archive);
  if (result.ok) toast('Загружено статей: ' + result.createdArticles + ', версий: ' + result.createdVersions + ', идей: ' + result.addedIdeas + ', слов: ' + result.addedWords);
  return result.ok;
}

function archiveFileChosen(event) {
  const file = event && event.target && event.target.files && event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => archiveImportText(String(reader.result || ''), file.name);
  reader.onerror = () => toast('Не удалось прочитать файл архива');
  reader.readAsText(file, 'utf-8');
}

function archiveStatusText() {
  const docs = archiveDocuments();
  if (!docs) return 'Архив доступен только в установленном приложении.';
  let list = [];
  try { list = JSON.parse(docs.listArticles() || '[]'); } catch (e) { list = []; }
  const words = typeof spellDictWords === 'function' ? spellDictWords().length : 0;
  return 'В библиотеке статей: ' + (Array.isArray(list) ? list.length : 0) + ' · своих слов: ' + words + '. Облачная копия отключена; для переноса используйте архив.';
}

window.onNativeArchiveLoaded = function (text, name) { archiveImportText(String(text || ''), String(name || '')); };
window.onNativeArchiveError = function (message) { toast(String(message || 'Не удалось прочитать архив')); };
window.onNativeArchiveExported = function (name) { toast('Архив сохранён' + (name ? ': ' + name : '')); };
window.onNativeArchiveExportError = function (message) { toast(String(message || 'Не удалось сохранить архив')); };
window.onNativeArchiveExportCancelled = function () { toast('Сохранение архива отменено'); };
