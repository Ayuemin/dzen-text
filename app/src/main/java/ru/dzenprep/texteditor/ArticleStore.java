package ru.dzenprep.texteditor;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/**
 * Файловое хранилище статей без зависимостей от Android.
 *
 * Здесь живёт то, что раньше было смешано с JSON-мостом: исходы чтения
 * (ok / not_found / read_error), ревизия снимка и атомарная запись. Класс
 * компилируется и тестируется обычной JVM, поэтому ошибку чтения можно
 * воспроизвести тестом, а не только на телефоне.
 */
public final class ArticleStore {
    public static final String OK = "ok";
    public static final String NOT_FOUND = "not_found";
    public static final String READ_ERROR = "read_error";
    public static final String CONFLICT = "conflict";
    public static final String MISSING = "missing";
    public static final String WRITE_ERROR = "write_error";

    public static final class ReadResult {
        public final String status;
        public final String text;
        public final String revision;
        public final String code;

        ReadResult(String status, String text, String revision, String code) {
            this.status = status;
            this.text = text;
            this.revision = revision;
            this.code = code;
        }
    }

    public static final class SaveResult {
        public final String status;
        public final String revision;
        public final String code;

        SaveResult(String status, String revision, String code) {
            this.status = status;
            this.revision = revision;
            this.code = code;
        }
    }

    public static final class CreateResult {
        public final String status;
        public final String id;
        public final String code;

        CreateResult(String status, String id, String code) {
            this.status = status;
            this.id = id;
            this.code = code;
        }
    }

    private final File articlesDir;

    public ArticleStore(File documentsRoot) {
        articlesDir = new File(documentsRoot, "articles");
        articlesDir.mkdirs();
    }

    public File fileFor(String id) {
        return new File(articlesDir, id + ".txt");
    }

    public static boolean validId(String id) {
        return id != null && id.matches("[A-Za-z0-9_-]{1,96}");
    }

    public String newId() {
        return "a_" + System.currentTimeMillis() + "_" + UUID.randomUUID().toString().substring(0, 8);
    }

    /** Читает документ и различает пустой файл, отсутствие файла и ошибку. */
    public ReadResult read(String id) {
        if (!validId(id)) return new ReadResult(NOT_FOUND, "", "", "");
        File file = fileFor(id);
        if (!file.exists()) return new ReadResult(NOT_FOUND, "", "", "");
        try {
            String text = readUtf8(file);
            return new ReadResult(OK, text, revisionOf(file, text), "");
        } catch (Exception e) {
            return new ReadResult(READ_ERROR, "", "", "io");
        }
    }

    /**
     * Записывает снимок только поверх той ревизии, которую видел автор.
     * Отсутствующий файл не создаётся: новый документ делает create().
     */
    public SaveResult save(String id, String expectedRevision, String text) {
        if (!validId(id)) return new SaveResult(WRITE_ERROR, "", "invalid_id");
        File file = fileFor(id);
        if (!file.exists()) return new SaveResult(MISSING, "", "");
        String current;
        try {
            current = readUtf8(file);
        } catch (Exception e) {
            // Не пишем, если не можем подтвердить ревизию: иначе ошибка чтения
            // превратится в перезапись непрочитанного документа.
            return new SaveResult(WRITE_ERROR, "", "read_before_write");
        }
        String currentRevision = revisionOf(file, current);
        if (expectedRevision == null || !expectedRevision.equals(currentRevision)) {
            return new SaveResult(CONFLICT, currentRevision, "");
        }
        String value = text == null ? "" : text;
        try {
            writeAtomic(file, value);
            file.setLastModified(System.currentTimeMillis());
            return new SaveResult(OK, revisionOf(file, value), "");
        } catch (Exception e) {
            return new SaveResult(WRITE_ERROR, "", "io");
        }
    }

    /** Создаёт новый пустой документ с новым идентификатором. */
    public CreateResult create() {
        String id = newId();
        try {
            writeAtomic(fileFor(id), "");
            return new CreateResult(OK, id, "");
        } catch (Exception e) {
            return new CreateResult(WRITE_ERROR, "", "io");
        }
    }

    public File[] listFiles() {
        File[] files = articlesDir.listFiles((dir, name) -> name.endsWith(".txt"));
        return files == null ? new File[0] : files;
    }

    /**
     * Ревизия — это снимок файла: время изменения, длина и хеш текста. Хеш
     * отличает две записи одной миллисекунды, а время — повторную запись того
     * же текста после правки.
     */
    public static String revisionOf(File file, String text) {
        String value = text == null ? "" : text;
        return file.lastModified() + "-" + value.length() + "-" + Integer.toHexString(value.hashCode());
    }

    // ---------------------------------------------------------------- I/O ----

    public static String readUtf8(File file) throws IOException {
        if (file == null || !file.exists()) return "";
        try (BufferedInputStream in = new BufferedInputStream(new FileInputStream(file));
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int n;
            while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    public static void writeAtomic(File file, String text) throws IOException {
        writeBytes(file, (text == null ? "" : text).getBytes(StandardCharsets.UTF_8));
    }

    public static void writeBytes(File file, byte[] bytes) throws IOException {
        File parent = file.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) throw new IOException("mkdir");
        File temp = new File(file.getAbsolutePath() + ".tmp");
        File backup = new File(file.getAbsolutePath() + ".bak");

        try (BufferedOutputStream out = new BufferedOutputStream(new FileOutputStream(temp))) {
            out.write(bytes);
            out.flush();
        }

        boolean hadOriginal = file.exists();
        if (backup.exists() && !backup.delete()) {
            temp.delete();
            throw new IOException("backup cleanup");
        }
        if (hadOriginal && !file.renameTo(backup)) {
            temp.delete();
            throw new IOException("backup original");
        }
        if (temp.renameTo(file)) {
            if (backup.exists()) backup.delete();
            return;
        }
        if (hadOriginal && backup.exists()) backup.renameTo(file);
        temp.delete();
        throw new IOException("replace");
    }

    /**
     * Восстанавливает файлы после аварийного завершения: сначала полностью
     * записанный .tmp, затем .bak, если оригинала нет.
     */
    public static void recoverAtomicFiles(File root) {
        File[] children = root == null ? null : root.listFiles();
        if (children == null) return;

        for (File child : children) {
            if (child.isDirectory()) recoverAtomicFiles(child);
        }

        children = root.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (child.isDirectory()) continue;
            String name = child.getName();
            if (!name.endsWith(".tmp")) continue;
            try {
                File target = new File(child.getParentFile(), name.substring(0, name.length() - 4));
                File backup = new File(target.getAbsolutePath() + ".bak");
                if (target.exists()) {
                    child.delete();
                } else if (child.renameTo(target)) {
                    if (backup.exists()) backup.delete();
                }
            } catch (Exception ignored) { }
        }

        children = root.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (child.isDirectory()) continue;
            String name = child.getName();
            if (!name.endsWith(".bak")) continue;
            try {
                File target = new File(child.getParentFile(), name.substring(0, name.length() - 4));
                if (target.exists()) child.delete();
                else child.renameTo(target);
            } catch (Exception ignored) { }
        }
    }
}
