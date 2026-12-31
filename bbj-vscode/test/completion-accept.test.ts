import { EmptyFileSystem } from 'langium';
import { parseHelper } from 'langium/test';
import { beforeAll, describe, expect, test } from 'vitest';
import { CompletionItem, CompletionTriggerKind, InsertTextFormat, TextEdit } from 'vscode-languageserver';
import { Model } from '../src/language/generated/ast.js';
import { createBBjTestServices } from './bbj-test-module.js';
import { initializeWorkspace } from './test-helper.js';

/**
 * The line that results from accepting a completion in the middle of a name: neither the suffix
 * nor the argument list that already follows the cursor may be there twice.
 */
describe('accepting a completion before an existing suffix or argument list', () => {
    const services = createBBjTestServices(EmptyFileSystem);
    const parse = parseHelper<Model>(services.BBj);

    beforeAll(async () => {
        await initializeWorkspace(services.shared);
    });

    const declarations = `
class public Shape
    field public BBjString title$
    method public Shape(BBjString p_title$)
    methodend
    method public BBjNumber area(BBjNumber width, BBjNumber height)
        methodret width * height
    methodend
    method public void run()
        %INSIDE%
        x = 1
    methodend
classend
def fnTwice(x) = x * 2
def fnName$(x$) = x$
use java.util.HashMap
declare Shape shape!
declare HashMap map!
cust! = null()
name$ = "a"
count% = 1
`;

    /** Accepts `label` at the `|` in `line` and returns the item and the changed line. */
    async function accept(line: string, label: string, inside = false, trigger?: string): Promise<{ item: CompletionItem, line: string }> {
        const template = inside ? declarations : declarations.replace('%INSIDE%', 'x = 1') + '%INSIDE%\n';
        const offset = template.indexOf('%INSIDE%') + line.indexOf('|');
        const document = await parse(template.replace('%INSIDE%', () => line.replace('|', '')));
        const position = document.textDocument.positionAt(offset);
        const list = await services.BBj.lsp.CompletionProvider!.getCompletion(document, {
            textDocument: { uri: document.uri.toString() },
            position,
            context: trigger
                ? { triggerKind: CompletionTriggerKind.TriggerCharacter, triggerCharacter: trigger }
                : { triggerKind: CompletionTriggerKind.Invoked }
        });
        const item = list?.items.find(i => i.label === label);
        expect(item, `${label} in ${list?.items.map(i => i.label).join(' ')}`).toBeDefined();
        const edit = (item!.textEdit ?? TextEdit.insert(position, item!.insertText ?? label)) as TextEdit;

        // LSP: the range is on one line and contains the cursor; clients filter on the text before it
        const { start, end } = edit.range;
        expect([start.line, end.line]).toEqual([position.line, position.line]);
        expect(start.character).toBeLessThanOrEqual(position.character);
        expect(end.character).toBeGreaterThanOrEqual(position.character);
        const typed = document.textDocument.getText({ start, end: position });
        expect((item!.filterText ?? item!.label).toLowerCase().startsWith(typed.toLowerCase())).toBe(true);

        const text = document.textDocument.getText();
        const changed = text.substring(0, document.textDocument.offsetAt(start)) + edit.newText + text.substring(document.textDocument.offsetAt(end));
        return { item: item!, line: changed.split('\n')[position.line].trim() };
    }

    test.each([
        ['variable !', 'print cus|!', 'cust!', 'print cust!'],
        ['variable $', 'print nam|$', 'name$', 'print name$'],
        ['variable %', 'print coun|%', 'count%', 'print count%'],
        ['receiver', 'print shap|!.area(2, 3)', 'shape!', 'print shape!.area(2, 3)'],
        ['member after .', 'print shape!.titl|$', 'title$', 'print shape!.title$'],
        ['method after .', 'x = shape!.ar|(2, 3)', 'area(width, height)', 'x = shape!.area(2, 3)'],
        ['method after ., nothing typed', 'x = shape!.|(2, 3)', 'area(width, height)', 'x = shape!.area(2, 3)'],
        ['Java method', 'x! = map!.getCl|()', 'getClass()', 'x! = map!.getClass()'],
        ['DEF FN', 'print fnTw|(4)', 'fnTwice(x)', 'print fnTwice(4)'],
        ['DEF FN with suffix', 'print fnNa|$("a")', 'fnName$(x$)', 'print fnName$("a")'],
        ['built-in function', 'print le|(name$)', 'LEN(str)', 'print LEN(name$)'],
    ])('%s: %s', async (_name, line, label, expected) => {
        const result = await accept(line, label);
        expect(result.line).toBe(expected);
        expect(result.item.insertTextFormat).not.toBe(InsertTextFormat.Snippet);
    });

    test.each([
        ['field', 'print #titl|$', 'title$', 'print #title$'],
        ['method', 'print #ar|(2, 3)', 'area(width, height)', 'print #area(2, 3)'],
    ])('%s after #: %s', async (_name, line, label, expected) => {
        expect((await accept(line, label, true)).line).toBe(expected);
    });

    test('field after # as trigger character', async () => {
        expect((await accept('print #|$', 'title$', true, '#')).line).toBe('print #title$');
        expect((await accept('print #|', 'title$', true, '#')).line).toBe('print #title$');
    });

    test.each([
        ['class after new', 'x! = new Shap|("a")', 'Shape', 'x! = new Shape("a")'],
        ['no suffix there', 'print nam|', 'name$', 'print name$'],
        ['another suffix', 'print nam|!', 'name$', 'print name$!'],
        ['letters after the cursor stay', 'print cu|st!', 'cust!', 'print cust!st!'],
        ['a hex string after the cursor', 'print |$41$', 'name$', 'print name$$41$'],
        ['no argument list there', 'x = shape!.ar|', 'area(width, height)', 'x = shape!.area(${1:width}, ${2:height})'],
        ['only the suffix there', 'print fnNa|$', 'fnName$(x$)', 'print fnName$(${1:x$})'],
    ])('%s: %s', async (_name, line, label, expected) => {
        expect((await accept(line, label)).line).toBe(expected);
    });
});
