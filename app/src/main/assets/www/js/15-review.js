// Экран «Перед публикацией»: отчёт по действию автора.
//
// Три группы — «Исправить», «Перечитать», «Проверить самому» — отвечают на
// вопрос «что мне сделать», а не «сколько у меня проблем». Стилистика не
// блокирует публикацию; числа и обещания не объявляются ложными, а становятся
// вопросом автору. Отметка «проверил» хранится в контексте статьи и фрагмента и
// гаснет, когда связанный текст изменился.

const REVIEW_MARKS_KEY = 'reviewManualMarksV1';

const REVIEW_GROUP_TYPES = {
  fix: ['spelling', 'proof', 'markdown'],
  read: ['sentence', 'paragraph', 'frequent', 'nearby', 'phrase', 'opening', 'aiStyle', 'structure', 'heading', 'headingStructure'],
  check: ['dzen', 'risk', 'manual'],
};

function reviewGroups() {
  return [{ id: 'fix', name: 'Исправить' }, { id: 'read', name: 'Перечитать' }, { id: 'check', name: 'Проверить самому' }];
}

function reviewGroupTypes(id) {
  return REVIEW_GROUP_TYPES[id] || [];
}

function reviewGroupOf(type) {
  for (const group of reviewGroups()) {
    if (reviewGroupTypes(group.id).indexOf(type) >= 0) return group.id;
  }
  return 'read';
}

// --- Ручные проверки: числа, обещания, источники ---------------------------

const REVIEW_PROMISE_WORDS = ['всегда', 'никогда', 'гарантированно', 'гарантируем', 'навсегда', 'на 100%', 'стопроцентно', 'без исключений', 'абсолютно все'];

function reviewContextHash(src, start, end) {
  const text = String(src || '');
  const from = Math.max(0, start - 40);
  const to = Math.min(text.length, end + 40);
  return docTextHash(text.slice(from, to));
}

function reviewManualCandidates(src, model) {
  const text = String(src == null ? '' : src);
  const out = [];
  const ranges = model || docModel(text);
  for (const span of docAnalysisSpans(text, ranges)) {
    const slice = text.slice(span.start, span.end);
    // Проценты, доли и «в N раз»: автор должен назвать базу сравнения и источник.
    const numberRe = /(\d+(?:[.,]\d+)?)\s*(%|процент(?:а|ов)?|раз[а]?)/gi;
    let m;
    while ((m = numberRe.exec(slice))) {
      const start = span.start + m.index;
      const end = start + m[0].length;
      const quote = text.slice(Math.max(span.start, start - 30), Math.min(span.end, end + 30)).trim();
      out.push({
        type: 'manual',
        category: 'manual',
        kind: 'question',
        severity: 'info',
        ruleId: 'review.number-basis',
        title: 'Проверьте число: «' + m[0] + '»',
        detail: 'От какой базы и за какой период? Укажите источник — приложение не проверяет факты.',
        start, end,
        fragment: m[0],
        quote,
      });
    }
    const lower = slice.toLocaleLowerCase('ru-RU');
    for (const word of REVIEW_PROMISE_WORDS) {
      let from = 0;
      while (true) {
        const index = lower.indexOf(word, from);
        if (index < 0) break;
        from = index + word.length;
        const start = span.start + index;
        const end = start + word.length;
        out.push({
          type: 'manual',
          category: 'manual',
          kind: 'question',
          severity: 'info',
          ruleId: 'review.promise',
          title: 'Проверьте обещание: «' + text.slice(start, end) + '»',
          detail: 'Что именно гарантировано и при каких условиях? Обещание не объявляется ложным — решает автор.',
          start, end,
          fragment: text.slice(start, end),
          quote: text.slice(Math.max(span.start, start - 30), Math.min(span.end, end + 30)).trim(),
        });
      }
    }
  }
  return out;
}

// --- Отметки «автор проверил» ---------------------------------------------

