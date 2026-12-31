import { EmptyFileSystem, type LangiumDocument } from 'langium';
import { parseHelper } from 'langium/test';
import { DiagnosticSeverity, type Diagnostic } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { describe, expect, test } from 'vitest';
import { mergeDiagnostics } from '../src/language/bbj-document-validator.js';
import { LINE_BREAK_DIAGNOSTIC_CODE, reconcileWithVerdict, textLineLookup } from '../src/language/bbj-diagnostic-reconciliation.js';
import { Model, type Program } from '../src/language/generated/ast.js';
import { createDecodeInCodeHandler } from '../src/language/setopts-in-code-request.js';
import { useInsertPosition } from '../src/language/bbj-use-insert.js';
import { initializeWorkspace } from './test-helper.js';
import { createBBjTestServices } from './bbj-test-module.js';

const services = createBBjTestServices(EmptyFileSystem).BBj;
const lexer = services.parser.Lexer;

let counter = 0;
const parse = (text: string, validation = false): Promise<LangiumDocument<Model>> =>
    parseHelper<Model>(services)(text, { documentUri: `file:///continuation-${counter++}.bbj`, validation });

const EOLS: [string, string][] = [['LF', '\n'], ['CRLF', '\r\n']];

/** The text of the report. */
const REPORT = ['total = 5', 'x = max(1,', ':    total,', ':    total)', 'print total', 'b$ = "a" +', ':"b" + str(total)', ''];

async function rename(text: string, at: number, newName: string): Promise<string> {
    const doc = await parse(text);
    const edit = await services.lsp.RenameProvider!.rename(doc, {
        textDocument: { uri: doc.textDocument.uri },
        position: doc.textDocument.positionAt(at),
        newName
    });
    return TextDocument.applyEdits(doc.textDocument, edit?.changes?.[doc.textDocument.uri] ?? []);
}

/** Every token must cover exactly its own text in the document, by offset and by line and column. */
function expectTruePositions(text: string): void {
    const document = TextDocument.create('', '', 0, text);
    const result = lexer.tokenize(text);
    expect(result.errors).toHaveLength(0);
    for (const token of result.tokens) {
        const image = token.image.trimEnd();
        const covered = text.substring(token.startOffset, token.endOffset! + 1).replace(/\r?\n:/g, '');
        expect(covered.trimEnd()).toBe(image);
        expect({ line: token.startLine! - 1, character: token.startColumn! - 1 }).toEqual(document.positionAt(token.startOffset));
        if (image === token.image) {
            expect({ line: token.endLine! - 1, character: token.endColumn! }).toEqual(document.positionAt(token.endOffset! + 1));
        }
    }
}

describe.each(EOLS)('positions on `:` continuation lines, %s', (_name, eol) => {
    const lines = (...text: string[]) => text.join(eol);

    test('rename changes every use of the variable and nothing else', async () => {
        const text = lines(...REPORT);
        const expected = text.replaceAll('total', 'amount');
        expect(await rename(text, 0, 'amount')).toBe(expected);
        // Started from a use on a continuation line
        expect(await rename(text, text.indexOf('total)'), 'amount')).toBe(expected);
    });

    test('rename replaces a name that is split over two lines', async () => {
        const text = lines('total = 5', 'x = 1 + to', ':tal + 2', 'print total', '');
        expect(await rename(text, 0, 'amount')).toBe(lines('amount = 5', 'x = 1 + amount + 2', 'print amount', ''));
    });

    test.each([
        ['the report', REPORT],
        ['no spaces after the colon', ['x = max(1,', ':2,', ':3)', 'print x', '']],
        ['spaces after the colon', ['x = max(1,', ':   2,', ':\t3)', 'print x', '']],
        ['an empty continuation line', ['x = 1', ':', ': + 2', 'print x', '']],
        ['a name split over two lines', ['PRI', ':NT "a"', 'print "b"', '']],
        ['a name split over four lines', ['P', ':R', ':I', ':NT "a"', 'print "b"', '']],
        ['a string split over three lines', ['print "Hel', ':lo ', ':World", x', 'print "b"', '']],
        ['two groups with an empty line between', ['x = 1 +', ':2', '', 'y = 1 +', ':2', 'print y', '']],
        ['a continuation line at the end of the text', ['x = 1 +', ':2']],
        ['a comment on a continuation line', ['x = 1;', ': rem one', '', 'rem two', 'print x', '']],
        ['a comment that continues', ['rem one', ':two', 'print x', '']],
        ['a statement word that takes the line break', ['x = 1;', ':read', 'print x', '']],
        ['a colon on the first line', [': print 1', 'x = 1 +', ':2', '']],
    ])('every token is where it is in the document: %s', (_case, text) => {
        expectTruePositions(lines(...text));
    });

    test('the text of CST nodes is the document text', async () => {
        const text = lines('to', ':tal = 5', 'print to', ':tal,', ':  "a', ':b"', '');
        const doc = await parse(text);
        expect(doc.parseResult.parserErrors).toHaveLength(0);
        const [assignment, print] = (doc.parseResult.value as Program).statements;
        expect(assignment.$cstNode?.text).toBe(lines('to', ':tal = 5'));
        expect(print.$cstNode?.text).toBe(lines('print to', ':tal,', ':  "a', ':b"'));
    });

    test('a lexer error names the position in the document', () => {
        const text = lines('x = 1 +', ': 2 + \u00a7', '');
        const at = text.indexOf('\u00a7');
        const [error] = lexer.tokenize(text).errors;
        expect(error).toMatchObject({ offset: at, length: 1, line: 2, column: 7 });
        expect(error.message).toContain(`->\u00a7<- at offset: ${at},`);
    });

    test('completion offers variables on a continuation line', async () => {
        const text = lines('discount = 5', 'x = max(1,', ':    disc)', '');
        const doc = await parse(text);
        const list = await services.lsp.CompletionProvider!.getCompletion(doc, {
            textDocument: { uri: doc.textDocument.uri },
            position: { line: 2, character: 9 }
        });
        expect(list?.items.map(item => item.label)).toContain('discount');
    });

    test('hover works on the first and the last letter of a name', async () => {
        const doc = await parse(lines(...REPORT));
        for (const character of [5, 9]) {
            const hover = await services.lsp.HoverProvider!.getHoverContent(doc, {
                textDocument: { uri: doc.textDocument.uri }, position: { line: 2, character }
            });
            expect(JSON.stringify(hover?.contents)).toContain('total');
        }
    });

    test('signature help works at the start of an argument', async () => {
        const doc = await parse(lines('def fnArea(w, h) = w * h', 'x = fnArea(1,', ':2)', ''));
        const help = await services.lsp.SignatureHelp!.provideSignatureHelp(doc, {
            textDocument: { uri: doc.textDocument.uri }, position: { line: 2, character: 1 }
        });
        expect(help?.activeParameter).toBe(1);
    });
});

