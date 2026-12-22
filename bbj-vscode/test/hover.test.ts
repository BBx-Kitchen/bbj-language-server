import { EmptyFileSystem, LangiumDocument } from 'langium';
import { parseHelper } from 'langium/test';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { documentationHeader, javaTypeAdjust, methodSignature } from '../src/language/bbj-hover.js';
import { createBBjTestServices } from './bbj-test-module.js';
import { JavaMethod, JavaField, Model } from '../src/language/generated/ast.js';
import { initializeWorkspace } from './test-helper.js';

describe('hover helpers are robust against malformed Java data', () => {
    // Java data comes from the java-interop socket / javadoc JSON and can arrive with
    // fields missing (e.g. a no-arg method serialized without a `parameters` array).
    // Hover must never throw on such payloads.

    test('methodSignature tolerates a missing parameters array', () => {
        expect(() => methodSignature({ name: 'foo', parameters: undefined as never, returnType: 'void' }))
            .not.toThrow();
        expect(methodSignature({ name: 'foo', parameters: undefined as never, returnType: 'void' }))
            .toBe('foo()');
    });

    test('methodSignature renders provided parameters', () => {
        expect(methodSignature({
            name: 'put',
            parameters: [{ name: 'k', type: 'String' }, { name: 'v', type: 'Object' }],
            returnType: 'Object'
        })).toBe('put(String k, Object v)');
    });

    test('documentationHeader tolerates a JavaMethod with no parameters array', () => {
        const method = { $type: JavaMethod.$type, name: 'size', returnType: 'int', parameters: undefined } as never;
        expect(() => documentationHeader(method)).not.toThrow();
        expect(documentationHeader(method)).toContain('size()');
    });

    // #774: hover headers showed `com.basis.startup.type.BBjNumber p_x`.
    test('javaTypeAdjust drops packages, keeps nested and generic types readable', () => {
        expect(javaTypeAdjust('com.basis.startup.type.BBjNumber')).toBe('BBjNumber');
        expect(javaTypeAdjust('java.lang.String')).toBe('String');
        expect(javaTypeAdjust('java.util.List<java.lang.String>')).toBe('List<String>');
        expect(javaTypeAdjust('java.util.Map.Entry')).toBe('Map.Entry');
        expect(javaTypeAdjust('int[]')).toBe('int[]');
        expect(javaTypeAdjust(undefined)).toBe('');
        const method = { $type: JavaMethod.$type, name: 'addWindow', returnType: 'com.basis.bbj.proxies.sysgui.BBjWindow',
            parameters: [{ name: 'p_x', type: 'com.basis.startup.type.BBjNumber' }] } as never;
        expect(documentationHeader(method)).toBe('BBjWindow addWindow(BBjNumber p_x)');
    });

    test('documentationHeader tolerates a JavaField with no type', () => {
        const field = { $type: JavaField.$type, name: 'count', type: undefined } as never;
        expect(() => documentationHeader(field)).not.toThrow();
    });
});

/**
 * P61-D5-012: getHoverContent/getAstNodeHoverContent (bbj-hover.ts:55-109) had no test
 * covering hover content for a documented BBj class member, an inherited field, or the
 * error-degrade path — a regression in any of the three would pass `npm test` undetected
 * (D-13, no red state producible: all three already behave correctly).
 */
