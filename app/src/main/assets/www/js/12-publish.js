// Publication preflight.
//
// The whole point of this app is that the pasted result is accepted by the Dzen
// editor. Copying therefore runs a preflight: the rendered HTML is normalised
// into the subset Dzen can represent, and anything the author should know is
// reported before the text leaves the app. Errors block the copy instead of
// failing silently with a toast.

const PUBLISH_MAX_HEADING = 3;

// The Dzen editor offers controls for H1-H3, bold, italic, links, quotes and
// lists. Deeper headings, strikethrough, inline code and horizontal rules have
// no control, so pasting them produces unpredictable results. Keep the words,
// drop the markup.
function sanitizePublishHtml(html) {
  let out = String(html == null ? '' : html);
  out = out.replace(/<h([4-6])(\s[^>]*)?>([\s\S]*?)<\/h\1>/gi, '<h3>$3</h3>');
  out = out.replace(/<(del|s|strike)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi, '$3');
  out = out.replace(/<code(\s[^>]*)?>([\s\S]*?)<\/code>/gi, '$2');
  out = out.replace(/<hr(\s[^>]*)?>/gi, '');
  return out;
}

function stripHtmlTags(html) {
  return String(html == null ? '' : html)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

// A Dzen article has one title in its own form field, so the "# " line is the
// title and everything after it is the body. Articles written without such a
// line simply have no title.
function publishTitleFrom(markdown) {
  const lines = String(markdown == null ? '' : markdown).split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^#\s+(.*)$/);
    return m ? stripHtmlTags(m[1]) : '';
  }
  return '';
}

function publishHeadings(html) {
  const out = [];
  const re = /<h([1-6])(?:\s[^>]*)?>([\s\S]*?)<\/h\1>/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const text = stripHtmlTags(m[2]);
    if (text) out.push({ level: Number(m[1]), text });
  }
  return out;
}

/**
 * Runs the preflight and returns {errors, warnings, html, plain}.
 * errors   - block publication; the Dzen editor could not represent the article
 * warnings - the author may still publish, but should look first
 */
function publishPreflight(markdown) {
  const src = String(markdown == null ? '' : markdown);
  const html = sanitizePublishHtml(buildPublishHtml(src));
  const plain = buildPublishPlain(html);
  const errors = [];
  const warnings = [];

  if (!html) errors.push('Статья пустая: нечего публиковать.');

  const title = publishTitleFrom(src);
  if (!title) {
    warnings.push('Нет строки «# Заголовок». В Дзене заголовок — отдельное поле, добавьте его первой строкой.');
  } else if (title.length > 200) {
    warnings.push('Заголовок очень длинный (' + title.length + ' символов). Проверьте, как он выглядит в Дзене.');
  }

  // H1 inside the body renders as a second title next to the form field.
  const extraTitles = publishHeadings(html).filter(h => h.level === 1);
  if (extraTitles.length) {
    errors.push('В теле статьи остался заголовок «# …»: в Дзене заголовок задаётся отдельным полем, а не в тексте.');
  }

  const plainWords = plain.trim() ? plain.trim().split(/\s+/).filter(Boolean).length : 0;
  if (html && plainWords < 30) {
    warnings.push('В теле ' + plainWords + ' слов. Проверьте, что перенос в Дзен полный: заголовок и все абзацы на месте.');
  }

  // Markup with no Dzen control. The text survives sanitisation, so these are
  // advisory rather than blocking.
  if (/^#{4,6}\s/m.test(src)) {
    warnings.push('Заголовки H4–H6 понижены до H3: в Дзене глубже трёх уровней нет.');
  }
  if (/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/m.test(src)) {
    warnings.push('Разделители «---» убраны из публикации: в Дзене для этого есть отдельный элемент.');
  }
  if (/~~[^~]+~~/.test(src)) {
    warnings.push('Зачёркнутый текст публикуется обычным текстом: в Дзене зачёркивания нет.');
  }

  return { errors, warnings, html, plain };
}
// --- Подготовка публикации R2 ----------------------------------------------
//
// Один результат используется предпросмотром экспорта, предупреждениями и
// записью буфера. Это не авторский предпросмотр исходного Markdown: здесь
// показано то, что реально уйдёт в Дзен.

function publishEscapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Заголовок статьи — первая непустая строка «# Заголовок»; она становится
// отдельным полем Дзена и не дублируется в теле. Если H1 нет, заголовок пуст:
// выдумывать его из первой строки нельзя.
function publishSplitTitle(markdown) {
  const src = String(markdown == null ? '' : markdown).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const h1 = trimmed.match(/^#\s+(.+)$/);
    if (!h1) return { title: '', titleLine: -1, titleMode: 'none', body: src };
    const bodyLines = lines.slice();
    bodyLines.splice(i, 1);
    while (bodyLines.length && !bodyLines[0].trim()) bodyLines.shift();
    return { title: h1[1].trim(), titleLine: i, titleMode: 'h1', body: bodyLines.join('\n') };
  }
  return { title: '', titleLine: -1, titleMode: 'none', body: src };
}

// Фактические преобразования при переносе. Показываются до копирования.
function publishTransformations(bodyMarkdown) {
  const src = String(bodyMarkdown == null ? '' : bodyMarkdown);
  const out = [];
  if (/^#{4,6}\s/m.test(src)) out.push('Заголовки H4–H6 → H3: в Дзене глубже трёх уровней нет.');
  if (/~~[^~\n]+~~/.test(src)) out.push('Зачёркивание снято: в Дзене такого оформления нет.');
  if (/(^|[^`])`[^`\n]+`/.test(src)) out.push('Оформление кода снято: останется обычный текст.');
  if (/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/m.test(src)) out.push('Разделители «---» удалены: в Дзене для этого есть отдельный элемент.');
  if (/!\[[^\]\n]*\]\([^)\n]+\)/.test(src)) out.push('Картинки Markdown не переносятся: вставьте их в Дзене вручную.');
  return out;
}

function publishPlan(markdown) {
  const src = markdown == null ? String(editor && editor.value || '') : String(markdown);
  const pre = publishPreflight(src);
  const parts = publishSplitTitle(src);
  const bodyHtml = sanitizePublishHtml(buildPublishHtml(parts.body));
  const bodyPlain = buildPublishPlain(bodyHtml);
  const titleHtml = parts.title ? '<h1>' + publishEscapeHtml(parts.title) + '</h1>' : '';
  const extraH1 = [];
  const bodyLines = parts.body.split('\n');
  let offset = 0;
  for (const line of bodyLines) {
    if (/^#\s+\S/.test(line.trim())) extraH1.push({ start: offset, text: line.trim().replace(/^#\s+/, '') });
    offset += line.length + 1;
  }
  const warnings = pre.warnings.slice();
  if (extraH1.length) {
    warnings.push('В теле есть ещё заголовок H1 («# …»): в Дзене он станет вторым заголовком. Проверьте место: «' + extraH1[0].text + '».');
  }
  return {
    title: parts.title,
    titleMode: parts.titleMode,
    titleHtml,
    bodyHtml,
    plain: bodyPlain,
    bodyEmpty: !bodyPlain.trim(),
    html: pre.html,
    fullPlain: pre.plain,
    errors: pre.errors,
    warnings,
    transformations: publishTransformations(parts.body),
    extraH1,
    words: bodyPlain.trim() ? bodyPlain.trim().split(/\s+/).filter(Boolean).length : 0,
  };
}

// Что именно блокирует действие. Блокируется только то, что нельзя выполнить
// корректно; советы автора копирование не блокируют.
function publishCopyBlocked(mode) {
  const plan = publishPlan();
  if (mode === 'title') return !plan.title;
  if (mode === 'body') return plan.bodyEmpty || !plan.bodyHtml.trim();
  return !plan.html || !plan.title;
}

function publishCopyPayload(mode) {
  const plan = publishPlan();
  if (mode === 'title') return { html: plan.titleHtml, plain: plan.title };
  if (mode === 'body') return { html: plan.bodyHtml, plain: plan.plain };
  const html = (plan.titleHtml ? plan.titleHtml + '\n' : '') + plan.bodyHtml;
  const plain = (plan.title ? plan.title + (plan.plain ? '\n\n' : '') : '') + plan.plain;
  return { html, plain, singleText: true };
}

function copyPublishPlan(mode) {
  const plan = publishPlan();
  if (publishCopyBlocked(mode)) {
    toast(mode === 'title' ? 'Заголовок не найден — добавьте строку «# Заголовок»' : 'Тело пустое: копировать нечего');
    return false;
  }
  const payload = publishCopyPayload(mode);
  if (window.AndroidPublish && typeof window.AndroidPublish.copyForPublication === 'function') {
    let ok = false;
    try { ok = !!window.AndroidPublish.copyForPublication(payload.html, payload.plain); } catch (e) { ok = false; }
    if (ok) { toast(mode === 'title' ? 'Заголовок скопирован' : mode === 'body' ? 'Текст статьи скопирован' : 'Скопировано одним текстом: заголовок один раз'); return true; }
    toast('Не удалось записать буфер обмена — текст не изменён');
    return false;
  }
  copyPayloadToWebClipboard(payload);
  return true;
}

// Предпросмотр экспорта: заголовок отдельно, тело отдельно, преобразования
// списком. Это то, что уйдёт в Дзен, а не исходный Markdown.
function renderPublishSheet() {
  const box = document.getElementById('publishPlanBody');
  if (box) box.innerHTML = publishPlanHtml();
}

function openPublishSheet() {
  renderPublishSheet();
  const backdrop = document.getElementById('publishBackdrop');
  if (backdrop) backdrop.classList.add('open');
  const sheet = backdrop && backdrop.querySelector('.publishSheet');
  if (sheet) {
    const close = sheet.querySelector('.sheetClose');
    if (close && typeof close.focus === 'function') close.focus();
  }
  if (typeof closeSideDrawer === 'function') closeSideDrawer();
}

function closePublishSheet() {
  const backdrop = document.getElementById('publishBackdrop');
  if (backdrop) backdrop.classList.remove('open');
  if (typeof handleNativeBack === 'function') { /* закрытие не блокирует Back */ }
}

function publishBackdropClick(event) {
  if (event && event.target && event.target.id === 'publishBackdrop') closePublishSheet();
}

function publishPlanHtml() {
  const plan = publishPlan();
  const esc = publishEscapeHtml;
  let html = '<div class="publishPlan">';
  html += '<div class="publishField"><div class="publishFieldLabel">Заголовок</div>' + (plan.title ? '<div class="publishTitleValue">' + esc(plan.title) + '</div>' : '<div class="publishWarnText">Заголовка нет: в Дзене он задаётся отдельным полем.</div>') + '</div>';
  const bodyStart = plan.plain.slice(0, 400);
  html += '<div class="publishField"><div class="publishFieldLabel">Тело' + (plan.bodyEmpty ? '' : ' · ' + plan.words + ' слов') + '</div>' + (plan.bodyEmpty ? '<div class="publishWarnText">Тело пустое: копировать его как готовую статью нельзя.</div>' : '<div class="publishBodyValue">' + esc(bodyStart) + (plan.plain.length > 400 ? '…' : '') + '</div>') + '</div>';
  if (plan.transformations.length) {
    html += '<div class="publishField"><div class="publishFieldLabel">Что изменится при переносе</div><ul class="publishList">' + plan.transformations.map(t => '<li>' + esc(t) + '</li>').join('') + '</ul></div>';
  }
  if (plan.extraH1.length) {
    html += '<div class="publishWarnText">Второй заголовок в теле: «' + esc(plan.extraH1[0].text) + '» — нажмите, чтобы перейти к нему.</div>';
  }
  const blocking = plan.errors.slice();
  if (blocking.length) html += '<div class="publishBlocking">' + blocking.map(e => esc(e)).join('<br>') + '</div>';
  const advisory = plan.warnings.filter(w => blocking.indexOf(w) < 0);
  if (advisory.length) html += '<ul class="publishList publishWarnText">' + advisory.map(w => '<li>' + esc(w) + '</li>').join('') + '</ul>';
  html += '</div>';
  return html;
}
