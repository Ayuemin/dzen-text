package ru.dzenprep.texteditor;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;

/**
 * Хранилище статей и версий для WebView-моста.
 *
 * Чтение и запись статьи отдают JSON-контракт с явными исходами
 * (ok / not_found / read_error / conflict / missing / write_error). Пустая
 * строка больше не означает «и файла нет, и прочитать не удалось»: мост не
 * может принять ошибку за пустой документ и перезаписать его.
 */
public final class DocumentStore {
    private static final long VERSION_LIMIT_BYTES = 100L * 1024L * 1024L;
    private static final String PREFS = "dzen_documents";
    private static final String ACTIVE_KEY = "active_article_id";

    private final File root;
    private final File versionsDir;
    private final SharedPreferences prefs;
    private final ArticleStore articles;

    public DocumentStore(Context context) {
        root = new File(context.getFilesDir(), "documents");
        versionsDir = new File(root, "versions");
        versionsDir.mkdirs();
        ArticleStore.recoverAtomicFiles(root);
        articles = new ArticleStore(root);
        prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    // ------------------------------------------------------------ статьи ----

    /** Состояние активной статьи без чтения текста. */
    public synchronized String activeArticleState() {
        String id = safeId(prefs.getString(ACTIVE_KEY, ""));
        if (id.isEmpty()) return stateJson("none", "", "");
        if (!articles.fileFor(id).exists()) return stateJson("not_found", id, "");
        return stateJson("ok", id, "");
    }

    public synchronized String createArticle() {
        ArticleStore.CreateResult created = articles.create();
        if (!ArticleStore.OK.equals(created.status)) return stateJson("error", "", "write");
        prefs.edit().putString(ACTIVE_KEY, created.id).apply();
        ArticleStore.ReadResult fresh = articles.read(created.id);
        if (!ArticleStore.OK.equals(fresh.status)) return stateJson("error", created.id, "read_after_create");
        return articleJson("ok", created.id, fresh.revision, "", "");
    }

    public synchronized String setActiveArticle(String rawId) {
        String id = safeId(rawId);
        if (id.isEmpty() || !articles.fileFor(id).exists()) return stateJson("not_found", id, "");
        prefs.edit().putString(ACTIVE_KEY, id).apply();
        return stateJson("ok", id, "");
    }

    /** ok(text, revision) / not_found / read_error. Текст может быть пустым. */
    public synchronized String loadArticle(String rawId) {
        String id = safeId(rawId);
        ArticleStore.ReadResult result = articles.read(id);
        if (ArticleStore.OK.equals(result.status)) {
            return articleJson("ok", id, result.revision, result.text, "");
        }
        return stateJson(result.status, id, result.code);
    }

    /**
     * Запись привязана к снимку (documentId, revision, text): успех подтверждает
     * только эту редакцию, а устаревшая запись получает conflict.
     */
    public synchronized String saveArticle(String rawId, String expectedRevision, String text) {
        String id = safeId(rawId);
        ArticleStore.SaveResult result = articles.save(id, expectedRevision, text);
        if (ArticleStore.OK.equals(result.status)) {
            prefs.edit().putString(ACTIVE_KEY, id).apply();
            return articleJson("ok", id, result.revision, "", "");
        }
        if (ArticleStore.CONFLICT.equals(result.status)) {
            return articleJson("conflict", id, result.revision, "", "");
        }
        return stateJson(result.status, id, result.code);
    }

    private String stateJson(String status, String documentId, String code) {
        return articleJson(status, documentId, "", "", code);
    }

    private String articleJson(String status, String documentId, String revision, String text, String code) {
        try {
            JSONObject out = new JSONObject();
            out.put("status", status);
            if (documentId != null && !documentId.isEmpty()) out.put("documentId", documentId);
            if (revision != null && !revision.isEmpty()) out.put("revision", revision);
            if (text != null && !text.isEmpty()) out.put("text", text);
            if (code != null && !code.isEmpty()) out.put("code", code);
            return out.toString();
        } catch (Exception e) {
            return "{\"status\":\"error\"}";
        }
    }

    // ------------------------------------------------------------ список ----

    public synchronized String listArticlesJson() {
        JSONArray out = new JSONArray();
        File[] files = articles.listFiles();
        if (files == null) return out.toString();

        List<File> list = new ArrayList<>();
        Collections.addAll(list, files);
        list.sort((a, b) -> Long.compare(b.lastModified(), a.lastModified()));

        for (File file : list) {
            try {
                String name = file.getName();
                String id = name.substring(0, name.length() - 4);
                boolean empty = file.length() == 0L;
                File titleSource = file;
                if (empty) {
                    File newestVersion = newestVersionFile(versionDir(id));
                    if (newestVersion == null) continue;
                    titleSource = newestVersion;
                }
                JSONObject item = new JSONObject();
                item.put("id", id);
                item.put("title", deriveTitle(readPrefix(titleSource, 4096)));
                item.put("updated", file.lastModified());
                item.put("size", file.length());
                item.put("empty", empty);
                out.put(item);
            } catch (Exception ignored) { }
        }
        return out.toString();
    }

    public synchronized boolean deleteArticle(String rawId) {
        String id = safeId(rawId);
        if (id.isEmpty()) return false;
        File article = articles.fileFor(id);
        boolean deleted = !article.exists() || article.delete();
        if (!deleted) return false;
        deleteRecursively(versionDir(id));
        if (id.equals(prefs.getString(ACTIVE_KEY, ""))) prefs.edit().remove(ACTIVE_KEY).apply();
        return true;
    }

    // ------------------------------------------------------------ версии ----

    public synchronized String saveVersion(String rawArticleId, String reason, String text) {
        JSONObject result = new JSONObject();
        try {
            String articleId = safeId(rawArticleId);
            String source = text == null ? "" : text;
            if (articleId.isEmpty() || source.trim().isEmpty()) {
                result.put("ok", false);
                result.put("empty", true);
                return result.toString();
            }

            File dir = versionDir(articleId);
            dir.mkdirs();
            byte[] bytes = source.getBytes(StandardCharsets.UTF_8);

            File newest = newestVersionFile(dir);
            if (newest != null && newest.length() == bytes.length) {
                try {
                    if (ArticleStore.readUtf8(newest).equals(source)) {
                        result.put("ok", false);
                        result.put("duplicate", true);
                        return result.toString();
                    }
                } catch (Exception ignored) { }
            }

            ensureVersionCapacity(bytes.length);
            long used = versionUsageBytes();
            if (used + bytes.length > VERSION_LIMIT_BYTES) {
                result.put("ok", false);
                result.put("limit", true);
                result.put("used", used);
                result.put("limitBytes", VERSION_LIMIT_BYTES);
                return result.toString();
            }

            long now = System.currentTimeMillis();
            String id = "v_" + now + "_" + UUID.randomUUID().toString().substring(0, 7);
            File textFile = versionTextFile(articleId, id);
            File metaFile = versionMetaFile(articleId, id);
            ArticleStore.writeBytes(textFile, bytes);
            ArticleStore.writeAtomic(metaFile, sanitizeReason(reason));
            textFile.setLastModified(now);
            metaFile.setLastModified(now);

            result.put("ok", true);
            result.put("id", id);
            result.put("used", versionUsageBytes());
            result.put("limitBytes", VERSION_LIMIT_BYTES);
        } catch (Exception e) {
            try { result.put("ok", false); result.put("error", true); } catch (Exception ignored) { }
        }
        return result.toString();
    }

    public synchronized String listVersionsJson(String rawArticleId) {
        String articleId = safeId(rawArticleId);
        JSONArray versions = new JSONArray();
        File dir = versionDir(articleId);
        File[] files = dir.listFiles((d, name) -> name.endsWith(".txt"));
        if (files != null) {
            List<File> list = new ArrayList<>();
            Collections.addAll(list, files);
            list.sort((a, b) -> Long.compare(b.lastModified(), a.lastModified()));
            for (File file : list) {
                try {
                    String name = file.getName();
                    String id = name.substring(0, name.length() - 4);
                    JSONObject item = new JSONObject();
                    item.put("id", id);
                    item.put("ts", file.lastModified());
                    item.put("reason", readMeta(articleId, id));
                    item.put("size", file.length());
                    item.put("preview", compactPreview(readPrefix(file, 520)));
                    versions.put(item);
                } catch (Exception ignored) { }
            }
        }

        JSONObject out = new JSONObject();
        try {
            out.put("versions", versions);
            out.put("articleBytes", directorySize(dir));
            out.put("totalBytes", versionUsageBytes());
            out.put("limitBytes", VERSION_LIMIT_BYTES);
        } catch (Exception ignored) { }
        return out.toString();
    }

    public synchronized String loadVersion(String rawArticleId, String rawVersionId) {
        String articleId = safeId(rawArticleId);
        String versionId = safeId(rawVersionId);
        if (articleId.isEmpty() || versionId.isEmpty()) return "";
        try { return ArticleStore.readUtf8(versionTextFile(articleId, versionId)); } catch (Exception e) { return ""; }
    }

    public synchronized boolean deleteVersion(String rawArticleId, String rawVersionId) {
        String articleId = safeId(rawArticleId);
        String versionId = safeId(rawVersionId);
        if (articleId.isEmpty() || versionId.isEmpty()) return false;
        boolean a = deleteIfExists(versionTextFile(articleId, versionId));
        boolean b = deleteIfExists(versionMetaFile(articleId, versionId));
        return a && b;
    }

    public synchronized int deleteVersionsOlderThan(String rawArticleId, long cutoff) {
        String articleId = safeId(rawArticleId);
        if (articleId.isEmpty()) return 0;
        File dir = versionDir(articleId);
        File[] files = dir.listFiles((d, name) -> name.endsWith(".txt"));
        if (files == null) return 0;
        int count = 0;
        for (File file : files) {
            if (file.lastModified() >= cutoff) continue;
            String id = file.getName().substring(0, file.getName().length() - 4);
            if (deleteVersion(articleId, id)) count++;
        }
        return count;
    }

    public synchronized int deleteAllVersions(String rawArticleId) {
        String articleId = safeId(rawArticleId);
        if (articleId.isEmpty()) return 0;
        File dir = versionDir(articleId);
        File[] files = dir.listFiles((d, name) -> name.endsWith(".txt"));
        int count = files == null ? 0 : files.length;
        deleteRecursively(dir);
        return count;
    }

    public synchronized String versionUsageJson(String rawArticleId) {
        JSONObject out = new JSONObject();
        try {
            String articleId = safeId(rawArticleId);
            out.put("articleBytes", directorySize(versionDir(articleId)));
            out.put("totalBytes", versionUsageBytes());
            out.put("limitBytes", VERSION_LIMIT_BYTES);
        } catch (Exception ignored) { }
        return out.toString();
    }

    private void ensureVersionCapacity(long incomingBytes) {
        if (versionUsageBytes() + incomingBytes <= VERSION_LIMIT_BYTES) return;
        List<File> automatic = new ArrayList<>();
        collectAutomaticVersionFiles(versionsDir, automatic);
        automatic.sort(Comparator.comparingLong(File::lastModified));
        for (File textFile : automatic) {
            if (versionUsageBytes() + incomingBytes <= VERSION_LIMIT_BYTES) break;
            File meta = new File(textFile.getParentFile(), textFile.getName().replace(".txt", ".meta"));
            deleteIfExists(textFile);
            deleteIfExists(meta);
        }
    }

    private void collectAutomaticVersionFiles(File dir, List<File> out) {
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File file : files) {
            if (file.isDirectory()) {
                collectAutomaticVersionFiles(file, out);
            } else if (file.getName().endsWith(".txt")) {
                File meta = new File(file.getParentFile(), file.getName().replace(".txt", ".meta"));
                String reason = "";
                try { reason = ArticleStore.readUtf8(meta); } catch (Exception ignored) { }
                if (reason.startsWith("Авто")) out.add(file);
            }
        }
    }

