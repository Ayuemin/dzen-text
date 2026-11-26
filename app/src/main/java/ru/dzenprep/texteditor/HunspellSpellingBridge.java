package ru.dzenprep.texteditor;

import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Асинхронный мост орфографии для WebView.
 *
 * Инициализация и пакетная проверка идут в одном рабочем потоке; новый запрос
 * отменяет доставку ответов старых запросов. JS дополнительно сверяет
 * documentId/revision/textHash, поэтому запоздалый ответ не может изменить
 * отчёт другой статьи.
 *
 * В журнал не попадают слова статьи: только счётчики и технические ошибки.
 */
final class HunspellSpellingBridge implements AutoCloseable {
    private static final String PREFS = "editor_spelling_v1";
    private static final String USER_WORDS = "user_words";
    private static final int MAX_BATCH_WORDS = SpellingPolicy.MAX_BATCH_WORDS;
    private static final long SUGGEST_BUDGET_MS = 1500L;
    private static final int SUGGEST_MAX_WORDS = 60;

    private final Context context;
    private final WebView web;
    private final ExecutorService worker = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "hunspell-editor");
        t.setDaemon(true);
        return t;
    });
    private final AtomicLong generation = new AtomicLong(0L);

    private volatile HunspellSpellingEngine engine;
    private volatile String state = "initializing";
    private volatile String error = "";
    private volatile long initMillis = 0L;
    private volatile boolean closed = false;
    private volatile String yoLexiconJson;
    private volatile List<String> extraWords;

    HunspellSpellingBridge(Context context, WebView web) {
        this.context = context.getApplicationContext();
        this.web = web;
    }

    void start() {
        worker.execute(() -> {
            try {
                HunspellSpellingEngine ready = new HunspellSpellingEngine(context);
                for (String word : bundledExtraWords()) ready.addWord(word);
                for (String word : userWordsSet()) ready.addWord(word);
                if (closed) {
                    ready.close();
                    return;
                }
                engine = ready;
                initMillis = ready.initMillis();
                state = "ready";
                error = "";
            } catch (Throwable t) {
                state = "unavailable";
                error = safeMessage(t);
            }
            notifyReady();
        });
    }

    @JavascriptInterface
    public String status() {
        return statusJson().toString();
    }

    @JavascriptInterface
    public long checkBatch(String requestId, String wordsJson, int suggestionLimit) {
        final long token = generation.incrementAndGet();
        final String id = requestId == null ? "" : requestId;
        final String payload = wordsJson == null ? "[]" : wordsJson;
        worker.execute(() -> runBatch(token, id, payload));
        return token;
    }

    /**
     * Варианты замены запрашиваются отдельно от проверки: Hunspell suggest()
     * заметно дороже spell() и не должен задерживать общий результат.
     */
    @JavascriptInterface
    public void suggestBatch(String requestId, String wordsJson, int limit) {
        final String id = requestId == null ? "" : requestId;
        final String payload = wordsJson == null ? "[]" : wordsJson;
        final int max = Math.max(1, Math.min(5, limit));
        worker.execute(() -> runSuggest(id, payload, max));
    }

    @JavascriptInterface
    public void cancel() {
        generation.incrementAndGet();
    }

    @JavascriptInterface
    public boolean addUserWord(String raw) {
        String word = SpellingPolicy.normalizeUserWord(raw);
        if (word.isEmpty()) return false;
        Set<String> words = userWordsSet();
        if (!words.add(word)) return true;
        if (!saveUserWords(words)) return false;
        worker.execute(() -> {
            HunspellSpellingEngine value = engine;
            if (value != null) value.addWord(word);
        });
        notifyUserWordsChanged();
        return true;
    }

    @JavascriptInterface
    public boolean removeUserWord(String raw) {
        String word = SpellingPolicy.normalizeUserWord(raw);
        if (word.isEmpty()) return false;
        Set<String> words = userWordsSet();
        if (!words.remove(word)) return false;
        if (!saveUserWords(words)) return false;
        restartEngine();
        notifyUserWordsChanged();
        return true;
    }

    /**
     * Лексикон слов с «ё», собранный из закреплённого .dic при подготовке
     * ресурсов. Нужен строгому режиму: сам Hunspell принимает формы с «е»
     * наравне с «ё» и не может их различить.
     */
    @JavascriptInterface
    public String yoLexicon() {
        if (yoLexiconJson != null) return yoLexiconJson;
        synchronized (this) {
            if (yoLexiconJson != null) return yoLexiconJson;
            JSONArray out = new JSONArray();
            try (java.io.InputStream in = context.getAssets().open("hunspell/yo-lexicon.txt");
                 java.io.BufferedReader reader = new java.io.BufferedReader(
                         new java.io.InputStreamReader(in, java.nio.charset.StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    String word = line.trim();
                    if (!word.isEmpty()) out.put(word);
                }
            } catch (Throwable ignored) {
                // Без лексикона строгий режим просто не даёт замечаний.
            }
            yoLexiconJson = out.toString();
            return yoLexiconJson;
        }
    }

    /** Есть ли слово во встроенном списке современных слов. */
    @JavascriptInterface
    public boolean isBundledWord(String raw) {
        String word = raw == null ? "" : raw.trim().toLowerCase(java.util.Locale.ROOT);
        if (word.isEmpty()) return false;
        for (String item : bundledExtraWords()) {
            if (item.equalsIgnoreCase(word)) return true;
        }
        return false;
    }

    @JavascriptInterface
    public String userWords() {
        JSONArray out = new JSONArray();
        List<String> words = new ArrayList<>(userWordsSet());
        Collections.sort(words, String.CASE_INSENSITIVE_ORDER);
        for (String word : words) out.put(word);
        return out.toString();
    }

    @JavascriptInterface
    public boolean clearUserWords() {
        if (!saveUserWords(new LinkedHashSet<>())) return false;
        restartEngine();
        notifyUserWordsChanged();
        return true;
    }

    private void runBatch(long token, String requestId, String wordsJson) {
        JSONObject out = new JSONObject();
        try {
            out.put("requestId", requestId);
            out.put("moduleVersion", HunspellSpellingEngine.MODULE_VERSION);
            if (closed || token != generation.get()) return;
            HunspellSpellingEngine value = engine;
            if (!"ready".equals(state) || value == null) {
                out.put("state", state);
                if (!error.isEmpty()) out.put("error", error);
                deliverBatch(token, requestId, out);
                return;
            }
            List<String> unique = SpellingPolicy.batchWords(SpellingPolicy.parseWordArray(wordsJson));
            int limited = Math.min(unique.size(), MAX_BATCH_WORDS);
            JSONArray misspelled = new JSONArray();
            long started = System.nanoTime();
            int checked = 0;
            for (int i = 0; i < limited; i++) {
                if (closed || token != generation.get()) return;
                String word = unique.get(i);
                checked++;
                if (value.isMisspelled(word)) {
                    JSONObject miss = new JSONObject();
                    miss.put("word", word);
                    miss.put("suggestions", new JSONArray());
                    misspelled.put(miss);
                }
            }
            double durationMs = (System.nanoTime() - started) / 1_000_000.0;
            out.put("state", "ready");
            out.put("checked", checked);
            out.put("misspelled", misspelled);
            out.put("durationMs", durationMs);
            deliverBatch(token, requestId, out);
        } catch (Throwable t) {
            try {
                out.put("requestId", requestId);
                out.put("state", "error");
                out.put("error", safeMessage(t));
            } catch (Exception ignored) { }
            deliverBatch(token, requestId, out);
        }
    }

    private void runSuggest(String requestId, String wordsJson, int limit) {
        JSONObject out = new JSONObject();
        try {
            out.put("requestId", requestId);
            if (closed) return;
            HunspellSpellingEngine value = engine;
            if (!"ready".equals(state) || value == null) {
                out.put("state", state);
                if (!error.isEmpty()) out.put("error", error);
                deliverSuggestions(requestId, out);
                return;
            }
            List<String> unique = SpellingPolicy.batchWords(SpellingPolicy.parseWordArray(wordsJson));
            JSONArray items = new JSONArray();
            long started = System.nanoTime();
            int done = 0;
            for (String word : unique) {
                if (done >= SUGGEST_MAX_WORDS) break;
                if ((System.nanoTime() - started) / 1_000_000L > SUGGEST_BUDGET_MS) break;
                JSONObject item = new JSONObject();
                item.put("word", word);
                JSONArray suggestions = new JSONArray();
                for (String suggestion : value.suggestions(word, limit)) suggestions.put(suggestion);
                item.put("suggestions", suggestions);
                items.put(item);
                done++;
            }
            out.put("state", "ready");
            out.put("items", items);
            out.put("deferred", Math.max(0, unique.size() - done));
            deliverSuggestions(requestId, out);
        } catch (Throwable t) {
            try {
                out.put("state", "error");
                out.put("error", safeMessage(t));
            } catch (Exception ignored) { }
            deliverSuggestions(requestId, out);
        }
    }

    private void deliverBatch(long token, String requestId, JSONObject out) {
        if (closed || token != generation.get()) return;
        runJs("(()=>{if(typeof window.onNativeSpellingBatch!=='function')return 'missing';" +
                "window.onNativeSpellingBatch(" + JSONObject.quote(requestId) + "," + JSONObject.quote(out.toString()) + ");" +
                "return 'called'})()");
    }

    private void deliverSuggestions(String requestId, JSONObject out) {
        runJs("(()=>{if(typeof window.onNativeSpellingSuggestions!=='function')return 'missing';" +
                "window.onNativeSpellingSuggestions(" + JSONObject.quote(requestId) + "," + JSONObject.quote(out.toString()) + ");" +
                "return 'called'})()");
    }

    private void notifyReady() {
        String payload = statusJson().toString();
        runJs("(()=>{if(typeof window.onNativeSpellingReady!=='function')return 'missing';" +
                "window.onNativeSpellingReady(" + JSONObject.quote(payload) + ");return 'called'})()");
    }

    private void notifyUserWordsChanged() {
        runJs("window.onNativeSpellingUserWordsChanged&&window.onNativeSpellingUserWordsChanged()");
    }

    private JSONObject statusJson() {
        JSONObject out = new JSONObject();
        try {
            out.put("state", state);
            out.put("engine", "Hunspell");
            out.put("engineVersion", HunspellSpellingEngine.ENGINE_VERSION);
            out.put("engineCommit", HunspellSpellingEngine.ENGINE_COMMIT);
            out.put("dictionary", "LibreOffice ru_RU");
            out.put("dictionaryCommit", HunspellSpellingEngine.DICTIONARY_COMMIT);
            out.put("moduleVersion", HunspellSpellingEngine.MODULE_VERSION);
            out.put("initMs", initMillis);
            out.put("userWords", userWordsSet().size());
            out.put("bundledWords", extraWords == null ? 0 : extraWords.size());
            out.put("generation", generation.get());
            if (!error.isEmpty()) out.put("error", error);
        } catch (Exception ignored) { }
        return out;
    }

    private void restartEngine() {
        final long token = generation.incrementAndGet();
        state = "initializing";
        error = "";
        worker.execute(() -> {
            HunspellSpellingEngine old = engine;
            engine = null;
            if (old != null) old.close();
            try {
                HunspellSpellingEngine ready = new HunspellSpellingEngine(context);
                for (String word : bundledExtraWords()) ready.addWord(word);
                for (String word : userWordsSet()) ready.addWord(word);
                if (closed || token != generation.get()) {
                    ready.close();
                    return;
                }
                engine = ready;
                initMillis = ready.initMillis();
                state = "ready";
            } catch (Throwable t) {
                state = "unavailable";
                error = safeMessage(t);
            }
            notifyReady();
        });
    }

    /**
     * Встроенный список современных слов, которых нет в ru_RU: заимствования,
     * сленг, имена и названия. Готовится tools/build_extra_words.py и лежит в APK
     * как обычный текстовый ресурс; в словаре он только дополняет ru_RU.
     */
    private List<String> bundledExtraWords() {
        if (extraWords != null) return extraWords;
        List<String> words = new ArrayList<>();
        try (java.io.InputStream in = context.getAssets().open("hunspell/extra-words.txt");
             java.io.BufferedReader reader = new java.io.BufferedReader(
                     new java.io.InputStreamReader(in, java.nio.charset.StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                String word = line.trim();
                if (word.isEmpty() || word.startsWith("#")) continue;
                if (SpellingPolicy.isSafeRussianSpellToken(word)) words.add(word);
            }
        } catch (Throwable ignored) {
            // Без дополнительного списка остаётся базовый словарь.
        }
        extraWords = words;
        return words;
    }

    private Set<String> userWordsSet() {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        Set<String> saved = prefs.getStringSet(USER_WORDS, Collections.emptySet());
        return new LinkedHashSet<>(saved == null ? Collections.emptySet() : saved);
    }

    private boolean saveUserWords(Set<String> words) {
        try {
            return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                    .edit().putStringSet(USER_WORDS, new LinkedHashSet<>(words)).commit();
        } catch (Throwable t) {
            return false;
        }
    }

    private static String safeMessage(Throwable t) {
        if (t == null) return "неизвестная ошибка";
        String message = t.getMessage();
        return (message == null || message.trim().isEmpty()) ? t.getClass().getSimpleName() : message.trim();
    }

    private void runJs(final String script) {
        if (closed || web == null) return;
        web.post(() -> {
            if (closed) return;
            try {
                web.evaluateJavascript(script, null);
            } catch (Throwable ignored) { }
        });
    }

    @Override
    public void close() {
        if (closed) return;
        closed = true;
        generation.incrementAndGet();
        HunspellSpellingEngine value = engine;
        engine = null;
        if (value != null) worker.execute(value::close);
        worker.shutdown();
    }
}
