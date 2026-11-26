package ru.dzenprep.texteditor;

import java.io.File;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Снимки экспорта статьи и отчёта.
 *
 * Текст больше не живёт в поле Activity: до открытия системного диалога он
 * записывается в приватный кэш вместе с размером и SHA-256. После пересоздания
 * Activity (или процесса) результат пишется только если снимок найден, размер и
 * контрольная сумма совпали, а тип операции совпадает с запрошенным.
 *
 * Каталог лежит в cacheDir: он не попадает в резервные копии Android, а
 * осиротевшие снимки убираются по возрасту.
 */
public final class ExportSnapshots {
    public static final String KIND_ARTICLE = "article";
    public static final String KIND_REPORT = "report";
    public static final String KIND_SPELL_DICT = "spell_dict";
    public static final String KIND_ARCHIVE = "archive";

    public static final String ACTION_WRITE = "write";
    public static final String ACTION_CANCEL = "cancel";
    public static final String ACTION_ERROR = "error";

    /**
     * Решение по результату системного диалога до любой записи. Отмена не
     * пишет ничего; потерянный снимок или чужой тип операции — ошибка, а не
     * пустой файл.
     */
    public static String[] decide(boolean okResult, boolean hasUri, Op op, String expectedKind) {
        if (!okResult || !hasUri) return new String[]{ACTION_CANCEL, ""};
        if (op == null || op.error != null) {
            return new String[]{ACTION_ERROR, "Снимок экспорта потерян или повреждён. Файл не записан, повторите экспорт."};
        }
        if (expectedKind != null && !expectedKind.equals(op.kind)) {
            return new String[]{ACTION_ERROR, "Операция экспорта относится к другому типу файла. Файл не записан."};
        }
        return new String[]{ACTION_WRITE, ""};
    }

    public static final class Op {
        public final String id;
        public final String kind;
        public final String name;
        public final String sha256;
        public final long bytes;
        public final long createdAt;
        public final String error;

        Op(String id, String kind, String name, String sha256, long bytes, long createdAt, String error) {
            this.id = id;
            this.kind = kind;
            this.name = name;
            this.sha256 = sha256;
            this.bytes = bytes;
            this.createdAt = createdAt;
            this.error = error;
        }

        public boolean ok() { return error == null; }
    }

    private final File dir;

    public ExportSnapshots(File cacheDir) {
        dir = new File(cacheDir, "exports");
        dir.mkdirs();
    }

    public File directory() { return dir; }

    public Op create(String kind, String name, byte[] bytes) {
        byte[] data = bytes == null ? new byte[0] : bytes;
        String id = "x_" + System.currentTimeMillis() + "_" + UUID.randomUUID().toString().substring(0, 8);
        long now = System.currentTimeMillis();
        String sha = sha256(data);
        try {
            ArticleStore.writeBytes(new File(dir, id + ".snapshot"), data);
            ArticleStore.writeAtomic(new File(dir, id + ".name"), name == null ? "" : name);
            String meta = "id=" + id
                    + "\nkind=" + (kind == null ? "" : kind)
                    + "\nbytes=" + data.length
                    + "\nsha256=" + sha
                    + "\ncreated=" + now + "\n";
            ArticleStore.writeAtomic(new File(dir, id + ".meta"), meta);
            return new Op(id, kind, name == null ? "" : name, sha, data.length, now, null);
        } catch (Exception e) {
            delete(id);
            return new Op(id, kind, name, "", 0, now, "io");
        }
    }

    /** Возвращает операцию только если запись и снимок целы. */
    public Op load(String id) {
        if (id == null || !id.matches("[A-Za-z0-9_-]{1,64}")) return null;
        File meta = new File(dir, id + ".meta");
        File snapshot = new File(dir, id + ".snapshot");
        if (!meta.exists() || !snapshot.exists()) return null;
        try {
            Map<String, String> fields = parse(ArticleStore.readUtf8(meta));
            String storedSha = fields.get("sha256");
            long bytes = Long.parseLong(fields.containsKey("bytes") ? fields.get("bytes") : "-1");
            if (storedSha == null || bytes < 0) return null;
            if (snapshot.length() != bytes) return null;
            byte[] data = readAll(snapshot);
            if (data == null || data.length != bytes) return null;
            if (!sha256(data).equals(storedSha)) return null;
            String name = ArticleStore.readUtf8(new File(dir, id + ".name"));
            return new Op(id, fields.get("kind"), name, storedSha, bytes,
                    parseLong(fields.get("created")), null);
        } catch (Exception e) {
            return null;
        }
    }