describe('checks that depend on where a line starts', () => {
    const messages = async (text: string) => ((await parse(text, true)).diagnostics ?? []).map(d => d.message);

    test('a comment on a continuation line still needs a separator', async () => {
        expect(await messages('x = 1\n: rem comment\n')).toContain("Comments need to be separated by line breaks or ';'.");
        expect(await messages('x = 1;\n: rem comment\n')).toEqual([]);
        expect(await messages('x = 1\nrem comment\n')).toEqual([]);
    });

    test.each([
        ['statements after a separator', 'x = 1;\n:y = 2;\n: z = 3\nprint x, y, z\n'],
        ['IF over several lines', 'x = 1\nif x = 1 then\n: print "a"\n: else\n: print "b"\nprint x\n'],
        ['IF ... FI over several lines', 'x = 1\nif x = 1 then print "a"\n: else print "b"\n: fi\nprint x\n'],
        ['a statement after an empty line and a colon', 'x = 1\n\n: print x\n'],
    ])('no line break error for %s', async (_name, text) => {
        expect(await messages(text)).toEqual([]);
    });

    test('a symbolic label split over two lines has no whitespace in it', async () => {
        expect(await messages('x = 1\nif x = 1 then goto *NE\n:XT\nprint x\n'))
            .not.toContain('Symbolic label reference may not contain whitespace.');
    });

    test('an error BBj reports on the first line replaces the one on a continuation line', () => {
        const text = 'x = max(1,\n:  2,\n:  ))\nprint x\n';
        const at = (line: number, message: string, data?: unknown): Diagnostic => ({
            range: { start: { line, character: 0 }, end: { line, character: 5 } }, message, severity: DiagnosticSeverity.Error, data
        });
        const own = at(2, 'own', { code: LINE_BREAK_DIAGNOSTIC_CODE });
        const other = at(3, 'other', { code: LINE_BREAK_DIAGNOSTIC_CODE });
        const bbj = at(0, 'bbj');
        const result = reconcileWithVerdict([own, other], [bbj], textLineLookup(text)).diagnostics;
        expect(result.map(d => d.message)).toEqual(['other', 'bbj']);
        expect(mergeDiagnostics([own], [bbj], textLineLookup(text))).toHaveLength(1);
    });

    test('reassigned options are not rewritten when a `:` line continues them', async () => {
        await initializeWorkspace(services.shared);
        const text = 'A$=OPTS\nA$=IOR(A$,$00000020$);\n:x=1\nSETOPTS A$\n';
        const doc = await parse(text, true);
        const result = createDecodeInCodeHandler({ documents: { getDocument: () => doc } })(
            { uri: doc.uri.toString(), line: 3, character: 2 });
        expect(result).toMatchObject({ found: true, editable: false });
    });

    test('a new `use` goes after the lines that continue the last one', async () => {
        const doc = await parse('use java.util.HashMap; rem a\n:b\nx = 1\n');
        const at = useInsertPosition(doc);
        expect(TextDocument.applyEdits(doc.textDocument, [{ range: { start: at, end: at }, newText: 'use java.util.Date\n' }]))
            .toBe('use java.util.HashMap; rem a\n:b\nuse java.util.Date\nx = 1\n');
    });

    test('a return type split over two lines is read as one name', async () => {
        const text = (type: string) => `class public A\n    method public ${type} zero()\n        methodret "a"\n    methodend\nclassend\n`;
        const mismatches = async (type: string) => (await messages(text(type))).filter(m => !String(m).startsWith('Could not resolve'));
        expect(await mismatches('BBjNumber')).toHaveLength(1);
        expect(await mismatches('BBjNum\n:ber')).toEqual(await mismatches('BBjNumber'));
    });
});
