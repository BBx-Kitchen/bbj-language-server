package com.basis.bbj.intellij.debug;

import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Which text a debug hover evaluates, for BBj. LSP4IJ's default takes Java identifier
 * characters only, so hovering over {@code cust!} evaluated {@code cust} (another, numeric
 * variable) and {@code qty} in {@code qty[i]} the whole array. The rules are those of the
 * VS Code extension ({@code bbj-vscode/src/debug/hover-expression.ts}), with the same tests:
 * <ul>
 * <li>the word under the mouse, with its type suffix ({@code $ % !});</li>
 * <li>fields to the left belong to it: {@code item$} in {@code line.item$} gives
 *     {@code line.item$};</li>
 * <li>subscripts to the right belong to it: {@code qty} in {@code qty[i]} gives {@code qty[i]};</li>
 * <li>nothing inside a string literal or a REM comment, nothing for a call.</li>
 * </ul>
 * The server evaluates a hover only when it contains no call (parentheses), so a subscript
 * with a call falls back to the plain variable. Plain Java, unit-tested directly.
 */
public final class BbjHoverExpression {

    /** The text a hover evaluates and where it is on the line ({@code end} exclusive). */
    public record Range(int start, int end, @NotNull String text) {
    }

    private static final Pattern WORD = Pattern.compile("[A-Za-z_][A-Za-z0-9_]*[$%!]?");
    private static final Pattern PLAIN_NAME = Pattern.compile("[A-Za-z_][A-Za-z0-9_]*");
    private static final Pattern REM = Pattern.compile("rem\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern BEFORE_REM = Pattern.compile("[\\s;:]*(\\d+\\s+)?");
    private static final Pattern CALL_FOLLOWS = Pattern.compile("\\s*\\(");

    private BbjHoverExpression() {
    }

    private static boolean isNameChar(char c) {
        return c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9'
            || c == '_' || c == '$' || c == '%' || c == '!';
    }

    private static boolean isNameStart(char c) {
        return c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c == '_';
    }

    private static char charAt(String s, int i) {
        return i >= 0 && i < s.length() ? s.charAt(i) : '\0';
    }

    /** True if offset {@code p_at} is inside a "..." literal, a '...' mnemonic, or after a REM. */
    static boolean inStringOrComment(@NotNull String p_line, int p_at) {
        char open = 0; // the open quote character, 0 outside
        for (int i = 0; i < p_at; i++) {
            char c = p_line.charAt(i);
            if (c == '"' && open != '\'') {
                open = open != 0 ? 0 : '"';
            } else if (c == '\'' && open != '"') {
                open = open != 0 ? 0 : '\''; // mnemonic, 'CS'
            } else if (open == 0 && REM.matcher(p_line).region(i, p_line.length()).lookingAt()
                && (i == 0 || " \t;:".indexOf(p_line.charAt(i - 1)) >= 0)
                && BEFORE_REM.matcher(p_line.substring(0, i).replaceFirst("^.*;", "")).matches()) {
                return true;
            }
        }
        return open != 0;
    }

    /** The [...] starting at {@code p_at} (balanced, no strings inside), or null. */
    private static @Nullable String subscriptAt(@NotNull String p_line, int p_at) {
        if (charAt(p_line, p_at) != '[') {
            return null;
        }
        int depth = 0;
        for (int i = p_at; i < p_line.length(); i++) {
            char c = p_line.charAt(i);
            if (c == '"') {
                return null;
            }
            if (c == '[') {
                depth++;
            } else if (c == ']' && --depth == 0) {
                return p_line.substring(p_at, i + 1);
            }
        }
        return null;
    }

    /**
     * The expression to evaluate for a hover at character {@code p_ch} of {@code p_line},
     * or null when there is nothing to evaluate.
     */
    public static @Nullable Range at(@NotNull String p_line, int p_ch) {
        if (p_ch < 0 || p_ch > p_line.length()) {
            return null;
        }
        // The word under the mouse.
        int start = p_ch;
        while (start > 0 && isNameChar(p_line.charAt(start - 1))) {
            start--;
        }
        while (start < p_ch && !isNameStart(p_line.charAt(start))) {
            start++;
        }
        Matcher m = WORD.matcher(p_line).region(start, p_line.length());
        if (!m.lookingAt()) {
            return null;
        }
        String word = m.group();
        if (p_ch < start || p_ch > start + word.length()) {
            return null;
        }
        if (inStringOrComment(p_line, start)) {
            return null;
        }
        // Glued to a digit or $: part of a literal such as $0D0A$ or 1E5, not a name.
        char before = charAt(p_line, start - 1);
        if (before >= '0' && before <= '9' || before == '$') {
            return null;
        }
        int end = start + word.length();
        // A name without a type suffix followed by a field (line in line.item$) is the
        // record of a templated string (line$), not the numeric variable line: show nothing
        // rather than a wrong value.
        if (PLAIN_NAME.matcher(word).matches() && charAt(p_line, end) == '.' && before != '.') {
            return null;
        }
        // A word followed by "(": a function or method call, nothing to show; except a
        // string variable, where name$(1,3) is a substring: show name$.
        if (CALL_FOLLOWS.matcher(p_line).region(end, p_line.length()).lookingAt()) {
            if (!word.endsWith("$") || before == '.') {
                return null;
            }
            return new Range(start, end, word);
        }

        // Fields to the left: a.b.c (and a[1].b).
        for (;;) {
            if (charAt(p_line, start - 1) != '.') {
                break;
            }
            int j = start - 1;
            // After a call (a.b(1).c) the value depends on the call: nothing to show.
            if (charAt(p_line, j - 1) == ')') {
                return null;
            }
            if (charAt(p_line, j - 1) == ']') {
                // a subscript before the dot: find its [
                int depth = 0;
                int k = j - 1;
                for (; k >= 0; k--) {
                    char c = p_line.charAt(k);
                    if (c == ']') {
                        depth++;
                    } else if (c == '[' && --depth == 0) {
                        break;
                    }
                }
                if (k < 0) {
                    break;
                }
                j = k;
            }
            int w = j;
            while (w > 0 && isNameChar(p_line.charAt(w - 1))) {
                w--;
            }
            if (w == j || !isNameStart(p_line.charAt(w))) {
                break;
            }
            start = w;
        }

        // A field of a custom class (#Orders) is not the plain variable Orders, which the
        // server would evaluate instead: show nothing.
        if (charAt(p_line, start - 1) == '#') {
            return null;
        }

        // Subscripts to the right, unless they contain a call.
        for (;;) {
            String s = subscriptAt(p_line, end);
            if (s == null || s.contains("(")) {
                break;
            }
            end += s.length();
        }
        return new Range(start, end, p_line.substring(start, end));
    }
}