    /** Байты для записи в целевой поток; null, если снимок повреждён. */
    public byte[] readBytes(Op op) {
        if (op == null || op.error != null) return null;
        byte[] data = readAll(new File(dir, op.id + ".snapshot"));
        if (data == null || data.length != op.bytes) return null;
        if (!sha256(data).equals(op.sha256)) return null;
        return data;
    }

    public void delete(String id) {
        if (id == null || !id.matches("[A-Za-z0-9_-]{1,64}")) return;
        deleteIfExists(new File(dir, id + ".snapshot"));
        deleteIfExists(new File(dir, id + ".name"));
        deleteIfExists(new File(dir, id + ".meta"));
    }

    /** Одна незавершённая операция: статья и отчёт не могут перепутаться. */
    public String pendingId() {
        try {
            String id = ArticleStore.readUtf8(new File(dir, "pending")).trim();
            return id.matches("[A-Za-z0-9_-]{1,64}") ? id : "";
        } catch (Exception e) {
            return "";
        }
    }

    public void setPendingId(String id) {
        File pending = new File(dir, "pending");
        try {
            if (id == null || id.isEmpty()) deleteIfExists(pending);
            else ArticleStore.writeAtomic(pending, id);
        } catch (Exception ignored) { }
    }

    /** Убирает снимки без записи и записи старше maxAgeMs, кроме текущей. */
    public int cleanupOrphans(long maxAgeMs, String keepId) {
        File[] files = dir.listFiles();
        if (files == null) return 0;
        long cutoff = System.currentTimeMillis() - Math.max(0L, maxAgeMs);
        Map<String, Boolean> seen = new HashMap<>();
        int removed = 0;
        for (File file : files) {
            String name = file.getName();
            int dot = name.lastIndexOf('.');
            if (dot <= 0) continue;
            String id = name.substring(0, dot);
            String ext = name.substring(dot + 1);
            if (!ext.equals("meta") && !ext.equals("snapshot") && !ext.equals("name")) continue;
            if (id.equals(keepId)) continue;
            File meta = new File(dir, id + ".meta");
            boolean stale = file.lastModified() < cutoff;
            if (!meta.exists() || stale) {
                if (!seen.containsKey(id)) {
                    delete(id);
                    seen.put(id, Boolean.TRUE);
                    removed++;
                }
            }
        }
        return removed;
    }

    // --------------------------------------------------------------- utils ---

    private static Map<String, String> parse(String text) {
        Map<String, String> out = new HashMap<>();
        for (String line : String.valueOf(text == null ? "" : text).split("\n")) {
            int eq = line.indexOf('=');
            if (eq <= 0) continue;
            out.put(line.substring(0, eq), line.substring(eq + 1));
        }
        return out;
    }

    private static long parseLong(String value) {
        try { return Long.parseLong(String.valueOf(value).trim()); } catch (Exception e) { return 0L; }
    }

    private static byte[] readAll(File file) {
        try {
            if (file == null || !file.exists()) return null;
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            try (java.io.InputStream in = new java.io.FileInputStream(file)) {
                byte[] buffer = new byte[8192];
                int n;
                while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
            }
            return out.toByteArray();
        } catch (Exception e) {
            return null;
        }
    }

    private static String sha256(byte[] data) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] hash = digest.digest(data == null ? new byte[0] : data);
            StringBuilder sb = new StringBuilder(hash.length * 2);
            for (byte b : hash) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private static void deleteIfExists(File file) {
        if (file != null && file.exists()) file.delete();
    }
}