    private File newestVersionFile(File dir) {
        File[] files = dir.listFiles((d, name) -> name.endsWith(".txt"));
        if (files == null || files.length == 0) return null;
        File newest = files[0];
        for (File file : files) if (file.lastModified() > newest.lastModified()) newest = file;
        return newest;
    }

    private String readMeta(String articleId, String versionId) {
        try {
            String value = ArticleStore.readUtf8(versionMetaFile(articleId, versionId)).trim();
            return value.isEmpty() ? "Версия" : value;
        } catch (Exception e) {
            return "Версия";
        }
    }

    private String sanitizeReason(String value) {
        String s = value == null ? "Версия" : value.replace("\\n", " ").replace("\\r", " ").trim();
        if (s.isEmpty()) s = "Версия";
        return s.length() > 60 ? s.substring(0, 60) : s;
    }

    private String deriveTitle(String text) {
        if (text == null) return "Без названия";
        String[] lines = text.split("\\r?\\n");
        for (String raw : lines) {
            String line = raw.trim();
            if (line.isEmpty()) continue;
            line = line.replaceFirst("^\\s*(?:#{1,6}|>|[-*+]|\\d+[.)])\\s*", "");
            line = line.replaceAll("\\[([^\\]]+)\\]\\([^)]*\\)", "$1");
            line = line.replaceAll("[*_~`#]", "");
            line = line.replaceAll("\\s+", " ").trim();
            if (line.isEmpty()) continue;
            return line.length() > 72 ? line.substring(0, 72) + "…" : line;
        }
        return "Без названия";
    }

