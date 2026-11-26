'use strict';
// R1 behavioural tests: DATA (stage 1), UI (stage 2), EXP (stage 3, JS side),
// LANG (stage 4), RULE (stage 5).
//
// Every test drives the real editor scripts from app/src/main/assets/www.
// Run: node tools/test_r1_behavior.js
//      node tools/test_r1_behavior.js --legacy   (reproduce v1.11.0 defects)

const { createApp, createFakeDocuments, createLegacyDocuments } = require('./dom-harness');

const LEGACY = process.argv.includes('--legacy');
const results = [];
let failed = 0;

function check(id, title, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { results.push([id, 'PASS', title, '']); })
    .catch(error => {
      failed++;
      results.push([id, 'FAIL', title, String(error && error.message || error)]);
    });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function eq(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function makeNative(initial) {
  return LEGACY ? createLegacyDocuments(initial) : createFakeDocuments(initial);
}

// Boots the app with a native layer whose active article is `id`.
function boot(initial, extra) {
  const native = makeNative(initial);
  const app = createApp(Object.assign({ native, quiet: true }, extra || {}));
  return { app, native };
}

// The active article id the app settled on.
function activeId(app) {
  return app.eval('activeArticleId');
}

function articleText(native, id) {
  const file = native.state.files.get(id);
  if (file == null) return null;
  return typeof file === 'string' ? file : file.text;
}

async function main() {
  // ---------------------------------------------------------------- DATA ----
  await check('DATA-1', 'пустой и непустой документы читаются по-разному', async () => {
    const { app, native } = boot({ files: { a1: '' }, activeId: 'a1' });
    eq(app.el('editor').value, '', 'пустой документ открывается пустым');
    eq(app.eval('articleStorageState'), 'ok', 'пустой документ — не ошибка');
    app.stop();

    const second = boot({ files: { a2: '# Заголовок\n\nТекст статьи.' }, activeId: 'a2' });
    eq(second.app.el('editor').value, '# Заголовок\n\nТекст статьи.', 'непустой документ читается целиком');
    eq(second.app.eval('articleStorageState'), 'ok', 'непустой документ — ok');
    second.app.stop();
  });

  await check('DATA-2', 'ошибка чтения не превращается в пустой редактируемый документ', async () => {
    const original = '# Статья\n\nВажный абзац, который нельзя потерять.';
    const { app, native } = boot({ files: { a1: original }, activeId: 'a1' });
    native.state.failRead = new Set(['a1']);
    native.documents.loadArticle = (id) => JSON.stringify({ status: 'read_error', documentId: id, code: 'io' });

    // Перезапуск приложения с неисправным чтением.
    const restarted = createApp({ native, quiet: true });
    eq(restarted.eval('articleStorageState'), 'read_error', 'ошибка чтения распознана');
    eq(restarted.el('editor').value, '', 'редактор не заполняется пустотой');
    eq(restarted.el('editor').readOnly, true, 'редактор заблокирован на запись');
    assert(restarted.el('storageError').classList.contains('open'), 'показано состояние ошибки');

    // Меню, таймер и фон не должны записать пустоту поверх оригинала.
    restarted.eval('openSideDrawer()');
    restarted.eval('flushArticleAutosave()');
    restarted.eval('persistCurrentArticleNow()');
    await sleep(1100);
    eq(articleText(native, 'a1'), original, 'оригинал не перезаписан');
    eq(native.state.versions.size, 0, 'история не тронута');

    // Повторить после восстановления чтения.
    native.documents.loadArticle = (id) => {
      const file = native.state.files.get(id);
      return JSON.stringify({ status: 'ok', documentId: id, revision: file.revision, text: file.text });
    };
    restarted.eval('retryArticleLoad()');
    eq(restarted.el('editor').value, original, 'повторное чтение возвращает текст');
    eq(restarted.eval('articleStorageState'), 'ok', 'состояние снова ok');
    restarted.stop();
    app.stop();
  });

  await check('DATA-3', 'отказ записи: нет ложного «Сохранено», текст остаётся в редакторе', async () => {
    const { app, native } = boot({ files: { a1: 'Начало' }, activeId: 'a1' });
    const editor = app.el('editor');
    editor.value = 'Начало и продолжение';
    editor.dispatch('input', { inputType: 'insertText' });
    native.state.failWrite = true;
    app.eval('flushArticleAutosave()');

    eq(app.eval('articleSaveState'), 'error', 'состояние записи — ошибка');
    assert(app.el('saveStatus').textContent.includes('Не сохранено'), 'видимый статус «Не сохранено»: ' + app.el('saveStatus').textContent);
    assert(app.el('saveFallback').hidden === false, 'рядом доступно «Сохранить копию в файл»');
    eq(editor.value, 'Начало и продолжение', 'редактор не изменён ошибкой записи');
    assert(!app.el('saveStatus').textContent.includes('Сохранено'), 'нет ложного «Сохранено»');

    native.state.failWrite = false;
    app.eval('retryArticleSave()');
    eq(app.eval('articleSaveState'), 'saved', 'повторная запись успешна');
    eq(articleText(native, 'a1'), 'Начало и продолжение', 'текст записан после повтора');
    app.stop();
  });

  await check('DATA-4', 'устаревшая запись не перетирает более свежую и не меняет активную статью', async () => {
    const { app, native } = boot({ files: { a1: 'A0', b1: 'B0' }, activeId: 'a1' });
    const editor = app.el('editor');
    editor.value = 'A1';
    editor.dispatch('input', { inputType: 'insertText' });
    const staleRevision = app.eval('activeArticleRevision');
    const staleText = editor.value;
    app.eval('flushArticleAutosave()');
    eq(articleText(native, 'a1'), 'A1', 'первая правка записана');

    editor.value = 'A2';
    editor.dispatch('input', { inputType: 'insertText' });
    app.eval('flushArticleAutosave()');
    eq(articleText(native, 'a1'), 'A2', 'вторая правка записана');

    // Запоздалый ответ первой записи приходит с устаревшей ревизией.
    const delayed = JSON.parse(native.documents.saveArticle('a1', staleRevision, staleText));
    eq(delayed.status, 'conflict', 'устаревшая запись отклонена');
    eq(articleText(native, 'a1'), 'A2', 'свежий текст не перетёрт');

    app.eval('openSavedArticle("b1")');
    eq(editor.value, 'B0', 'переключение на B работает');
    eq(activeId(app), 'b1', 'активная статья — B');
    eq(articleText(native, 'a1'), 'A2', 'A2 осталась на месте');
    app.stop();
  });

  await check('DATA-5', 'после подтверждённой записи текст доступен при повторном запуске', async () => {
    const { app, native } = boot({ files: { a1: '' }, activeId: 'a1' });
    const editor = app.el('editor');
    editor.value = '# Черновик\n\nПодтверждённая редакция.';
    editor.dispatch('input', { inputType: 'insertText' });
    app.eval('flushArticleAutosave()');
    eq(app.eval('articleSaveState'), 'saved', 'запись подтверждена');
    app.stop();

    const restarted = createApp({ native, quiet: true });
    eq(restarted.el('editor').value, '# Черновик\n\nПодтверждённая редакция.', 'текст читается после перезапуска');
    restarted.stop();
  });

  await check('DATA-6', 'намеренно очищенный документ сохраняется как пустой', async () => {
    const { app, native } = boot({ files: { a1: 'Было' }, activeId: 'a1' });
    const editor = app.el('editor');
    editor.value = '';
    editor.dispatch('input', { inputType: 'deleteContentBackward' });
    app.eval('flushArticleAutosave()');
    eq(articleText(native, 'a1'), '', 'пустой текст записан');
    eq(app.eval('articleSaveState'), 'saved', 'пустой документ — сохранён, не ошибка');
    app.stop();
  });

  await check('DATA-7', 'несуществующий активный документ не подменяется новым с тем же ID', async () => {
    const { app, native } = boot({ files: {}, activeId: 'a_lost' });
    eq(app.eval('articleStorageState'), 'not_found', 'состояние not_found');
    assert(app.el('storageError').classList.contains('open'), 'показана ошибка вместо пустого редактора');
    eq(native.state.files.has('a_lost'), false, 'файл с тем же ID не создан');
    app.stop();
  });

  // ------------------------------------------------------------------ UI ----
  await check('UI-1', 'меню открывается, забирает фокус и закрывается по Back', async () => {
    const { app } = boot({ files: { a1: 'Текст' }, activeId: 'a1' });
    const backdrop = app.el('sideBackdrop');
    const opener = app.el('navFloat') || app.doc.querySelector('.navFloat');
    opener.focus();
    app.eval('openSideDrawer()');
    assert(backdrop.classList.contains('open'), 'панель получила класс open');
    eq(backdrop.className, 'sideBackdrop open', 'класс совпадает с CSS');
    assert(app.el('sideDrawer').contains(app.doc.activeElement), 'фокус внутри панели');
    eq(app.doc.body.classList.contains('drawer-open'), true, 'фон заблокирован от прокрутки');

    eq(app.eval('handleNativeBack()'), true, 'Back закрывает панель, а не статью');
    assert(!backdrop.classList.contains('open'), 'панель закрыта');
    eq(app.doc.body.classList.contains('drawer-open'), false, 'прокрутка фона возвращена');
    eq(app.doc.activeElement, opener, 'фокус вернулся к кнопке меню');
    app.stop();
  });

  await check('UI-2', 'название и число слов в панели совпадают с редактором', async () => {
    const { app } = boot({ files: { a1: '' }, activeId: 'a1' });
    const editor = app.el('editor');
    editor.value = '# Пробная статья\n\nПервый абзац текста.\n\nВторой абзац текста.';
    editor.dispatch('input', { inputType: 'insertText' });
    await sleep(350);
    app.eval('updateCurrentArticleUi()');

    eq(app.el('drawerCurrentTitle').textContent, 'Пробная статья', 'заголовок в панели');
    const words = app.el('words').textContent;
    assert(words && words !== '0', 'счётчик в редакторе обновлён: ' + words);
    assert(app.el('drawerCurrentMeta').textContent.includes(words), 'панель показывает то же число слов: ' + app.el('drawerCurrentMeta').textContent);
    assert(app.el('drawerCurrentMeta').textContent.includes('Сохранено') || app.el('drawerCurrentMeta').textContent.includes('Есть изменения'), 'в панели виден статус сохранения');
    app.stop();
  });

  await check('UI-3', 'статусы сохранения и анализа различимы текстом', async () => {
    const { app, native } = boot({ files: { a1: 'Текст' }, activeId: 'a1' });
    const editor = app.el('editor');
    editor.value = 'Текст с правкой';
    editor.dispatch('input', { inputType: 'insertText' });
    eq(app.eval('articleSaveState'), 'dirty', 'есть изменения');
    assert(app.el('saveStatus').textContent.includes('Есть изменения'), 'статус «Есть изменения»');
    assert(app.el('analysisStateText').textContent.includes('изменён'), 'анализ помечен как устаревший отдельно: ' + app.el('analysisStateText').textContent);
    app.eval('flushArticleAutosave()');
    assert(app.el('saveStatus').textContent.includes('Сохранено'), 'статус «Сохранено»');
    assert(!app.el('saveStatus').textContent.includes('провер'), 'статус сохранения не выдаёт себя за проверку');
    native.state.failWrite = true;
    editor.value = 'Текст с правкой 2';
    editor.dispatch('input', { inputType: 'insertText' });
    app.eval('flushArticleAutosave()');
    assert(app.el('saveStatus').textContent.includes('Не сохранено'), 'статус «Не сохранено»');
    app.stop();
  });

  // ---------------------------------------------------------------- LANG ----
  const repeats = (text, issues) => issues.filter(i => i.title.startsWith('Повтор слова'));
  // Правка применяется так, как её предложит интерфейс: удаляется второе
  // вхождение вместе с разделителем (fixStart), иначе остаётся двойной пробел.
  const applyFix = (text, issue) => {
    const from = Number.isFinite(issue.fixStart) ? issue.fixStart : issue.start;
    const replacement = issue.fixText == null ? '' : issue.fixText;
    return text.slice(0, from) + replacement + text.slice(issue.end);
  };
  const langCases = [
    ['LANG-1', 'Мы мы пишем текст.', 'повтор слова подряд найден, диапазон — второе вхождение', (text, { issues }) => {
      const found = repeats(text, issues);
      eq(found.length, 1, 'ровно один повтор');
      eq(text.slice(found[0].start, found[0].end).toLowerCase(), 'мы', 'выделено второе «мы»');
      eq(applyFix(text, found[0]), 'Мы пишем текст.', 'исправление даёт ожидаемый текст');
    }],
    ['LANG-1b', 'Мы пишем текст.', 'в корректном тексте повтора нет', (text, { issues }) => {
      eq(repeats(text, issues).length, 0, 'нет повторов');
    }],
    ['LANG-2', 'Сначала я я читаю.', 'однобуквенный повтор найден', (text, { issues }) => {
      const found = repeats(text, issues);
      eq(found.length, 1, 'ровно один повтор');
      eq(text.slice(found[0].start, found[0].end), 'я', 'выделено второе «я»');
    }],
    ['LANG-2b', 'Я читаю. Я пишу.', 'разные предложения не склеиваются', (text, { issues }) => {
      eq(repeats(text, issues).length, 0, 'нет повторов через границу предложения');
    }],
    ['LANG-3', 'Я живу в г. Твери.', 'сокращение не делит предложение', (text, { sents }) => {
      eq(sents.length, 1, 'одно предложение: ' + JSON.stringify(sents));
    }],
    ['LANG-3b', 'Я живу в Твери. Пишу статью.', 'две обычные границы — два предложения', (text, { sents }) => {
      eq(sents.length, 2, 'два предложения: ' + JSON.stringify(sents));
    }],
    ['LANG-4', 'Цена 3.14 рубля.', 'десятичное число не делит предложение', (text, { sents, issues }) => {
      eq(sents.length, 1, 'одно предложение: ' + JSON.stringify(sents));
      eq(issues.length, 0, 'нет совета вставить пробел в число');
    }],
    ['LANG-4b', 'В 12:30 вышла версия 1.2.3.', 'время и версия не делят предложение', (text, { sents, issues }) => {
      eq(sents.length, 1, 'одно предложение: ' + JSON.stringify(sents));
      eq(issues.length, 0, 'нет совета про пробел внутри времени/версии');
    }],
    ['LANG-5', '🙂 Мы мы пишем.', 'emoji не сдвигает диапазон', (text, { issues }) => {
      const found = repeats(text, issues);
      eq(found.length, 1, 'повтор найден');
      eq(text.slice(found[0].start, found[0].end).toLowerCase(), 'мы', 'второе «мы» выделено точно');
      eq(applyFix(text, found[0]), '🙂 Мы пишем.', 'исправление не меняет emoji и соседей');
    }],
    ['LANG-5b', 'Первая строка.\r\n\r\n🙂 Мы мы пишем.', 'CRLF перед фразой не ломает позиции', (text, { issues }) => {
      const found = repeats(text, issues);
      eq(found.length, 1, 'повтор найден');
      eq(text.slice(found[0].start, found[0].end).toLowerCase(), 'мы', 'позиция в исходной строке');
      eq(applyFix(text, found[0]), 'Первая строка.\r\n\r\n🙂 Мы пишем.', 'текст исправляется без сдвигов');
    }],
    ['LANG-6', 'Фрагмент кода:\n\n```\nмы мы\n```\n\nА тут мы мы пишем.', 'код не редактируется, текст вне кода — да', (text, { issues }) => {
      const found = repeats(text, issues);
      eq(found.length, 1, 'ровно один повтор вне кода');
      assert(found[0].start > text.indexOf('А тут'), 'повтор найден во второй части');
    }],
    ['LANG-6b', 'См. [мы мы](https://example.org/мы-мы).', 'адрес ссылки не трогаем, подпись читаема', (text, { issues }) => {
      const found = repeats(text, issues);
      eq(found.length, 1, 'повтор в подписи ссылки найден');
      assert(found[0].start < text.indexOf(']('), 'диапазон в подписи, не в URL');
    }],
  ];

  for (const [id, input, title, verify] of langCases) {
    await check(id, title, async () => {
      const { app } = boot({ files: { a1: '' }, activeId: 'a1' });
      app.el('editor').value = input;
      app.eval('analyzeText()');
      const ctx = {
        issues: JSON.parse(app.eval('JSON.stringify(currentAnalysis.issues.filter(i=>i.type==="proof"))')),
        sents: JSON.parse(app.eval('JSON.stringify(sentenceObjects(editor.value).map(s=>s.text))')),
      };
      verify(input, ctx);
      app.stop();
    });
  }

  // ---------------------------------------------------------------- RULE ----
  await check('RULE-1', 'runtime использует упакованный пакет правил, а не вторую базу', async () => {
    const pack = require('../rules/dzen-rules.json');
    const { app } = boot({ files: { a1: '' }, activeId: 'a1' });
    eq(app.eval('activeDzenRules().version'), pack.version, 'версия загруженного пакета');
    eq(app.eval('JSON.stringify(activeDzenRules().categories.map(c=>c.id))'), JSON.stringify(pack.categories.map(c => c.id)), 'категории совпадают с пакетом');
    assert(app.el('dzenRulesStatus').innerHTML.includes(pack.version), 'статус показывает версию пакета');
    app.stop();
  });

  await check('RULE-2', 'длинное тире не обвиняет автора и не блокирует копирование', async () => {
    const { app } = boot({ files: { a1: '' }, activeId: 'a1' });
    app.el('editor').value = 'Автор — редактор.';
    const analysis = JSON.parse(app.eval('JSON.stringify(analyzeText())'));
    eq(analysis.issues.filter(i => i.type === 'dzen').length, 0, 'нет обвинений по правилам Дзена');
    eq(analysis.warningCount, 0, 'тире не меняет техническую готовность');
    const preflight = JSON.parse(app.eval('JSON.stringify(publishPreflight(editor.value))'));
    eq(preflight.errors.length, 0, 'копирование не заблокировано');
    app.stop();
  });

  await check('RULE-3', 'короткий текст: фактическая длина вместо обещаний о ранжировании', async () => {
    const { app } = boot({ files: { a1: '' }, activeId: 'a1' });
    const preflight = JSON.parse(app.eval('JSON.stringify(publishPreflight("# Заголовок\\n\\nКоротко."))'));
    const text = preflight.warnings.join(' ');
    assert(!/ранжир/i.test(text), 'нет утверждения о ранжировании: ' + text);
    assert(/слов/.test(text), 'указана фактическая длина: ' + text);
    app.stop();
  });

  await check('RULE-4', 'отчёт говорит, что именно проверено', async () => {
    const { app } = boot({ files: { a1: '' }, activeId: 'a1' });
    app.el('editor').value = 'Обычный текст без замечаний.';
    const report = app.eval('buildAnalysisReport()');
    assert(/Замечаний не найдено/.test(report), 'отчёт сообщает об отсутствии замечаний');
    assert(/проверен/i.test(report), 'рядом указано, что проверено: ' + report.slice(0, 400));
    assert(!/Признаки ИИ-стиля/.test(report), 'нет устаревшей подписи «Признаки ИИ-стиля»');
    app.stop();
  });

  // --------------------------------------------------------------- report ---
  for (const [id, status, title, error] of results) {
    console.log(`${status} ${id} ${title}${error ? ' — ' + error : ''}`);
  }
  console.log(`\n${results.length - failed}/${results.length} passed${LEGACY ? ' (legacy v1.11.0 bridge)' : ''}`);
  process.exit(failed ? 1 : 0);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
