'use strict';
// R2 behavioural tests: SPELL (stage 6), REVIEW (stage 7), PUB (stage 8).
//
// Тесты гоняют настоящие скрипты редактора из app/src/main/assets/www в Node.
// Нативная орфография подменяется только на границе: фейковый мост принимает
// слова и возвращает ответ, как это делает HunspellSpellingBridge.
//
// Run: node tools/test_spelling_behavior.js

const { createApp, createFakeDocuments } = require('./dom-harness');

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

function createFakeSpelling(options) {
  const opts = options || {};
  const state = {
    status: opts.status || { state: 'ready', initMs: 12, moduleVersion: 'hunspell-test' },
    batches: [],
    suggests: [],
    userWords: new Set(opts.userWords || []),
    cancelled: 0,
  };
  const bridge = {
    status() { return JSON.stringify(state.status); },
    cancel() { state.cancelled++; },
    checkBatch(id, json, limit) { state.batches.push({ id, words: JSON.parse(json), limit }); },
    suggestBatch(id, json, limit) { state.suggests.push({ id, words: JSON.parse(json), limit }); },
    addUserWord(word) { state.userWords.add(String(word)); return true; },
    removeUserWord(word) { state.userWords.delete(String(word)); return true; },
    userWords() { return JSON.stringify(Array.from(state.userWords)); },
    yoLexicon() { return JSON.stringify(['лёс', 'ёлка', 'пошёл', 'ещё']); },
    clearUserWords() { state.userWords.clear(); return true; },
  };
  return { bridge, state };
}

function bootSpell(text, options) {
  const native = createFakeDocuments({ files: { a1: text }, activeId: 'a1' });
  const spelling = createFakeSpelling(options);
  native.spelling = spelling.bridge;
  native.state.publishCalls = [];
  native.publish = {
    copyForPublication(html, plain) { native.state.publishCalls.push({ html, plain }); return true; },
  };
  const app = createApp({ native, quiet: true });
  return { app, native, spelling };
}

function analyze(app) {
  app.eval('analyzeText()');
}

function spellingIssues(app) {
  return app.eval('currentAnalysis.issues.filter(x=>x&&x.type==="spelling")');
}

function lastBatch(spelling) {
  return spelling.state.batches[spelling.state.batches.length - 1];
}

function deliverBatch(app, spelling, misspelled, extra) {
  const batch = lastBatch(spelling);
  assert(batch, 'мост орфографии не получил ни одного пакетного запроса');
  const payload = Object.assign({ state: 'ready', checked: batch.words.length, durationMs: 3, misspelled }, extra || {});
  app.win.onNativeSpellingBatch(batch.id, JSON.stringify(payload));
  return batch;
}

function deliverSuggestions(app, spelling, items, extra) {
  const request = spelling.state.suggests[spelling.state.suggests.length - 1];
  assert(request, 'подсказки не запрошены');
  app.win.onNativeSpellingSuggestions(request.id, JSON.stringify(Object.assign({ state: 'ready', items }, extra || {})));
  return request;
}