function reviewLoadMarks() {
  try {
    const parsed = JSON.parse(localStorage.getItem(REVIEW_MARKS_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

function reviewSaveMarks(map) {
  try {
    localStorage.setItem(REVIEW_MARKS_KEY, JSON.stringify(map));
    return true;
  } catch (e) {
    return false;
  }
}

function reviewArticleMarks() {
  const map = reviewLoadMarks();
  const id = (typeof activeArticleId !== 'undefined' && activeArticleId) ? String(activeArticleId) : 'local-draft';
  return map[id] && typeof map[id] === 'object' ? map[id] : {};
}

function reviewMarkKey(start, end, fragment) {
  return [Number(start), Number(end), String(fragment || '')].join('|');
}

// Отметка действительна только для того же фрагмента в том же окружении.
// Изменение связанного текста возвращает пункт на проверку.
function reviewMarkState(start, end, fragment) {
  const marks = reviewArticleMarks();
  const mark = marks[reviewMarkKey(start, end, fragment)];
  if (!mark) return 'unchecked';
  const src = String(editor && editor.value || '');
  const context = reviewContextHash(src, Number(start), Number(end));
  return mark.context === context ? 'checked' : 'unchecked';
}

function reviewMarkChecked(start, end, fragment) {
  const map = reviewLoadMarks();
  const id = (typeof activeArticleId !== 'undefined' && activeArticleId) ? String(activeArticleId) : 'local-draft';
  const article = map[id] && typeof map[id] === 'object' ? map[id] : {};
  article[reviewMarkKey(start, end, fragment)] = {
    fragment: String(fragment || ''),
    context: reviewContextHash(String(editor && editor.value || ''), Number(start), Number(end)),
    checkedAt: Date.now(),
  };
  map[id] = article;
  if (!reviewSaveMarks(map)) { toast('Не удалось сохранить отметку'); return false; }
  if (currentAnalysis && Array.isArray(currentAnalysis.issues)) {
    const issue = currentAnalysis.issues.find(x => x && x.type === 'manual' && Number(x.start) === Number(start) && Number(x.end) === Number(end));
    if (issue) issue.checked = true;
  }
  if (typeof renderAnalysis === 'function') renderAnalysis();
  toast('Отмечено: автор проверил. Это не подтверждение приложением.');
  return true;
}

function reviewClearMark(start, end, fragment) {
  const map = reviewLoadMarks();
  const id = (typeof activeArticleId !== 'undefined' && activeArticleId) ? String(activeArticleId) : 'local-draft';
  if (map[id] && map[id][reviewMarkKey(start, end, fragment)]) {
    delete map[id][reviewMarkKey(start, end, fragment)];
    reviewSaveMarks(map);
  }
  if (currentAnalysis && Array.isArray(currentAnalysis.issues)) {
    const issue = currentAnalysis.issues.find(x => x && x.type === 'manual' && Number(x.start) === Number(start) && Number(x.end) === Number(end));
    if (issue) issue.checked = false;
  }
  if (typeof renderAnalysis === 'function') renderAnalysis();
  return true;
}

// --- Скрытие пункта «Перечитать» в этой редакции ---------------------------

let reviewHidden = new Set();

function reviewHideIssue(start, end) {
  const snapshot = currentDocumentSnapshot();
  reviewHidden.add([snapshot.documentId, snapshot.textHash, Number(start), Number(end)].join('|'));
  if (currentAnalysis && Array.isArray(currentAnalysis.issues)) {
    currentAnalysis.issues = currentAnalysis.issues.filter(x => !(x && Number(x.start) === Number(start) && Number(x.end) === Number(end)));
  }
  if (typeof renderAnalysis === 'function') renderAnalysis();
  toast('Оставлено как есть: в этой редакции пункт скрыт');
}

function reviewIsHidden(start, end) {
  const snapshot = currentDocumentSnapshot();
  return reviewHidden.has([snapshot.documentId, snapshot.textHash, Number(start), Number(end)].join('|'));
}

// --- Озвучка выбранного абзаца --------------------------------------------

function reviewParagraphText(start) {
  const src = String(editor && editor.value || '');
  let from = src.lastIndexOf('\n\n', Math.max(0, Number(start) - 1));
  from = from < 0 ? 0 : from + 2;
  let to = src.indexOf('\n\n', Number(start));
  to = to < 0 ? src.length : to;
  return src.slice(from, to).replace(/^#+\s*/gm, '').replace(/[*_`>]/g, '').trim();
}

function reviewSpeakParagraph(start) {
  const text = reviewParagraphText(start);
  if (!text) { toast('Абзац пуст'); return false; }
  if (window.AndroidTTS && typeof window.AndroidTTS.speak === 'function') {
    try { window.AndroidTTS.speak(text, Number(settings && settings.tts) || 1); return true; } catch (e) { }
  }
  if (typeof speechSynthesis !== 'undefined' && speechSynthesis && typeof SpeechSynthesisUtterance !== 'undefined') {
    try {
      speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'ru-RU';
      speechSynthesis.speak(utterance);
      return true;
    } catch (e) { }
  }
  toast('Озвучка недоступна. Абзац выделен в тексте — прочитайте его здесь.');
  if (typeof jumpTo === 'function') jumpTo(Number(start), Number(start));
  return false;
}

// --- Разметка -------------------------------------------------------------

function reviewJsArg(value) {
  return JSON.stringify(String(value == null ? '' : value)).replace(/'/g, '\\u0027').replace(/</g, '\\u003c');
}

function reviewManualHtml(issue) {
  const start = Number(issue.start);
  const end = Number(issue.end);
  const fragment = String(issue.fragment || '');
  const state = reviewMarkState(start, end, fragment);
  const actions = state === 'checked'
    ? '<button class="nativeBtn" type="button" onclick=\'event.stopPropagation();reviewClearMark(' + start + ',' + end + ',' + reviewJsArg(fragment) + ')\'>Снять отметку</button>'
    : '<button class="nativeBtn" type="button" onclick=\'event.stopPropagation();reviewMarkChecked(' + start + ',' + end + ',' + reviewJsArg(fragment) + ')\'>Я проверил</button>';
  return '<div class="reviewCard">' +
    '<button class="analysisRow jump" type="button" onclick="jumpTo(' + start + ',' + end + ')">' +
    '<span class="warn">' + escapeHtml(issue.title) + '</span>' +
    '<span class="meta">' + escapeHtml(issue.detail || '') + ' · ' + (state === 'checked' ? 'отмечено автором' : 'проверьте сами') + ' · нажмите для перехода</span>' +
    '</button>' +
    (issue.quote ? '<div class="reviewQuote">' + escapeHtml(issue.quote) + '</div>' : '') +
    '<div class="settingActions">' + actions + '</div></div>';
}

function reviewReadHtml(issue) {
  const start = Number(issue.start);
  const end = Number(issue.end);
  return '<div class="reviewCard">' +
    '<button class="analysisRow jump" type="button" onclick="jumpTo(' + start + ',' + end + ')">' +
    '<span class="warn">' + escapeHtml(issue.title) + '</span>' +
    '<span class="meta">' + escapeHtml(issue.detail || '') + ' · не блокирует публикацию · нажмите для перехода</span>' +
    '</button>' +
    '<div class="settingActions">' +
    '<button class="nativeBtn" type="button" onclick=\'event.stopPropagation();jumpTo(' + start + ',' + end + ')\'>Перейти</button>' +
    '<button class="nativeBtn" type="button" onclick=\'event.stopPropagation();reviewSpeakParagraph(' + start + ')\'>Прослушать абзац</button>' +
    '<button class="nativeBtn" type="button" onclick=\'event.stopPropagation();reviewHideIssue(' + start + ',' + end + ')\'>Оставить</button>' +
    '</div></div>';
}

// Текст состояния отчёта: что проверено, что нет и почему.
function reviewSummaryText() {
  const parts = [];
  parts.push(typeof analysisCoverageText === 'function' ? analysisCoverageText() : '');
  if (typeof spellStatusText === 'function') parts.push(spellStatusText());
  const state = typeof analysisUiState !== 'undefined' ? analysisUiState : 'stale';
  if (state === 'stale') parts.push('Показан результат предыдущей редакции: текст изменён после проверки.');
  if (state === 'incomplete') parts.push('Проверка не завершена: часть замечаний может отсутствовать.');
  return parts.filter(Boolean).join(' ');
}
