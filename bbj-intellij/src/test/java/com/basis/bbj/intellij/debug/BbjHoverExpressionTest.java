package com.basis.bbj.intellij.debug;

import com.intellij.openapi.editor.impl.DocumentImpl;
import com.intellij.openapi.util.TextRange;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

/** The cases of the VS Code extension's test/debug-hover-expression.test.ts, unchanged. */
class BbjHoverExpressionTest {

    // line, text under the mouse (first occurrence, mouse on its 2nd char), expected
    static Stream<Arguments> cases() {
        return Stream.of(
            Arguments.of("line.amount = fnamount(qty[i], price[i])", "qty", "qty[i]"),
            Arguments.of("line.amount = fnamount(qty[i], price[i])", "price", "price[i]"),
            Arguments.of("line.amount = fnamount(qty[i], price[i])", "i]", "i"),
            Arguments.of("line.amount = fnamount(qty[i], price[i])", "amount", "line.amount"),
            Arguments.of("line.amount = fnamount(qty[i], price[i])", "line", null),
            Arguments.of("line.amount = fnamount(qty[i], price[i])", "fnamount", null),
            Arguments.of("  line.item$ = \"item-\" + str(i)", "item$", "line.item$"),
            Arguments.of("  line.item$ = \"item-\" + str(i)", "str", null),
            Arguments.of("  line.item$ = \"item-\" + str(i)", "tem-", null),
            Arguments.of("  items!.addItem(line.item$)", "items!", "items!"),
            Arguments.of("  items!.addItem(line.item$)", "addItem", null),
            Arguments.of("x = grid[i, j+1] + grid[k]", "grid", "grid[i, j+1]"),
            Arguments.of("x = m[i][j]", "m[", "m[i][j]"),
            Arguments.of("x = qty[fnidx(i)]", "qty", "qty"),
            Arguments.of("x = order!.lines![2].qty", "qty", "order!.lines![2].qty"),
            Arguments.of("x = order!.lines![2].qty", "lines!", "order!.lines![2]"),
            Arguments.of("print name$(1,3)", "name$", "name$"),
            Arguments.of("rem qty[i] is the quantity", "qty", null),
            Arguments.of("x = 1; rem qty[i] here", "qty", null),
            Arguments.of("remaining = 3", "remaining", "remaining"),
            Arguments.of("total% = count% * 2", "count%", "count%"),
            Arguments.of("x = 42", "42", null),
            // show nothing rather than a wrong variable
            Arguments.of("    #Orders = #Orders + 1", "Orders", null),
            Arguments.of("x = a!.b(1).c", "c", null),
            Arguments.of("print $0D0A$", "D0A", null),
            Arguments.of("print 'CS', x", "CS", null),
            Arguments.of("print 'CS', x", "x", "x"),
            Arguments.of("x = order!.total", "total", "order!.total"),
            Arguments.of("x = order!.total", "order!", "order!"),
            // the IntelliJ report: an object variable, not the numeric variable of the same name
            Arguments.of("cust! = new Customer()", "cust!", "cust!"));
    }

    @ParameterizedTest(name = "{1} in \"{0}\" gives {2}")
    @MethodSource("cases")
    void hoverText(String p_line, String p_under, String p_want) {
        int at = p_line.indexOf(p_under) + 1;
        BbjHoverExpression.Range got = BbjHoverExpression.at(p_line, at);
        assertEquals(p_want, got == null ? null : got.text());
        if (got != null) {
            assertEquals(got.text(), p_line.substring(got.start(), got.end()));
        }
    }

    @Test
    void rangeInDocumentCoordinates() {
        DocumentImpl doc = new DocumentImpl("x = 1\nline.amount = fnamount(qty[i], price[i])\n");
        String text = doc.getCharsSequence().toString();
        TextRange r = BbjDebugAdapterVariableSupport.hoverRange(doc, text.indexOf("qty") + 1);
        assertEquals("qty[i]", r == null ? null : r.substring(text));
        assertNull(BbjDebugAdapterVariableSupport.hoverRange(doc, text.indexOf("fnamount") + 1));
    }

    @Test
    void outsideTheLine() {
        assertNull(BbjHoverExpression.at("x = 1", -1));
        assertNull(BbjHoverExpression.at("x = 1", 99));
        assertNull(BbjHoverExpression.at("", 0));
    }
}
