'use strict';
// Minimal DOM used by the R1 behavioural tests.
//
// The goal is to run the *real* editor scripts (the same files the WebView
// loads) in Node, so a test can drive the real startup path, the real save
// scheduler and the real analysis functions. It is deliberately small: only the
// DOM surface those scripts actually touch is implemented. innerHTML is stored
// as a string (tests assert on it); it is not parsed into children.
//
// The native bridge is not faked here: tests pass an object that implements the
// documented contract of DocumentStore/MainActivity, including failure
// injection. Java behaviour itself is covered by the JVM test in
// app/src/test/java (run by CI), not by this file.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const WWW = path.resolve(__dirname, '..', 'app/src/main/assets/www');

class ClassList {
  constructor(el) { this.el = el; this.set = new Set(); }
  sync() { this.set = new Set(String(this.el.className || '').split(/\s+/).filter(Boolean)); }
  add(...names) { names.forEach(n => this.set.add(n)); this.write(); }
  remove(...names) { names.forEach(n => this.set.delete(n)); this.write(); }
  contains(name) { return this.set.has(name); }
  toggle(name, force) {
    const want = force === undefined ? !this.set.has(name) : !!force;
    if (want) this.set.add(name); else this.set.delete(name);
    this.write();
    return want;
  }
  write() { this.el.className = Array.from(this.set).join(' '); }
}

function decodeEntities(s) {
  return String(s)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// Mirrors how the WebView renders our generated markup into text: block ends
// and <br> become newlines, the rest collapses to text. Needed because the real
// publish path reads plain text back out of a detached div.
function htmlToPlain(html) {
  return decodeEntities(
    String(html)
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
      .replace(/<\/(p|div|h[1-6]|li|blockquote|tr|section|article)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

class Element {
  constructor(tag, attrs, doc) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.attributes = Object.assign({}, attrs || {});
    this.id = this.attributes.id || '';
    this.className = this.attributes.class || '';
    this.classList = new ClassList(this);
    this.classList.sync();
    this.style = {
      _map: {},
      setProperty(k, v) { this._map[k] = String(v); },
      getPropertyValue(k) { return this._map[k] || ''; },
      removeProperty(k) { delete this._map[k]; },
    };
    this.children = [];
    this.parentElement = null;
    this.ownerDocument = doc;
    this._text = '';
    this._innerHTML = '';
    this.value = this.attributes.value || '';
    this.checked = Object.prototype.hasOwnProperty.call(this.attributes, 'checked');
    this.disabled = false;
    this.readOnly = false;
    this.dataset = {};
    this.files = null;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.listeners = {};
    this.hidden = Object.prototype.hasOwnProperty.call(this.attributes, 'hidden');
    if (this.attributes['data-mode']) this.dataset.mode = this.attributes['data-mode'];
  }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v == null ? '' : v); }
  get innerText() { return this._text; }
  set innerText(v) { this._text = String(v == null ? '' : v); }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) {
    this._innerHTML = String(v == null ? '' : v);
    this._text = htmlToPlain(this._innerHTML);
    this.children = [];
  }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'class') { this.className = String(value); this.classList.sync(); } }
  removeAttribute(name) { delete this.attributes[name]; }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child; }
  remove() {
    if (this.parentElement) {
      const i = this.parentElement.children.indexOf(this);
      if (i >= 0) this.parentElement.children.splice(i, 1);
      this.parentElement = null;
    }
  }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  removeEventListener(type, fn) {
    const list = this.listeners[type] || [];
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  dispatch(type, event) {
    const ev = Object.assign({ type, target: this, preventDefault() {}, stopPropagation() {} }, event || {});
    (this.listeners[type] || []).forEach(fn => fn.call(this, ev));
    return ev;
  }
  click() { this.dispatch('click'); }
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  contains(node) {
    if (!node) return false;
    if (node === this) return true;
    return this.children.some(child => child.contains(node));
  }
  closest(selector) {
    let node = this;
    while (node) {
      if (matches(node, selector)) return node;
      node = node.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) { return collect(this, selector); }
  querySelector(selector) { return collect(this, selector)[0] || null; }
  getBoundingClientRect() { return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  scrollIntoView() {}
  setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b == null ? a : b; }
  setRangeText(text, start, end, mode) {
    const s = start == null ? this.selectionStart : start;
    const e = end == null ? this.selectionEnd : end;
    this.value = this.value.slice(0, s) + text + this.value.slice(e);
    const caret = s + text.length;
    if (mode === 'select') this.setSelectionRange(s, caret);
    else this.setSelectionRange(caret, caret);
  }
}

function matches(el, selector) {
  const parts = String(selector || '').split(',').map(s => s.trim()).filter(Boolean);
  return parts.some(part => {
    const m = part.match(/^([a-zA-Z0-9]*)?(?:#([\w-]+))?((?:\.[\w-]+)*)$/);
    if (!m) return false;
    const [, tag, id, classes] = m;
    if (tag && el.tagName !== tag.toUpperCase()) return false;
    if (id && el.id !== id) return false;
    if (classes) {
      const wanted = classes.split('.').filter(Boolean);
      if (!wanted.every(c => el.classList.contains(c))) return false;
    }
    return true;
  });
}

function collect(root, selector) {
  const out = [];
  const walk = node => {
    node.children.forEach(child => {
      if (matches(child, selector)) out.push(child);
      walk(child);
    });
  };
  walk(root);
  return out;
}

// Tiny tree builder: enough to give the real elements their real nesting, so
// closest()/contains() behave like they do in the WebView.
const VOID = new Set(['meta', 'link', 'input', 'br', 'img', 'hr', 'source']);
const SELF_CLOSING_HINT = /\/>$/;

function parseHtml(html, doc) {
  const root = new Element('body', {}, doc);
  const stack = [root];
  const tagRe = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s">]+))?)*)\s*(\/?)>|<!--[\s\S]*?-->/g;
  let m;
  while ((m = tagRe.exec(html))) {
    if (m[0].startsWith('<!--')) continue;
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    if (closing) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName === tag.toUpperCase()) { stack.length = i; break; }
      }
      continue;
    }
    const attrs = {};
    const attrRe = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s">]+)))?/g;
    let a;
    while ((a = attrRe.exec(m[3] || ''))) attrs[a[1]] = a[2] != null ? a[2] : (a[3] != null ? a[3] : (a[4] != null ? a[4] : ''));
    const el = new Element(tag, attrs, doc);
    stack[stack.length - 1].appendChild(el);
    if (!VOID.has(tag) && !m[4] && !SELF_CLOSING_HINT.test(m[0])) stack.push(el);
  }
  return root;
}