async function main() {
  // ---------------------------------------------------------------- SPELL ---
  await check('SPELL-1', 'слова уходят в словарь, замечание привязано к снимку', async () => {
    const { app, spelling } = bootSpell('В этой стотье есть ашипка.');
    analyze(app);
    const batch = lastBatch(spelling);
    assert(batch, 'пакетный запрос не отправлен');
    assert(batch.words.includes('стотье') && batch.words.includes('ашипка'), 'слова статьи не попали в запрос: ' + JSON.stringify(batch.words));
    eq(batch.limit, 5, 'лимит подсказок — пять');
    deliverBatch(app, spelling, [{ word: 'стотье', suggestions: [] }, { word: 'ашипка', suggestions: [] }]);
    const issues = spellingIssues(app);
    eq(issues.length, 2, 'два замечания орфографии');
    const first = issues[0];
    eq(first.documentId, 'a1', 'замечание знает документ');
    assert(first.revision !== undefined && first.revision !== '', 'замечание знает ревизию');
    assert(/^[0-9a-f]{8}:\d+$/.test(first.textHash), 'замечание знает хеш текста: ' + first.textHash);
    eq(first.fragment, 'стотье', 'фрагмент замечания — исходное слово');
    app.stop();
  });

  await check('SPELL-2', 'подсказки приходят отдельно, до пяти, и применяются точечно', async () => {
    const { app, spelling } = bootSpell('В этой стотье есть ашипка.');
    analyze(app);
    deliverBatch(app, spelling, [{ word: 'стотье', suggestions: [] }]);
    const request = deliverSuggestions(app, spelling, [{ word: 'стотье', suggestions: ['статье', 'статьи', 'статью', 'статья', 'статьями', 'лишнее'] }]);
    assert(request.limit === 5, 'у подсказок тот же лимит пять');
    const issue = spellingIssues(app)[0];
    eq(issue.suggestions.length, 5, 'показывается не больше пяти вариантов');
    eq(issue.suggestions[0], 'статье', 'первый вариант — самый вероятный');
    const before = app.el('editor').value;
    const ok = app.eval(`spellFix(${issue.start},${issue.end},${JSON.stringify(issue.fragment)},'статье','spelling.unknown-word')`);
    assert(ok === true, 'замена не применилась');
    eq(app.el('editor').value, before.replace('стотье', 'статье'), 'заменено только выбранное слово');
    app.stop();
  });

  await check('SPELL-3', 'запоздалый ответ не меняет текст и отчёт другой редакции', async () => {
    const { app, spelling } = bootSpell('В этой стотье есть ашипка.');
    analyze(app);
    const batch = lastBatch(spelling);
    // Пользователь правит текст до ответа словаря.
    app.el('editor').value = 'Совсем другой текст без ошибок.';
    app.win.onNativeSpellingBatch(batch.id, JSON.stringify({ state: 'ready', checked: 4, misspelled: [{ word: 'стотье', suggestions: [] }] }));
    eq(spellingIssues(app).length, 0, 'устаревший ответ не добавил замечаний');
    eq(app.el('editor').value, 'Совсем другой текст без ошибок.', 'текст не изменился');
    app.stop();
  });

  await check('SPELL-4', 'правка отклоняется, если фрагмент уже другой', async () => {
    const { app, spelling } = bootSpell('В этой стотье есть ашипка.');
    analyze(app);
    deliverBatch(app, spelling, [{ word: 'стотье', suggestions: [] }]);
    const issue = spellingIssues(app)[0];
    app.el('editor').value = 'В этой статье есть ашипка.';
    const before = app.el('editor').value;
    const ok = app.eval(`spellFix(${issue.start},${issue.end},${JSON.stringify(issue.fragment)},'статье','spelling.unknown-word')`);
    assert(ok === false, 'замена применилась к изменённому тексту');
    eq(app.el('editor').value, before, 'частичной замены нет');
    app.stop();
  });

  await check('SPELL-5', 'код и адреса не отправляются в словарь', async () => {
    const text = 'Текст без ошибок.\n\n```\nстотье ашипка\n```\n\n[ссылка](https://example.org/стотье) и `ашипка`.';
    const { app, spelling } = bootSpell(text);
    analyze(app);
    const batch = lastBatch(spelling);
    assert(batch, 'запрос не отправлен');
    assert(!batch.words.includes('стотье'), 'слово из кода попало в словарь: ' + JSON.stringify(batch.words));
    assert(!batch.words.includes('ашипка'), 'слово из кода/ссылки попало в словарь');
    app.stop();
  });

  await check('SPELL-6', '«Оставить здесь» скрывает вхождение только в этой редакции', async () => {
    const { app, spelling } = bootSpell('В этой стотье есть ашипка.');
    analyze(app);
    deliverBatch(app, spelling, [{ word: 'стотье', suggestions: [] }]);
    const issue = spellingIssues(app)[0];
    app.eval(`spellSkipOccurrence(${issue.start},${issue.end},${JSON.stringify(issue.word)})`);
    eq(spellingIssues(app).length, 0, 'вхождение скрыто');
    // Новая редакция текста: пропуск больше не действует.
    app.el('editor').value = 'В этой стотье есть ашипка и ещё слово.';
    analyze(app);
    deliverBatch(app, spelling, [{ word: 'стотье', suggestions: [] }]);
    eq(spellingIssues(app).length, 1, 'после новой редакции замечание вернулось');
    app.stop();
  });

  await check('SPELL-7', 'личный словарь обратим и отделён от словаря синонимов', async () => {
    const { app, spelling } = bootSpell('В этой стотье есть ашипка.');
    analyze(app);
    deliverBatch(app, spelling, [{ word: 'стотье', suggestions: [] }]);
    const issue = spellingIssues(app)[0];
    const ok = app.eval(`spellAddUserWord(${JSON.stringify(issue.word)})`);
    assert(ok === true, 'слово не добавлено');
    assert(spelling.state.userWords.has('стотье'), 'слово не попало в личный словарь');
    eq(spellingIssues(app).length, 0, 'замечание снято');
    eq(app.eval('spellDictWords().length'), 1, 'личный словарь виден в настройках');
    app.eval('spellDictRemove("стотье")');
    assert(!spelling.state.userWords.has('стотье'), 'слово не удалено из личного словаря');
    app.stop();
  });

  await check('SPELL-8', 'импорт личного словаря ограничен и не ломает формат', async () => {
    const { app, spelling } = bootSpell('Текст.');
    const okJson = app.eval(`spellDictParseImport(JSON.stringify({format:'dzen-text-spelling-dictionary',version:1,words:['Ёлка','ёлка','МЧС-1','ok']}))`);
    eq(okJson.ok, true, 'валидный файл принят');
    eq(okJson.words.length, 1, 'дубликаты и недопустимые слова отброшены: ' + JSON.stringify(okJson.words));
    const badVersion = app.eval(`spellDictParseImport(JSON.stringify({format:'dzen-text-spelling-dictionary',version:9,words:['ёлка']}))`);
    eq(badVersion.ok, false, 'файл новой версии отклонён');
    const plain = app.eval(`spellDictParseImport('ёлка\\nберёза\\nберёза')`);
    eq(plain.words.length, 2, 'текстовый список разобран без дубликатов');
    app.eval(`spellDictApplyImport('ёлка\\nберёза', 'test.txt')`);
    eq(spelling.state.userWords.size, 2, 'слова загружены в личный словарь');
    const exported = app.eval('JSON.parse(spellDictExportText())');
    eq(exported.format, 'dzen-text-spelling-dictionary', 'формат выгрузки версионирован');
    eq(exported.words.length, 2, 'выгружены все слова');
    app.stop();
  });

  await check('SPELL-9', 'недоступный словарь не выдаётся за проверенный текст', async () => {
    const { app } = bootSpell('В этой стотье есть ашипка.', { status: { state: 'unavailable', error: 'нет словаря' } });
    analyze(app);
    const text = app.eval('spellStatusText()');
    assert(/недоступн/i.test(text), 'состояние не сообщает о недоступности: ' + text);
    assert(/не проверял/i.test(text), 'нет честной оговорки, что слова не проверялись: ' + text);
    eq(spellingIssues(app).length, 0, 'ложных замечаний нет');
    app.stop();
  });

  await check('SPELL-10', 'обычный режим не трогает «е», строгий рекомендует «ё» по лексикону', async () => {
    const { app, spelling } = bootSpell('Мы пошли в лес.');
    analyze(app);
    deliverBatch(app, spelling, []);
    eq(spellingIssues(app).length, 0, 'в обычном режиме замечаний нет');
    app.eval("settings.spellYoMode='strict';analyzeText()");
    deliverBatch(app, spelling, []);
    const issues = spellingIssues(app);
    eq(issues.length, 1, 'строгий режим показывает рекомендацию: ' + JSON.stringify(issues.map(i => i.word)));
    eq(issues[0].ruleId, 'spelling.yo', 'правило «ё» отдельное');
    eq(issues[0].kind, 'recommendation', 'это рекомендация, а не ошибка');
    eq(issues[0].suggestions[0], 'лёс', 'предложена форма с «ё»');
    app.stop();
  });

  await check('SPELL-11', 'частичный результат и лимит показаны честно', async () => {
    const { app, spelling } = bootSpell('В этой стотье есть ашипка.');
    analyze(app);
    deliverBatch(app, spelling, [{ word: 'стотье', suggestions: [] }], { checked: 12 });
    app.win.onNativeSpellingBatch(lastBatch(spelling).id, JSON.stringify({ state: 'error', error: 'превышен лимит' }));
    const text = app.eval('spellStatusText()');
    assert(/ошибка словаря/i.test(text), 'ошибка словаря не показана: ' + text);
    app.stop();
  });

  // ----------------------------------------------------------------- REVIEW --
  await check('REVIEW-1', 'отчёт делится по действию автора', async () => {
    const { app } = bootSpell('# Заголовок\n\nКороткий текст с числом 40%.');
    analyze(app);
    const groups = app.eval('reviewGroups()');
    const ids = groups.map(g => g.id);
    eq(ids.join(','), 'fix,read,check', 'три группы в порядке действий');
    app.stop();
  });

  await check('REVIEW-2', 'число и обещание становятся вопросом автору, а не приговором', async () => {
    const text = 'По данным заметки, рост составил 40%. Это работает всегда.';
    const { app } = bootSpell(text);
    analyze(app);
    const manual = app.eval('currentAnalysis.issues.filter(x=>x.type==="manual")');
    assert(manual.length >= 1, 'ручная проверка не создана');
    const percent = manual.find(x => /40/.test(x.fragment || ''));
    assert(percent, 'число не отмечено для проверки: ' + JSON.stringify(manual.map(x => x.fragment)));
    assert(/баз|источник|сравн/i.test(percent.detail || percent.title), 'нет вопроса о базе сравнения и источнике: ' + (percent.detail || percent.title));
    assert(!/ложн|неверн|ошибк/i.test(percent.title || ''), 'число не объявлено ложным');
    app.stop();
  });

  await check('REVIEW-3', 'отметка «проверил» живёт в статье и гаснет при изменении фрагмента', async () => {
    const text = 'По данным заметки, рост составил 40%.';
    const { app } = bootSpell(text);
    analyze(app);
    const item = app.eval('currentAnalysis.issues.filter(x=>x.type==="manual")[0]');
    assert(item, 'ручной пункт не найден');
    const ok = app.eval(`reviewMarkChecked(${item.start},${item.end},${JSON.stringify(item.fragment)})`);
    assert(ok === true, 'отметка не сохранена');
    app.eval('renderAnalysis()');
    const state = app.eval(`reviewMarkState(${item.start},${item.end},${JSON.stringify(item.fragment)})`);
    eq(state, 'checked', 'отметка применена к этому фрагменту');
    app.el('editor').value = text.replace('40%', '45%');
    analyze(app);
    const fresh = app.eval('currentAnalysis.issues.filter(x=>x.type==="manual")[0]');
    assert(fresh, 'после изменения числа пункт снова требует проверки');
    eq(app.eval(`reviewMarkState(${fresh.start},${fresh.end},${JSON.stringify(fresh.fragment)})`), 'unchecked', 'старая отметка не переехала на новый фрагмент');
    app.stop();
  });

  await check('REVIEW-4', 'видимые состояния не смешивают «не найдено» и «не проверено»', async () => {
    const { app } = bootSpell('Нормальный текст без замечаний.');
    analyze(app);
    const summary = app.eval('reviewSummaryText()');
    assert(/проверено/i.test(summary), 'нет перечня проверенного: ' + summary);
    assert(/не проверено/i.test(summary), 'нет перечня непроверенного: ' + summary);
    app.stop();
  });

  // -------------------------------------------------------------------- PUB --
  await check('PUB-1', 'подготовка публикации показывает заголовок, тело и преобразования', async () => {
    const text = '# Мой заголовок\n\nАбзац с **жирным**.\n\n#### Мелкий подзаголовок\n\n---\n\nКонец.';
    const { app } = bootSpell(text);
    const plan = app.eval('publishPlan()');
    eq(plan.title, 'Мой заголовок', 'заголовок выделен отдельным полем');
    assert(!/^# Мой заголовок/.test(plan.plain), 'заголовок не дублируется в теле');
    assert(plan.transformations.length >= 2, 'преобразования перечислены: ' + JSON.stringify(plan.transformations));
    assert(plan.transformations.some(t => /H4/i.test(t)), 'преобразование H4 показано');
    assert(plan.transformations.some(t => /разделител/i.test(t)), 'удаление разделителя показано');
    app.stop();
  });

  await check('PUB-2', 'копирование использует тот же результат, что показан', async () => {
    const text = '# Заголовок\n\nТело статьи.';
    const { app, native } = bootSpell(text);
    const plan = app.eval('publishPlan()');
    app.eval('copyPublishPlan("body")');
    const copied = native.state.publishCalls || [];
    assert(copied.length === 1, 'копирование не вызвано');
    eq(copied[0].plain.trim(), plan.plain.trim(), 'скопировано ровно то, что показано');
    assert(!/^#/.test(copied[0].plain), 'в буфер не попал сырой Markdown');
    app.stop();
  });

  await check('PUB-3', 'пустое тело не копируется как готовая статья', async () => {
    const { app } = bootSpell('# Только заголовок');
    const plan = app.eval('publishPlan()');
    eq(plan.title, 'Только заголовок', 'заголовок найден');
    eq(plan.bodyEmpty, true, 'пустое тело помечено');
    const blocked = app.eval('publishCopyBlocked("body")');
    eq(blocked, true, 'копирование тела блокируется');
    app.stop();
  });

  await check('PUB-4', 'второй H1 в теле показан, а не удалён молча', async () => {
    const text = '# Первый\n\nТекст.\n\n# Второй\n\nЕщё текст.';
    const { app } = bootSpell(text);
    const plan = app.eval('publishPlan()');
    assert(plan.warnings.some(w => /H1/i.test(w)), 'нет предупреждения о втором H1: ' + JSON.stringify(plan.warnings));
    app.stop();
  });

  await check('SPELL-13', 'ошибка в части дефисного слова не теряется', async () => {
    const { app, spelling } = bootSpell('Пришёл кто-нибуть из редакции.');
    analyze(app);
    const batch = lastBatch(spelling);
    assert(batch.words.includes('нибуть'), 'часть дефисного слова не отправлена в словарь: ' + JSON.stringify(batch.words));
    deliverBatch(app, spelling, [{ word: 'нибуть', suggestions: ['нибудь'] }]);
    const issues = spellingIssues(app).filter(i => i.ruleId === 'spelling.hyphenated-part');
    eq(issues.length, 1, 'замечание по части слова создано');
    eq(issues[0].fragment, 'кто-нибуть', 'замечание относится ко всему слову');
    eq(issues[0].kind, 'recommendation', 'это рекомендация, а не приговор');
    eq(issues[0].suggestions[0], 'кто-нибудь', 'предложено исправленное слово');
    app.stop();
  });

  await check('SPELL-12', 'встроенный список слов корректен и не дублируется', async () => {
    const fs = require('fs');
    const path = require('path');
    const file = path.join(__dirname, '..', 'app/src/main/assets/hunspell/extra-words.txt');
    assert(fs.existsSync(file), 'нет встроенного списка слов');
    const lines = fs.readFileSync(file, 'utf8').split('\n').map(l => l.trim()).filter(Boolean);
    const words = lines.filter(l => !l.startsWith('#'));
    assert(words.length > 500, 'список подозрительно короткий: ' + words.length);
    const seen = new Set();
    const duplicates = [];
    for (const word of words) {
      if (seen.has(word)) duplicates.push(word);
      seen.add(word);
      assert(/^[а-яё][а-яё'’\-]*$/.test(word), 'недопустимая строка в списке: ' + word);
    }
    eq(duplicates.length, 0, 'дубликаты в списке: ' + duplicates.slice(0, 5).join(', '));
  });

  // ---------------------------------------------------------------- ARCHIVE --
  await check('ARCH-1', 'архив собирает статьи, версии, идеи и слова с контрольными суммами', async () => {
    const { app, native, spelling } = bootSpell('# Статья\n\nТекст статьи.');
    native.documents.saveVersion('a1', 'Ручная версия', '# Статья\n\nСтарый текст.');
    spelling.state.userWords.add('ёлка');
    app.localStorage.setItem('dzenQuickIdeasV1', JSON.stringify([{ text: 'Идея про VPN' }]));
    const archive = app.eval('archiveBuild()');
    eq(archive.format, 'dzen-text-library-archive', 'формат архива');
    eq(archive.version, 1, 'версия формата');
    eq(archive.library.articles.length, 1, 'статья в архиве');
    assert(archive.library.articles[0].versions.length >= 1, 'версии в архиве');
    eq(archive.library.ideas.length, 1, 'идея в архиве');
    eq(archive.library.spellingDictionary.length, 1, 'личный словарь в архиве');
    const json = JSON.stringify(archive);
    const checked = app.eval(`archiveValidate(${JSON.stringify(json)})`);
    eq(checked.ok, true, 'собственный архив проходит проверку');
    app.stop();
  });

  await check('ARCH-2', 'повреждённый архив не меняет библиотеку', async () => {
    const { app, native } = bootSpell('# Статья\n\nТекст.');
    const archive = app.eval('archiveBuild()');
    archive.library.articles[0].text = 'Подменённый текст';
    const broken = app.eval(`archiveValidate(${JSON.stringify(JSON.stringify(archive))})`);
    eq(broken.ok, false, 'несовпадение контрольной суммы замечено');
    assert(/поврежд/i.test(broken.error), 'ошибка объясняет повреждение: ' + broken.error);
    const junk = app.eval('archiveValidate("не архив")');
    eq(junk.ok, false, 'посторонний файл отклонён');
    eq(native.state.files.size, 1, 'библиотека не изменилась');
    app.stop();
  });

  await check('ARCH-3', 'импорт добавляет копии и не перезаписывает существующее', async () => {
    const { app, native } = bootSpell('# Статья\n\nТекст.');
    const archive = app.eval('archiveBuild()');
    const before = native.state.files.get('a1').text;
    const result = await app.eval(`archiveApply(${JSON.stringify(archive)})`);
    assert(result.ok, 'импорт не выполнен');
    eq(result.createdArticles, 1, 'создана копия статьи');
    eq(native.state.files.size, 2, 'в библиотеке две статьи');
    eq(native.state.files.get('a1').text, before, 'существующая статья не перезаписана');
    const info = app.eval(`archivePreflight(${JSON.stringify(archive)})`);
    eq(info.conflicts.length, 1, 'конфликт по id показан');
    app.stop();
  });

  // -------------------------------------------------------------------- PERF --
  await check('PERF-1', 'очень большой текст не проверяется автоматически на каждое нажатие', async () => {
    const big = '# Заголовок\n\n' + 'Слово '.repeat(30000);
    const { app } = bootSpell(big);
    app.eval('markAnalysisStale();analysisDeferredForSize=true;updateCurrentArticleUi()');
    const label = app.eval('analysisStateLabel()');
    assert(/большой текст/i.test(label), 'состояние подсказывает ручную проверку: ' + label);
    app.stop();
  });

  // ------------------------------------------------------------------ report --
  const width = results.reduce((max, row) => Math.max(max, row[0].length), 0);
  for (const [id, status, title, error] of results) {
    console.log(`${status} ${id.padEnd(width)} ${title}${error ? '\n     → ' + error : ''}`);
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