    private String compactPreview(String text) {
        String s = text == null ? "" : text.replaceAll("\\s+", " ").trim();
        if (s.length() > 150) s = s.substring(0, 150) + "…";
        return s;
    }

    private String safeId(String raw) {
        String value = raw == null ? "" : raw.trim();
        return ArticleStore.validId(value) ? value : "";
    }

    private File versionDir(String articleId) { return new File(versionsDir, safeId(articleId)); }
    private File versionTextFile(String articleId, String versionId) { return new File(versionDir(articleId), safeId(versionId) + ".txt"); }
    private File versionMetaFile(String articleId, String versionId) { return new File(versionDir(articleId), safeId(versionId) + ".meta"); }

    private long versionUsageBytes() { return directorySize(versionsDir); }

    private long directorySize(File file) {
        if (file == null || !file.exists()) return 0L;
        if (file.isFile()) return file.length();
        long total = 0L;
        File[] children = file.listFiles();
        if (children != null) for (File child : children) total += directorySize(child);
        return total;
    }

    private String readPrefix(File file, int maxBytes) throws Exception {
        if (file == null || !file.exists()) return "";
        try (BufferedInputStream in = new BufferedInputStream(new FileInputStream(file));
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[1024];
            int total = 0;
            while (total < maxBytes) {
                int n = in.read(buffer, 0, Math.min(buffer.length, maxBytes - total));
                if (n < 0) break;
                out.write(buffer, 0, n);
                total += n;
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private boolean deleteIfExists(File file) { return file == null || !file.exists() || file.delete(); }

    private void deleteRecursively(File file) {
        if (file == null || !file.exists()) return;
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) for (File child : children) deleteRecursively(child);
        }
        file.delete();
    }
}
