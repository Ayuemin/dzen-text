package ru.dzenprep.texteditor;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;

/**
 * Чистая логика проверки орфографии без зависимостей от Android.
 *
 * Здесь решается, какое слово вообще имеет смысл отправлять в русский словарь,
 * как нормализуется слово личного словаря и как разбирается JSON-массив слов от
 * интерфейса. Класс не зависит от android.*, поэтому его поведение проверяется
 * обычным JVM-тестом в CI.
 */
public final class SpellingPolicy {
    public static final int MAX_WORD_LENGTH = 80;
    public static final int MAX_BATCH_WORDS = 20000;

    private SpellingPolicy() { }

    /**
     * Слово, которое стоит проверять по русскому словарю: только кириллица,
     * без цифр, без латиницы, не однобуквенное и не короткая аббревиатура.
     * Дефисные слова проверяются, но трактуются как рекомендация.
     */
    public static boolean isSafeRussianSpellToken(String raw) {
        String word = raw == null ? "" : raw.trim();
        if (word.isEmpty() || word.length() > MAX_WORD_LENGTH) return false;
        if (!word.matches(".*[А-Яа-яЁё].*")) return false;
        if (word.matches(".*[0-9].*")) return false;
        if (word.matches(".*[A-Za-z].*")) return false;
        if (word.matches("[А-Яа-яЁё]")) return false;
        if (word.matches("[А-ЯЁ]{2,12}(?:-[А-ЯЁ]{1,12})*")) return false;
        return word.matches("[А-Яа-яЁё]+(?:[-’'][А-Яа-яЁё]+)*");
    }

    /** Нормализация слова личного словаря. Пустая строка — слово отклонено. */
    public static String normalizeUserWord(String raw) {
        String word = raw == null ? "" : raw.trim();
        if (word.isEmpty() || word.length() > MAX_WORD_LENGTH) return "";
        if (!word.matches("(?iu)[a-zа-яё][a-zа-яё'’\\-]*")) return "";
        return word;
    }

    /**
     * Уникальные слова батча в порядке появления, без пустых, длинных и не
     * относящихся к русскому словарю. Ограничение по числу слов обязательно:
     * очередь не должна расти без предела при долгом наборе.
     */
    public static List<String> batchWords(List<String> raw) {
        LinkedHashSet<String> unique = new LinkedHashSet<>();
        if (raw != null) {
            for (String value : raw) {
                String word = value == null ? "" : value.trim();
                if (!isSafeRussianSpellToken(word)) continue;
                unique.add(word);
                if (unique.size() >= MAX_BATCH_WORDS) break;
            }
        }
        return new ArrayList<>(unique);
    }

    /**
     * Разбор JSON-массива строк без org.json: нужен и на JVM, и в Android.
     * Некорректные фрагменты пропускаются, а не превращаются в исключение.
     */
    public static List<String> parseWordArray(String json) {
        List<String> out = new ArrayList<>();
        String text = json == null ? "" : json;
        int i = 0;
        int length = text.length();
        while (i < length) {
            char c = text.charAt(i);
            if (c != '"') { i++; continue; }
            StringBuilder value = new StringBuilder();
            i++;
            boolean closed = false;
            while (i < length) {
                char ch = text.charAt(i);
                if (ch == '\\' && i + 1 < length) {
                    char next = text.charAt(i + 1);
                    switch (next) {
                        case 'n': value.append('\n'); break;
                        case 't': value.append('\t'); break;
                        case 'r': value.append('\r'); break;
                        case '"': value.append('"'); break;
                        case '\\': value.append('\\'); break;
                        case '/': value.append('/'); break;
                        case 'u':
                            if (i + 5 < length) {
                                try {
                                    value.append((char) Integer.parseInt(text.substring(i + 2, i + 6), 16));
                                    i += 4;
                                } catch (NumberFormatException ignored) { }
                            }
                            break;
                        default: value.append(next);
                    }
                    i += 2;
                    continue;
                }
                if (ch == '"') { closed = true; i++; break; }
                value.append(ch);
                i++;
            }
            if (closed && value.length() > 0) out.add(value.toString());
        }
        return out;
    }
}
