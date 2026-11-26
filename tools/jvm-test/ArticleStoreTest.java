import ru.dzenprep.texteditor.ArticleStore;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Поведенческие тесты файлового хранилища статей на обычной JVM.
 *
 * Проверяют ровно те исходы, из-за которых в v1.11.0 ошибка чтения
 * превращалась в пустой документ: пустой файл, отсутствующий файл, ошибка
 * чтения, устаревшая ревизия и восстановление после аварийной записи.
 *
 * Запуск (CI): javac ArticleStore.java ArticleStoreTest.java && java ArticleStoreTest
 */
public final class ArticleStoreTest {
    private static int passed = 0;
    private static int failed = 0;

    public static void main(String[] args) throws Exception {
        Path temp = Files.createTempDirectory("article-store");
        File root = temp.toFile();
        ArticleStore store = new ArticleStore(root);

        ArticleStore.CreateResult created = store.create();
        check("create returns ok", "ok".equals(created.status));
        check("create returns id", created.id != null && created.id.startsWith("a_"));

        ArticleStore.ReadResult empty = store.read(created.id);
        check("empty document reads as ok", "ok".equals(empty.status));
        check("empty document has empty text", "".equals(empty.text));
        check("empty document has revision", empty.revision != null && !empty.revision.isEmpty());

        ArticleStore.SaveResult saved = store.save(created.id, empty.revision, "Привет, мир");
        check("save on current revision is ok", "ok".equals(saved.status));
        check("saved text is readable", "Привет, мир".equals(store.read(created.id).text));
        check("save returns new revision", saved.revision != null && !saved.revision.equals(empty.revision));

        ArticleStore.SaveResult stale = store.save(created.id, empty.revision, "Старая редакция");
        check("stale revision is a conflict", "conflict".equals(stale.status));
        check("stale write does not overwrite", "Привет, мир".equals(store.read(created.id).text));

        ArticleStore.ReadResult current = store.read(created.id);
        ArticleStore.SaveResult cleared = store.save(created.id, current.revision, "");
        check("deliberate empty text is saved", "ok".equals(cleared.status));
        check("deliberate empty text stays empty", "".equals(store.read(created.id).text));

        check("unknown document is not_found", "not_found".equals(store.read("a_missing").status));
        check("save never creates a missing document",
                "missing".equals(store.save("a_missing", "1-2-3", "x").status));
        check("save does not create the file",
                !store.fileFor("a_missing").exists());

        // Каталог вместо файла статьи: FileInputStream падает, чтение обязано
        // вернуть read_error, а запись — отказаться, не затирая «непрочитанное».
        File broken = store.fileFor("a_broken");
        if (!broken.mkdirs()) throw new IllegalStateException("mkdir failed");
        check("unreadable document is read_error", "read_error".equals(store.read("a_broken").status));
        check("write over unreadable document is refused",
                "write_error".equals(store.save("a_broken", "", "x").status));

        // Восстановление: полностью записанный .tmp подхватывается, если
        // оригинала нет, и удаляется, если оригинал цел.
        File articles = new File(root, "articles");
        File recovered = new File(articles, "a_recover.txt");
        Files.write(new File(articles, "a_recover.txt.tmp").toPath(), "из tmp".getBytes(StandardCharsets.UTF_8));
        ArticleStore.recoverAtomicFiles(root);
        check("tmp is promoted when original is missing", recovered.exists());
        check("promoted text is intact", "из tmp".equals(ArticleStore.readUtf8(recovered)));

        File kept = new File(articles, "a_keep.txt");
        Files.write(kept.toPath(), "оригинал".getBytes(StandardCharsets.UTF_8));
        Files.write(new File(articles, "a_keep.txt.tmp").toPath(), "лишний".getBytes(StandardCharsets.UTF_8));
        ArticleStore.recoverAtomicFiles(root);
        check("tmp is dropped when original exists", "оригинал".equals(ArticleStore.readUtf8(kept)));

        File backupOnly = new File(articles, "a_bak.txt.bak");
        Files.write(backupOnly.toPath(), "из bak".getBytes(StandardCharsets.UTF_8));
        ArticleStore.recoverAtomicFiles(root);
        check("bak is restored when original is missing",
                "из bak".equals(ArticleStore.readUtf8(new File(articles, "a_bak.txt"))));

        System.out.println("ArticleStoreTest: " + passed + " passed, " + failed + " failed");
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
