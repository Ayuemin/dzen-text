import ru.dzenprep.texteditor.ExportSnapshots;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;

/**
 * Тесты снимков экспорта: привязка к операции, контроль целостности и отказ от
 * записи при потерянном или повреждённом снимке.
 *
 * Запуск (CI): javac ExportSnapshots.java ExportSnapshotsTest.java && java ExportSnapshotsTest
 */
public final class ExportSnapshotsTest {
    private static int passed = 0;
    private static int failed = 0;

    public static void main(String[] args) throws Exception {
        Path temp = Files.createTempDirectory("export-snapshots");
        File cache = temp.toFile();
        ExportSnapshots exports = new ExportSnapshots(cache);

        byte[] article = "# Заголовок\r\n\r\nТекст статьи 🙂\r\n".getBytes(StandardCharsets.UTF_8);
        ExportSnapshots.Op op = exports.create(ExportSnapshots.KIND_ARTICLE, "Статья.md", article);
        check("create succeeds", op.ok());
        check("kind is article", ExportSnapshots.KIND_ARTICLE.equals(op.kind));
        check("size matches", op.bytes == article.length);
        check("sha is recorded", op.sha256 != null && op.sha256.length() == 64);

        ExportSnapshots.Op loaded = exports.load(op.id);
        check("snapshot loads", loaded != null);
        check("loaded kind matches", loaded != null && ExportSnapshots.KIND_ARTICLE.equals(loaded.kind));
        check("loaded name matches", loaded != null && "Статья.md".equals(loaded.name));
        byte[] read = exports.readBytes(loaded);
        check("bytes round-trip", read != null && Arrays.equals(article, read));

        // Отчёт и статья не должны перепутаться: тип приходит из записи.
        ExportSnapshots.Op report = exports.create(ExportSnapshots.KIND_REPORT, "Отчёт.txt",
                "Отчёт".getBytes(StandardCharsets.UTF_8));
        check("report kind is report", ExportSnapshots.KIND_REPORT.equals(report.kind));
        check("report and article have different ids", !report.id.equals(op.id));

        // Повреждение снимка: размер и хеш не совпадают — загрузка и чтение
        // обязаны отказать, чтобы результат не записался молча.
        File snapshot = new File(exports.directory(), op.id + ".snapshot");
        Files.write(snapshot.toPath(), "подменённый текст".getBytes(StandardCharsets.UTF_8));
        check("corrupted snapshot does not load", exports.load(op.id) == null);
        check("corrupted snapshot has no bytes", exports.readBytes(loaded) == null);

        // Потерянный снимок при целом мета-файле.
        snapshot.delete();
        check("missing snapshot does not load", exports.load(op.id) == null);
        check("missing snapshot has no bytes", exports.readBytes(loaded) == null);

        // Одна незавершённая операция.
        exports.setPendingId(report.id);
        check("pending id is stored", report.id.equals(exports.pendingId()));
        exports.setPendingId("");
        check("pending id is cleared", "".equals(exports.pendingId()));

        // Уборка осиротевших снимков: запись без мета-файла и старая запись.
        File orphan = new File(exports.directory(), "x_orphan.snapshot");
        Files.write(orphan.toPath(), "осиротевший".getBytes(StandardCharsets.UTF_8));
        orphan.setLastModified(System.currentTimeMillis() - 48L * 60L * 60L * 1000L);
        int removed = exports.cleanupOrphans(24L * 60L * 60L * 1000L, report.id);
        check("orphan snapshot is removed", !orphan.exists());
        check("cleanup reports removals", removed >= 1);
        check("kept operation survives cleanup", exports.load(report.id) != null);

        exports.delete(report.id);
        check("delete removes meta", !new File(exports.directory(), report.id + ".meta").exists());
        check("deleted operation does not load", exports.load(report.id) == null);

        System.out.println("ExportSnapshotsTest: " + passed + " passed, " + failed + " failed");
        if (failed > 0) System.exit(1);
    }

    private static void check(String name, boolean condition) {
        if (condition) {
            passed++;
        } else {
            failed++;
            System.out.println("FAIL: " + name);
        }
    }
}
