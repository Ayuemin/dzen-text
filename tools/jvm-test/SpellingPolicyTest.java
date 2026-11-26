import ru.dzenprep.texteditor.SpellingPolicy;

import java.util.Arrays;
import java.util.List;

/**
 * Поведенческие тесты политики локальной орфографии на обычной JVM.
 *
 * Проверяют то, что не зависит от Android: какие слова вообще уходят в русский
 * словарь, как нормализуется личное слово, как разбирается JSON-массив слов и
 * как ограничивается пакет. Нативные вызовы Hunspell здесь не проверяются —
 * они проверяются сборкой APK и телефонной приёмкой.
 */
public final class SpellingPolicyTest {
    private static int passed = 0;

    public static void main(String[] args) {
        acceptsRussianWords();
        rejectsNonSpellingTokens();
        normalizesUserWords();
        deduplicatesBatch();
        parsesJsonArrayTolerantly();
        limitsBatchSize();
        System.out.println("SpellingPolicyTest passed: " + passed + " проверок");
    }

    private static void acceptsRussianWords() {
        check(SpellingPolicy.isSafeRussianSpellToken("стотье"), "обычное русское слово");
        check(SpellingPolicy.isSafeRussianSpellToken("ёлка"), "слово с ё");
        check(SpellingPolicy.isSafeRussianSpellToken("какой-то"), "дефисное слово");
        check(SpellingPolicy.isSafeRussianSpellToken("  ашипка  "), "слово с пробелами по краям");
    }

    private static void rejectsNonSpellingTokens() {
        check(!SpellingPolicy.isSafeRussianSpellToken("VPN"), "латиница не проверяется русским словарём");
        check(!SpellingPolicy.isSafeRussianSpellToken("iPhone15"), "смешение алфавитов и цифры");
        check(!SpellingPolicy.isSafeRussianSpellToken("40"), "число");
        check(!SpellingPolicy.isSafeRussianSpellToken("МЧС"), "аббревиатура");
        check(!SpellingPolicy.isSafeRussianSpellToken("я"), "однобуквенное слово");
        check(!SpellingPolicy.isSafeRussianSpellToken(""), "пустое слово");
        check(!SpellingPolicy.isSafeRussianSpellToken(null), "null");
        StringBuilder longWord = new StringBuilder();
        for (int i = 0; i < 90; i++) longWord.append('а');
        check(!SpellingPolicy.isSafeRussianSpellToken(longWord.toString()), "слишком длинное слово");
    }

    private static void normalizesUserWords() {
        check("Ёлка".equals(SpellingPolicy.normalizeUserWord("Ёлка")), "регистр личного слова сохраняется");
        check("ёлка-палка".equals(SpellingPolicy.normalizeUserWord(" ёлка-палка ")), "дефис в личном слове");
        check("".equals(SpellingPolicy.normalizeUserWord("два слова")), "фраза не становится словом");
        check("".equals(SpellingPolicy.normalizeUserWord("123")), "число не становится словом");
        check("".equals(SpellingPolicy.normalizeUserWord("")), "пустое личное слово отклонено");
    }

    private static void deduplicatesBatch() {
        List<String> words = SpellingPolicy.batchWords(Arrays.asList("стотье", "стотье", "VPN", "ашипка", "40", "  "));
        check(words.size() == 2, "в пакете остались только уникальные русские слова: " + words);
        check(words.get(0).equals("стотье") && words.get(1).equals("ашипка"), "порядок появления сохранён: " + words);
    }

    private static void parsesJsonArrayTolerantly() {
        List<String> words = SpellingPolicy.parseWordArray("[\"стотье\",\"ашипка\",\"ёлка\"]");
        check(words.size() == 3, "простой массив разобран");
        check(words.get(2).equals("ёлка"), "кириллица не искажена");
        List<String> escaped = SpellingPolicy.parseWordArray("[\"a\\\"b\",\"c\\\\d\"]");
        check(escaped.size() == 2 && escaped.get(0).equals("a\"b"), "экранирование кавычек");
        check(SpellingPolicy.parseWordArray("не json").isEmpty(), "мусор не превращается в слова");
        check(SpellingPolicy.parseWordArray(null).isEmpty(), "null не ломает разбор");
    }

    private static void limitsBatchSize() {
        String[] many = new String[SpellingPolicy.MAX_BATCH_WORDS + 500];
        String alphabet = "абвгдежзиклмнопрстуфхцчшщэюя";
        for (int i = 0; i < many.length; i++) {
            int a = i % alphabet.length();
            int b = (i / alphabet.length()) % alphabet.length();
            int c = (i / (alphabet.length() * alphabet.length())) % alphabet.length();
            many[i] = "слово" + alphabet.charAt(a) + alphabet.charAt(b) + alphabet.charAt(c);
        }
        List<String> words = SpellingPolicy.batchWords(Arrays.asList(many));
        check(words.size() == SpellingPolicy.MAX_BATCH_WORDS, "пакет ограничен сверху: " + words.size());
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
        passed++;
    }
}