function createApp(options) {
  const opts = options || {};
  const html = fs.readFileSync(path.join(WWW, 'index.html'), 'utf8');
  const doc = {
    title: '',
    hidden: false,
    activeElement: null,
    listeners: {},
    documentElement: new Element('html', {}, null),
    body: null,
    createElement(tag) { return new Element(tag, {}, doc); },
    getElementById(id) { return doc._byId.get(id) || null; },
    querySelector(sel) { return collect(doc.body, sel)[0] || null; },
    querySelectorAll(sel) { return collect(doc.body, sel); },
    addEventListener(type, fn) { (doc.listeners[type] = doc.listeners[type] || []).push(fn); },
    dispatch(type, event) {
      const ev = Object.assign({ type, target: doc.body, preventDefault() {}, stopPropagation() {} }, event || {});
      (doc.listeners[type] || []).forEach(fn => fn.call(doc, ev));
      return ev;
    },
    execCommand() { return false; },
  };
  doc.body = parseHtml(html, doc);
  doc._byId = new Map();
  const index = node => {
    if (node.id) doc._byId.set(node.id, node);
    node.children.forEach(index);
  };
  index(doc.body);
  doc.activeElement = doc.body;
  doc.documentElement.appendChild(doc.body);

  const storage = new Map(Object.entries(opts.storage || {}));
  const localStorage = {
    getItem(k) { return storage.has(String(k)) ? storage.get(String(k)) : null; },
    setItem(k, v) { storage.set(String(k), String(v)); },
    removeItem(k) { storage.delete(String(k)); },
    clear() { storage.clear(); },
  };

  const timers = [];
  const win = {
    innerWidth: 390,
    innerHeight: 844,
    devicePixelRatio: 3,
    visualViewport: null,
    localStorage,
    location: { href: 'file:///android_asset/www/index.html' },
    navigator: { userAgent: 'harness' },
    document: doc,
    listeners: {},
    addEventListener(type, fn) { (win.listeners[type] = win.listeners[type] || []).push(fn); },
    removeEventListener(type, fn) {
      const list = win.listeners[type] || [];
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatchEvent(ev) { (win.listeners[ev.type] || []).forEach(fn => fn(ev)); return true; },
    setTimeout(fn, ms) { const id = setTimeout(fn, ms); timers.push(id); return id; },
    clearTimeout(id) { clearTimeout(id); },
    setInterval(fn, ms) { const id = setInterval(fn, ms); timers.push(id); return id; },
    clearInterval(id) { clearInterval(id); },
    requestAnimationFrame(fn) { return setTimeout(fn, 0); },
    cancelAnimationFrame(id) { clearTimeout(id); },
    matchMedia() { return { matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }; },
    alert() {},
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = (init || {}).detail; } },
    getComputedStyle() { return { getPropertyValue() { return ''; } }; },
  };
  win.window = win;
  win.self = win;

  const ctx = vm.createContext({
    window: win,
    document: doc,
    localStorage,
    console: opts.quiet ? { log() {}, error() {}, warn() {} } : console,
    setTimeout: win.setTimeout,
    clearTimeout: win.clearTimeout,
    setInterval: win.setInterval,
    clearInterval: win.clearInterval,
    requestAnimationFrame: win.requestAnimationFrame,
    CustomEvent: win.CustomEvent,
    navigator: win.navigator,
    location: win.location,
    alert: win.alert,
    getComputedStyle: win.getComputedStyle,
    JSON, Math, Date, Object, Array, String, Number, Boolean, RegExp, Error, Map, Set, Promise,
    Intl, encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
  });
  ctx.globalThis = ctx;
  // Browsers expose every element id as a named global (paperSelect, words, …).
  // The editor scripts rely on that, so mirror it instead of patching the app.
  for (const id of doc._byId.keys()) {
    if (!/^[A-Za-z_$][\w$]*$/.test(id)) continue;
    if (Object.prototype.hasOwnProperty.call(ctx, id)) continue;
    Object.defineProperty(ctx, id, {
      configurable: true,
      get() { return doc.getElementById(id); },
      // A later global function with the same name (toast) must win, like it
      // does in a browser where the named-access property is replaceable.
      set(value) { Object.defineProperty(ctx, id, { value, writable: true, configurable: true, enumerable: true }); },
    });
  }
  win.evalInApp = code => vm.runInContext(code, ctx);

  const native = opts.native || createFakeDocuments();
  const bridges = {
    AndroidDocuments: native.documents, AndroidFile: native.file, AndroidPublish: native.publish,
    AndroidTTS: native.tts, AndroidDictionary: native.dictionary,
    AndroidSpelling: native.spelling, AndroidSpellingFile: native.spellingFile,
  };
  for (const [name, value] of Object.entries(bridges)) {
    if (!value) continue;
    ctx[name] = value;
    win[name] = value;
  }

  const scripts = Array.from(html.matchAll(/<script\s+src="([^"]+)"/g)).map(m => m[1]);
  for (const src of scripts) {
    const file = path.join(WWW, src);
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  }

  return {
    ctx, win, doc, localStorage, native,
    eval: code => vm.runInContext(code, ctx),
    el: id => doc.getElementById(id),
    stop() { timers.forEach(id => { clearTimeout(id); clearInterval(id); }); },
  };
}