describe('Hover content: documented members, inheritance, and error resilience (P61-D5-012)', async () => {
    const services = createBBjTestServices(EmptyFileSystem);
    const parse = parseHelper<Model>(services.BBj);

    beforeAll(async () => {
        await initializeWorkspace(services.shared);
    });

    function positionOf(document: LangiumDocument, snippet: string) {
        const offset = document.textDocument.getText().indexOf(snippet);
        expect(offset, `expected to find "${snippet}" in the test source`).toBeGreaterThanOrEqual(0);
        return document.textDocument.positionAt(offset);
    }

    test('hovering a documented BBj class member returns its REM /** */ doc comment as markdown', async () => {
        const document = await parse(`
class public Doc
    REM /**
    REM  * The document title
    REM  */
    field public BBjString title
classend

declare Doc d!
PRINT d!.title
        `, { validation: true });
        expect(document.parseResult.lexerErrors).toHaveLength(0);
        expect(document.parseResult.parserErrors).toHaveLength(0);

        const hoverProvider = services.BBj.lsp.HoverProvider!;
        // Position inside "title" in the "d!.title" reference (not the field declaration itself).
        const position = positionOf(document, 'd!.title');
        const hover = await hoverProvider.getHoverContent(document, {
            textDocument: { uri: document.uri.toString() },
            position: { line: position.line, character: position.character + 'd!.'.length }
        });

        expect(hover).toBeDefined();
        const value = (hover!.contents as { value: string }).value;
        expect(value).toContain('The document title');
    });

    // The inherited-field detection (bbj-hover.ts:58-73) only runs when the hovered field's
    // own CST node sits as the receiver of an outer MemberCall — i.e. a chained member
    // access (`d!.x.y`), not a direct one-hop access (`d!.x`). `x` must itself be typed as
    // a BbjClass (not a Java/primitive type) for `isBbjClass(receiverType)` to hold.
    const inheritedFieldChainSource = `
class public Helper
classend

class public Base
    field public Helper x
classend

class public Derived extends Base
classend

declare Derived d!
PRINT d!.x.y
    `;

    test('hovering an inherited field marks it as "inherited from" the declaring class', async () => {
        const document = await parse(inheritedFieldChainSource, { validation: true });
        expect(document.parseResult.lexerErrors).toHaveLength(0);
        expect(document.parseResult.parserErrors).toHaveLength(0);

        const hoverProvider = services.BBj.lsp.HoverProvider!;
        const position = positionOf(document, 'd!.x.y');
        const hover = await hoverProvider.getHoverContent(document, {
            textDocument: { uri: document.uri.toString() },
            position: { line: position.line, character: position.character + 'd!.'.length }
        });

        expect(hover).toBeDefined();
        const value = (hover!.contents as { value: string }).value;
        expect(value).toContain('inherited from Base');
    });

    test('a hover computation error degrades to undefined instead of throwing (issue #388 pattern)', async () => {
        const document = await parse(inheritedFieldChainSource, { validation: true });
        expect(document.parseResult.lexerErrors).toHaveLength(0);
        expect(document.parseResult.parserErrors).toHaveLength(0);

        const hoverProvider = services.BBj.lsp.HoverProvider!;
        const position = positionOf(document, 'd!.x.y');

        // Baseline: without the injected failure, hover succeeds and reports inheritance
        // (proves the mock below actually changes behaviour rather than testing a no-op).
        const baseline = await hoverProvider.getHoverContent(document, {
            textDocument: { uri: document.uri.toString() },
            position: { line: position.line, character: position.character + 'd!.'.length }
        });
        expect(baseline).toBeDefined();

        // Force the inherited-field type-inference path to throw, simulating malformed
        // AST/interop data reaching the type inferer during hover computation.
        const typeInfererSpy = vi.spyOn((hoverProvider as unknown as { typeInferer: { getType: (n: unknown) => unknown } }).typeInferer, 'getType')
            .mockImplementation(() => {
                throw new Error('simulated hover computation failure');
            });

        let hover: unknown;
        await expect((async () => {
            hover = await hoverProvider.getHoverContent(document, {
                textDocument: { uri: document.uri.toString() },
                position: { line: position.line, character: position.character + 'd!.'.length }
            });
        })()).resolves.not.toThrow();

        expect(hover).toBeUndefined();

        typeInfererSpy.mockRestore();
    });

    // Editor documentation item 2: a Javadoc-style comment renders as a summary followed by
    // Parameters, Returns and Throws sections, not Langium's generic `*@param* — p_a ...` lines.
    test('hovering a documented BBj method renders @param, @return and @throws as sections', async () => {
        const document = await parse(`
class public Calc
    REM /**
    REM  * Adds two numbers.
    REM  * The result is not rounded.
    REM  * @param p_a the first number
    REM  * @param p_b the second number
    REM  * @return the sum of {@code p_a} and p_b
    REM  * @throws !ERROR=26 when an argument is not numeric
    REM  * @deprecated use addAll instead
    REM  * @since 27.00
    REM  */
    method public BBjNumber add(BBjNumber p_a, BBjNumber p_b)
        methodret p_a + p_b
    methodend
classend

declare Calc c!
PRINT c!.add(1, 2)
        `, { validation: true });
        expect(document.parseResult.lexerErrors).toHaveLength(0);
        expect(document.parseResult.parserErrors).toHaveLength(0);

        const position = positionOf(document, 'c!.add(1');
        const hover = await services.BBj.lsp.HoverProvider!.getHoverContent(document, {
            textDocument: { uri: document.uri.toString() },
            position: { line: position.line, character: position.character + 'c!.'.length }
        });
        const value = (hover!.contents as { value: string }).value;

        expect(value).toContain('**Deprecated** use addAll instead');
        expect(value).toContain('Adds two numbers.\nThe result is not rounded.');
        expect(value).toContain('**Parameters**\n- `p_a` — the first number\n- `p_b` — the second number');
        expect(value).toContain('**Returns** the sum of `p_a` and p_b');
        expect(value).toContain('**Throws**\n- `!ERROR=26` — when an argument is not numeric');
        expect(value).toContain('**Since** 27.00');
        expect(value).not.toContain('*@param*');
        // Deprecated first, then the summary, then the sections in Javadoc order.
        expect(value.indexOf('**Deprecated**')).toBeLessThan(value.indexOf('Adds two numbers.'));
        expect(value.indexOf('Adds two numbers.')).toBeLessThan(value.indexOf('**Parameters**'));
        expect(value.indexOf('**Parameters**')).toBeLessThan(value.indexOf('**Returns**'));
        expect(value.indexOf('**Returns**')).toBeLessThan(value.indexOf('**Throws**'));
    });

    test('doc comment links resolve to the definition; an unresolved link shows its label', async () => {
        const document = await parse(`
class public Other
classend
class public Calc
    REM /**
    REM  * See {@link Other} and {@link Nowhere the void}.
    REM  * @see Other the other class
    REM  * @author Kevin
    REM  */
    method public BBjNumber add(BBjNumber p_a)
        methodret p_a
    methodend
classend

declare Calc c!
PRINT c!.add(1)
        `, { validation: true });
        const position = positionOf(document, 'c!.add(1');
        const hover = await services.BBj.lsp.HoverProvider!.getHoverContent(document, {
            textDocument: { uri: document.uri.toString() },
            position: { line: position.line, character: position.character + 'c!.'.length }
        });
        const value = (hover!.contents as { value: string }).value;

        expect(value).toMatch(/See \[Other\]\(file:[^)]*#L2%2C14\) and the void\./);
        expect(value).toMatch(/\*\*See\*\*\n- \[Other\]\(file:[^)]*\) the other class/);
        expect(value).toContain('**Author** Kevin');
    });

    // #774: Javadoc member links. `#member` is a member of the documented method's class,
    // `Class#member(...)` one of another BBj class; names compare without case.
    test('doc comment member links (#member, Class#member) resolve to the member', async () => {
        const document = await parse(`
class public Other
    method public void reset()
    methodend
classend
class public Calc
    field public BBjNumber Total = 0
    REM /**
    REM  * Adds to {@link #Total the total}.
    REM  * @see #setTotal
    REM  * @see Other#reset() resets the other
    REM  * @see #nowhere
    REM  */
    method public BBjNumber add(BBjNumber p_a)
        methodret p_a
    methodend
    method public void SetTotal(BBjNumber p_t)
    methodend
classend

declare Calc c!
PRINT c!.add(1)
        `, { validation: true });
        const position = positionOf(document, 'c!.add(1');
        const hover = await services.BBj.lsp.HoverProvider!.getHoverContent(document, {
            textDocument: { uri: document.uri.toString() },
            position: { line: position.line, character: position.character + 'c!.'.length }
        });
        const value = (hover!.contents as { value: string }).value;

        expect(value).toMatch(/Adds to \[the total\]\(file:[^)]*#L7%2C28\)\./);
        expect(value).toMatch(/- \[#setTotal\]\(file:[^)]*#L17%2C24\)/);
        expect(value).toMatch(/- \[Other#reset\(\)\]\(file:[^)]*#L3%2C24\) resets the other/);
        expect(value).toContain('- #nowhere');
    });

    // Editor documentation item 5: a built-in function's documentation is the hover text
    // itself; wrapped in __...__ across paragraphs it showed the underscores literally.
    test('hovering a built-in function shows its documentation without bold markers', async () => {
        const document = await parse(`
x$ = STR(1)
        `);
        const text = document.textDocument.getText();
        const hover = await services.BBj.lsp.HoverProvider!.getHoverContent(document, {
            textDocument: { uri: document.uri.toString() },
            position: document.textDocument.positionAt(text.indexOf('STR('))
        });
        const value = (hover!.contents as { value: string }).value;

        expect(value.startsWith('`STR(objexpr{:mask}{,ERR:lineref})`')).toBe(true);
        expect(value).toContain('accepts arguments of any type');
        expect(value).not.toContain('__');
    });

    // Editor documentation item 1: hovering a variable shows its type: the declared type
    // (DECLARE, method parameter), the inferred type of an object assignment, else what the
    // name's suffix says ($ string, % integer, ! object, none numeric).
    test('hovering a variable shows its type', async () => {
        const document = await parse(`
x$ = "a"
n = 1
i% = 2
o! = new java.util.HashMap()
u! = o!
declare java.util.List l!
declare BBjString s!
dim a$[3]
dim t$:"name:c(10)"
def fnadd(p, q) = p + q
enter e$, e
PRINT x$, n, i%, o!, u!, l!, s!, a$[1], t.name$, fnadd(1,2), e$, e
class public C
    method public void m(BBjNumber p_a, java.lang.String p_s!)
        loc$ = "z"
        PRINT p_a, p_s!, loc$
    methodend
classend
        `);
        const text = document.textDocument.getText();
        const hoverAt = async (after: string, name: string) => {
            const offset = text.indexOf(name, text.lastIndexOf(after));
            const hover = await services.BBj.lsp.HoverProvider!.getHoverContent(document, {
                textDocument: { uri: document.uri.toString() },
                position: document.textDocument.positionAt(offset)
            });
            return (hover?.contents as { value: string } | undefined)?.value;
        };

        expect(await hoverAt('PRINT x$', 'x$')).toBe('__string x$__\n\n');
        expect(await hoverAt('x$, n,', 'n,')).toBe('__numeric n__\n\n');
        expect(await hoverAt('n, i%', 'i%')).toBe('__integer i%__\n\n');
        expect(await hoverAt('i%, o!', 'o!')).toBe('__java.util.HashMap o!__\n\n');
        expect(await hoverAt('o!, u!', 'u!')).toBe('__java.util.HashMap u!__\n\n');
        expect(await hoverAt('u!, l!', 'l!')).toBe('__java.util.List l!__\n\n');
        expect(await hoverAt('l!, s!', 's!')).toBe('__BBjString s!__\n\n');
        expect(await hoverAt('s!, a$[1]', 'a$')).toBe('__string a$__\n\n`DIM a$[3]`');
        expect(await hoverAt('a$[1], t.', 't.')).toBe('__string t$__\n\n`DIM t$:"name:c(10)"`');
        expect(await hoverAt('t.name$, fnadd', 'fnadd')).toBe('__DEF fnadd(p, q)__\n\n');
        expect(await hoverAt('fnadd(1,2), e$', 'e$')).toBe('__string e$__\n\n_ENTER argument_');
        expect(await hoverAt('PRINT p_a', 'p_a')).toBe('__BBjNumber p_a__\n\n_parameter of C.m_');
        expect(await hoverAt('p_a, p_s!', 'p_s!')).toBe('__String p_s!__\n\n_parameter of C.m_');
        expect(await hoverAt('p_s!, loc$', 'loc$')).toBe('__string loc$__\n\n');
    });
});

/**
 * SETOPTS-in-code decode hover, shape (a): an absolute `SETOPTS <hex>` statement (#475,
 * DISC-05, plan 88-01). Proves the hover branch is reachable through a real
 * `getHoverContent` call — the architectural risk this plan's tracer task settles: a hex
 * `StringLiteral` resolves to no declaration, so `getAstNodeHoverContent` (reached only via
 * `References.findDeclarations`) would never fire for it.
 */
describe('SETOPTS-in-code hover: absolute shape decode (88-01, DISC-05)', async () => {
    const services = createBBjTestServices(EmptyFileSystem);
    const parse = parseHelper<Model>(services.BBj);

    beforeAll(async () => {
        await initializeWorkspace(services.shared);
    });

    function positionOf(document: LangiumDocument, snippet: string) {
        const offset = document.textDocument.getText().indexOf(snippet);
        expect(offset, `expected to find "${snippet}" in the test source`).toBeGreaterThanOrEqual(0);
        return document.textDocument.positionAt(offset);
    }

    test('hovering the hex literal of an absolute SETOPTS statement returns a decoded markdown hover', async () => {
        const document = await parse('SETOPTS $08004020$', { validation: true });
        expect(document.parseResult.lexerErrors).toHaveLength(0);
        expect(document.parseResult.parserErrors).toHaveLength(0);

        const hoverProvider = services.BBj.lsp.HoverProvider!;
        const position = positionOf(document, '$08004020$');
        const hover = await hoverProvider.getHoverContent(document, {
            textDocument: { uri: document.uri.toString() },
            position: { line: position.line, character: position.character + 1 }
        });

        expect(hover).toBeDefined();
        const value = (hover!.contents as { value: string }).value;
        expect(value).toContain('SETOPTS $08004020$');
        expect(value).toContain('Console mode in public programs');
    });

    test('hovering the SETOPTS keyword returns byte-identical markdown to hovering the literal', async () => {
        const document = await parse('SETOPTS $08004020$', { validation: true });
        expect(document.parseResult.lexerErrors).toHaveLength(0);
        expect(document.parseResult.parserErrors).toHaveLength(0);

        const hoverProvider = services.BBj.lsp.HoverProvider!;

        const literalPos = positionOf(document, '$08004020$');
        const literalHover = await hoverProvider.getHoverContent(document, {
            textDocument: { uri: document.uri.toString() },
            position: { line: literalPos.line, character: literalPos.character + 1 }
        });

        const keywordPos = positionOf(document, 'SETOPTS');
        const keywordHover = await hoverProvider.getHoverContent(document, {
            textDocument: { uri: document.uri.toString() },
            position: { line: keywordPos.line, character: keywordPos.character + 1 }
        });

        expect(literalHover).toBeDefined();
        expect(keywordHover).toBeDefined();
        expect((keywordHover!.contents as { value: string }).value)
            .toBe((literalHover!.contents as { value: string }).value);
    });

    test('hovering an unrelated PRINT statement returns no SETOPTS markdown (falls through to existing behavior)', async () => {
        const document = await parse('PRINT "hello"\nSETOPTS $08004020$', { validation: true });
        expect(document.parseResult.lexerErrors).toHaveLength(0);
        expect(document.parseResult.parserErrors).toHaveLength(0);

        const hoverProvider = services.BBj.lsp.HoverProvider!;
        const position = positionOf(document, 'hello');
        const hover = await hoverProvider.getHoverContent(document, {
            textDocument: { uri: document.uri.toString() },
            position: { line: position.line, character: position.character + 1 }
        });

        if (hover) {
            const value = (hover.contents as { value: string }).value;
            expect(value).not.toContain('SETOPTS $08004020$');
        }
    });

    test('two consecutive hover requests at the same position return byte-identical markdown', async () => {
        const document = await parse('SETOPTS $08004020$', { validation: true });
        const hoverProvider = services.BBj.lsp.HoverProvider!;
        const position = positionOf(document, '$08004020$');
        const params = {
            textDocument: { uri: document.uri.toString() },
            position: { line: position.line, character: position.character + 1 }
        };

        const first = await hoverProvider.getHoverContent(document, params);
        const second = await hoverProvider.getHoverContent(document, params);

        expect(first).toBeDefined();
        expect(second).toBeDefined();
        expect((second!.contents as { value: string }).value).toBe((first!.contents as { value: string }).value);
    });
});

/**
 * SETOPTS-in-code decode hover, shapes (b) and (c): the OPTS-derived `IOR`/`AND` chain and a
 * single `IOR`/`AND` call (#475, DISC-05, plan 88-02). End-to-end through a real
 * `getHoverContent` call, proving the chain/mask-call shapes reach the user through the same
 * hook the tracer (88-01) proved for the absolute shape.
 */
describe('SETOPTS-in-code hover: chain and mask-call shape decode (88-02, DISC-05)', async () => {
    const services = createBBjTestServices(EmptyFileSystem);
    const parse = parseHelper<Model>(services.BBj);

    beforeAll(async () => {
        await initializeWorkspace(services.shared);
    });

    function positionOf(document: LangiumDocument, snippet: string) {
        const offset = document.textDocument.getText().indexOf(snippet);
        expect(offset, `expected to find "${snippet}" in the test source`).toBeGreaterThanOrEqual(0);
        return document.textDocument.positionAt(offset);
    }

    function lastPositionOf(document: LangiumDocument, snippet: string) {
        const offset = document.textDocument.getText().lastIndexOf(snippet);
        expect(offset, `expected to find "${snippet}" in the test source`).toBeGreaterThanOrEqual(0);
        return document.textDocument.positionAt(offset);
    }

    async function hoverAt(document: LangiumDocument, position: { line: number; character: number }, offset = 1) {
        const hoverProvider = services.BBj.lsp.HoverProvider!;
        return hoverProvider.getHoverContent(document, {
            textDocument: { uri: document.uri.toString() },
            position: { line: position.line, character: position.character + offset }
        });
    }

    test('hovering SETOPTS on a safe OPTS->IOR chain lists the set options and states the cleared side explicitly', async () => {
        const document = await parse('A$=OPTS\nA$=IOR(A$,$08$)\nSETOPTS A$', { validation: true });
        expect(document.parseResult.lexerErrors).toHaveLength(0);
        expect(document.parseResult.parserErrors).toHaveLength(0);

        const position = lastPositionOf(document, 'SETOPTS A$');
        const hover = await hoverAt(document, position, 'SETOPTS '.length);

        expect(hover).toBeDefined();
        const value = (hover!.contents as { value: string }).value;
        expect(value).toContain('Evaluated against the current runtime options vector returned by OPTS.');
        expect(value).toContain('Sets: Console mode in public programs');
        expect(value).toContain('Clears: (none)');
    });

    test('hovering SETOPTS on an unsafe chain says the value cannot be determined statically, names the reason, and never fabricates a vector or claims editability', async () => {
        const document = await parse('A$=OPTS\nA$="hello"\nSETOPTS A$', { validation: true });
        expect(document.parseResult.lexerErrors).toHaveLength(0);
        expect(document.parseResult.parserErrors).toHaveLength(0);

        const position = lastPositionOf(document, 'SETOPTS A$');
        const hover = await hoverAt(document, position, 'SETOPTS '.length);

        expect(hover).toBeDefined();
        const value = (hover!.contents as { value: string }).value;
        expect(value).toContain('cannot be determined statically');
        expect(value).toContain('reassigned to something other than an IOR/AND of itself');
        expect(value).not.toContain('Sets: ');
        expect(value).not.toMatch(/\$[0-9A-Fa-f]+\$/); // never a fabricated absolute hex vector
        expect(value.toLowerCase()).not.toContain('editable');
    });

    test('hovering the IOR token of a chain-link call names the option it sets', async () => {
        const document = await parse('A$=OPTS\nA$=IOR(A$,$08$)\nSETOPTS A$', { validation: true });
        expect(document.parseResult.lexerErrors).toHaveLength(0);
        expect(document.parseResult.parserErrors).toHaveLength(0);

        const position = positionOf(document, 'IOR(A$,$08$)');
        const hover = await hoverAt(document, position);

        expect(hover).toBeDefined();
        const value = (hover!.contents as { value: string }).value;
        expect(value).toContain('__IOR($08$)__');
        expect(value).toContain('Sets these options: Byte 1: Console mode in public programs');
    });

    test('hovering the AND token of a chain-link call names the option it CLEARS, with wording that says it is cleared', async () => {
        const document = await parse('A$=OPTS\nA$=AND(A$,$F7$)\nSETOPTS A$', { validation: true });
        expect(document.parseResult.lexerErrors).toHaveLength(0);
        expect(document.parseResult.parserErrors).toHaveLength(0);

        const position = positionOf(document, 'AND(A$,$F7$)');
        const hover = await hoverAt(document, position);

        expect(hover).toBeDefined();
        const value = (hover!.contents as { value: string }).value;
        expect(value).toContain('__AND($F7$)__');
        expect(value).toContain('Clears these options: Byte 1: Console mode in public programs');
        expect(value).not.toContain('Sets these options');
    });

    test('hovering the first argument inside IOR(opts$,$08$) returns no SETOPTS markdown', async () => {
        const document = await parse('A$=OPTS\nA$=IOR(A$,$08$)\nSETOPTS A$', { validation: true });
        expect(document.parseResult.lexerErrors).toHaveLength(0);
        expect(document.parseResult.parserErrors).toHaveLength(0);

        const position = positionOf(document, 'IOR(A$,$08$)');
        // "IOR(" is 4 characters; land inside the "A$" argument, not the "IOR" token.
        const hover = await hoverAt(document, position, 'IOR('.length + 1);

        if (hover) {
            const value = (hover.contents as { value: string }).value;
            expect(value).not.toContain('__IOR(');
        }
    });

    test('hovering the AND of a logical "IF x=1 AND y=2" line returns no SETOPTS markdown', async () => {
        const document = await parse('X=1\nY=2\nIF X=1 AND Y=2', { validation: true });
        expect(document.parseResult.lexerErrors).toHaveLength(0);
        expect(document.parseResult.parserErrors).toHaveLength(0);

        const position = positionOf(document, ' AND ');
        const hover = await hoverAt(document, position);

        if (hover) {
            const value = (hover.contents as { value: string }).value;
            expect(value).not.toContain('__AND(');
        }
    });
});