// ---------------------------------------------------------------------------
// Fake DocumentStore with the R1 contract. Storage semantics only: revisions,
// missing files, injected read/write failures. No editor logic lives here.
// ---------------------------------------------------------------------------
function createFakeDocuments(initial) {
  const state = {
    files: new Map(),
    versions: new Map(),
    activeId: '',
    revision: 0,
    failReadIds: new Set(),
    failReadAll: false,
    failWrite: false,
    writeGate: null,
    calls: [],
  };
  const rev = () => String(++state.revision);
  const put = (id, text) => {
    const r = rev();
    state.files.set(id, { text, revision: r });
    return r;
  };
  for (const [id, text] of Object.entries((initial && initial.files) || {})) put(id, text);
  if (initial && initial.activeId) state.activeId = initial.activeId;

  const documents = {
    // --- contract used by the editor ---
    activeArticleState() {
      state.calls.push(['activeArticleState']);
      if (!state.activeId) return JSON.stringify({ status: 'none' });
      if (!state.files.has(state.activeId)) return JSON.stringify({ status: 'not_found', documentId: state.activeId });
      return JSON.stringify({ status: 'ok', documentId: state.activeId });
    },
    createArticle() {
      state.calls.push(['createArticle']);
      const id = 'a_' + (state.files.size + 1) + '_' + Math.random().toString(36).slice(2, 8);
      const revision = put(id, '');
      state.activeId = id;
      return JSON.stringify({ status: 'ok', documentId: id, revision });
    },
    loadArticle(id) {
      state.calls.push(['loadArticle', id]);
      if (state.failReadAll || state.failReadIds.has(id)) {
        return JSON.stringify({ status: 'read_error', documentId: id, code: 'io' });
      }
      const file = state.files.get(id);
      if (!file) return JSON.stringify({ status: 'not_found', documentId: id });
      return JSON.stringify({ status: 'ok', documentId: id, revision: file.revision, text: file.text });
    },
    setActiveArticle(id) {
      state.calls.push(['setActiveArticle', id]);
      if (!state.files.has(id)) return JSON.stringify({ status: 'not_found', documentId: id });
      state.activeId = id;
      return JSON.stringify({ status: 'ok', documentId: id });
    },
    saveArticle(id, revision, text) {
      state.calls.push(['saveArticle', id, revision, text]);
      if (state.writeGate) state.writeGate(state);
      if (state.failWrite) return JSON.stringify({ status: 'write_error', documentId: id, code: 'io' });
      const file = state.files.get(id);
      if (!file) return JSON.stringify({ status: 'missing', documentId: id });
      if (String(revision) !== file.revision) {
        return JSON.stringify({ status: 'conflict', documentId: id, revision: file.revision });
      }
      const r = put(id, String(text == null ? '' : text));
      state.activeId = id;
      return JSON.stringify({ status: 'ok', documentId: id, revision: r });
    },
    listArticles() {
      const items = [];
      for (const [id, file] of state.files) {
        items.push({ id, title: String(file.text || '').split('\n')[0].replace(/^#\s*/, '') || 'Без названия', updated: 0, size: file.text.length, empty: file.text.length === 0 });
      }
      return JSON.stringify(items);
    },
    deleteArticle(id) { state.files.delete(id); return true; },
    saveVersion(articleId, reason, text) {
      const list = state.versions.get(articleId) || [];
      list.unshift({ id: 'v' + list.length, reason, text });
      state.versions.set(articleId, list);
      return JSON.stringify({ ok: true, id: 'v' + (list.length - 1) });
    },
    listVersions(articleId) { return JSON.stringify({ versions: state.versions.get(articleId) || [] }); },
    loadVersion(articleId, versionId) {
      const item = (state.versions.get(articleId) || []).find(v => v.id === versionId);
      return item ? item.text : '';
    },
    deleteVersion() { return true; },
    deleteVersionsOlderThan() { return 0; },
    deleteAllVersions() { return 0; },
    versionUsage() { return JSON.stringify({ articleBytes: 0, totalBytes: 0, limitBytes: 0 }); },
  };

  return { documents, state };
}

// ---------------------------------------------------------------------------
// v1.11.0 bridge, kept only so tests can reproduce the pre-R1 behaviour
// (loadArticle() returns "" for both an empty file and a read failure).
// ---------------------------------------------------------------------------
function createLegacyDocuments(initial) {
  const files = new Map(Object.entries((initial && initial.files) || {}));
  const state = { files, activeId: (initial && initial.activeId) || '', failRead: new Set(), failWrite: false, calls: [] };
  let counter = files.size;
  const documents = {
    ensureActiveArticle() {
      state.calls.push(['ensureActiveArticle']);
      if (!state.activeId || !files.has(state.activeId)) {
        state.activeId = 'a_legacy_' + (++counter);
        files.set(state.activeId, '');
      }
      return state.activeId;
    },
    activeArticleId() { return this.ensureActiveArticle(); },
    createArticle() { state.activeId = 'a_legacy_' + (++counter); files.set(state.activeId, ''); return state.activeId; },
    setActiveArticle(id) { if (!files.has(id)) return false; state.activeId = id; return true; },
    saveArticle(id, text) { state.calls.push(['saveArticle', id, text]); if (state.failWrite) return false; if (!files.has(id)) return false; files.set(id, String(text)); return true; },
    loadArticle(id) {
      state.calls.push(['loadArticle', id]);
      if (state.failRead.has(id)) return '';
      return files.has(id) ? files.get(id) : '';
    },
    listArticles() { return JSON.stringify(Array.from(files, ([id, text]) => ({ id, title: text.split('\n')[0], updated: 0, size: text.length, empty: !text }))); },
    deleteArticle(id) { files.delete(id); return true; },
    saveVersion() { return JSON.stringify({ ok: true, id: 'v1' }); },
    listVersions() { return JSON.stringify({ versions: [] }); },
    loadVersion() { return ''; },
    deleteVersion() { return true; },
    deleteVersionsOlderThan() { return 0; },
    deleteAllVersions() { return 0; },
    versionUsage() { return JSON.stringify({ articleBytes: 0, totalBytes: 0, limitBytes: 0 }); },
  };
  return { documents, state };
}

module.exports = { createApp, createFakeDocuments, createLegacyDocuments, Element };
