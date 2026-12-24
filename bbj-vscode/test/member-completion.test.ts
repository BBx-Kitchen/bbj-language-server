import { EmptyFileSystem, LangiumDocument } from 'langium';
import { parseHelper } from 'langium/test';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { CompletionItem, CompletionItemTag, CompletionTriggerKind } from 'vscode-languageserver';
import { isMemberAccessPosition } from '../src/language/bbj-completion-provider.js';
import { Model } from '../src/language/generated/ast.js';
import { createBBjTestServices } from './bbj-test-module.js';
import { initializeWorkspace } from './test-helper.js';

/**
 * #774: completion after `receiver.` offers the receiver's members only, whether triggered by
 * typing '.' or by Ctrl+Space; never `this!`, `super!` or the class's constructors; and a BBj
 * `void` method shows `: void`, not an empty `: `.
 */
describe('member completion after receiver.', () => {
    const services = createBBjTestServices(EmptyFileSystem);
    const parse = parseHelper<Model>(services.BBj);

    beforeAll(async () => {
        await initializeWorkspace(services.shared);
    });

    const source = `
class public PriceList
    field public BBjNumber Discount = 0
    method public PriceList()
    methodend
    method public BBjNumber lineAmount(BBjNumber qty)
        methodret qty
    methodend
    method public void setDiscount(BBjNumber percent)
        #Discount = percent
    methodend
classend
declare PriceList list!
x = list!.
`;

    async function complete(document: LangiumDocument, offset: number, kind: CompletionTriggerKind): Promise<CompletionItem[]> {
        const list = await services.BBj.lsp.CompletionProvider!.getCompletion(document, {
            textDocument: { uri: document.uri.toString() },
            position: document.textDocument.positionAt(offset),
            context: kind === CompletionTriggerKind.TriggerCharacter
                ? { triggerKind: kind, triggerCharacter: '.' }
                : { triggerKind: kind }
        });
        return list?.items ?? [];
    }

    for (const [name, kind] of [['typing .', CompletionTriggerKind.TriggerCharacter], ['Ctrl+Space', CompletionTriggerKind.Invoked]] as const) {
        test(`${name}: only the members, no this!/super!/constructor/keywords`, async () => {
            const document = await parse(source);
            const items = await complete(document, source.lastIndexOf('.') + 1, kind);
            const labels = items.map(i => i.label);
            expect(labels).toContain('lineAmount(qty)');
            expect(labels).toContain('setDiscount(percent)');
            expect(labels).toContain('Discount');
            // `obj!.class` is valid BBj (bbjcpl -t accepts it on a BBj object; JavaTypeBase.getDeclaration).
            expect(labels).toContain('class');
            expect(labels).not.toContain('this!');
            expect(labels).not.toContain('super!');
            expect(labels).not.toContain('PriceList()');
            expect(labels).not.toContain('PRINT');
            expect(labels).not.toContain('list!');
            expect(items.length).toBeLessThan(20);
        });
    }

    test('a void BBj method shows ": void"', async () => {
        const document = await parse(source);
        const items = await complete(document, source.lastIndexOf('.') + 1, CompletionTriggerKind.TriggerCharacter);
        const setDiscount = items.find(i => i.label === 'setDiscount(percent)');
        const lineAmount = items.find(i => i.label === 'lineAmount(qty)');
        expect(setDiscount?.labelDetails?.detail ?? setDiscount?.detail).toContain(': void');
        expect(lineAmount?.labelDetails?.detail ?? lineAmount?.detail).toContain(': BBjNumber');
    });

    test('a BBj member with @deprecated in its doc comment is struck through', async () => {
        const deprecatedSource = `
class public PriceList
    rem /**
    rem  * Old discount.
    rem  * @deprecated Use the customer's own discount
    rem  */
    field public BBjNumber Discount = 0
    rem /**
    rem  * Sets the discount.
    rem  * @deprecated Use the customer's own discount
    rem  */
    method public void setDiscount(BBjNumber percent)
        #Discount = percent
    methodend
    rem /** Line amount. */
    method public BBjNumber lineAmount(BBjNumber qty)
        methodret qty
    methodend
classend
declare PriceList list!
x = list!.
`;
        const document = await parse(deprecatedSource);
        const items = await complete(document, deprecatedSource.lastIndexOf('.') + 1, CompletionTriggerKind.TriggerCharacter);
        const tags = (label: string) => items.find(i => i.label === label)?.tags ?? [];
        expect(tags('setDiscount(percent)')).toContain(CompletionItemTag.Deprecated);
        expect(tags('Discount')).toContain(CompletionItemTag.Deprecated);
        expect(tags('lineAmount(qty)')).not.toContain(CompletionItemTag.Deprecated);
    });

    test('isMemberAccessPosition', async () => {
        const document = await parse('a = list!.\nb = list!.line\nc = foo().\nd = 1.\ne = x\n');
        const at = (line: number) => ({ line, character: document.textDocument.getText().split('\n')[line].length });
        expect(isMemberAccessPosition(document, at(0))).toBe(true);
        expect(isMemberAccessPosition(document, at(1))).toBe(true);
        expect(isMemberAccessPosition(document, at(2))).toBe(true);
        expect(isMemberAccessPosition(document, at(3))).toBe(false);
        expect(isMemberAccessPosition(document, at(4))).toBe(false);
    });

    test('isMemberAccessPosition is false inside a string or a REM', async () => {
        const position = async (text: string) => {
            const offset = text.indexOf('|');
            const document = await parse(text.replace('|', ''));
            return isMemberAccessPosition(document, document.textDocument.positionAt(offset));
        };
        for (const text of ['x$ = "list!.|"', 'x$ = "list!.li|', 'x$ = "say ""list!.|"""', 'rem see list!.|', 'x = 1; REM "a" list!.li|', 'x$ = "split\n: list!.|"']) {
            expect(await position(text), text).toBe(false);
        }
        for (const text of ['x$ = "a.b" + list!.|', 'x$ = "rem a" + list!.li|', 'x$ = """" + list!.|', 'print arr![1].|', 'remark!.|', 'use java.util.|']) {
            expect(await position(text), text).toBe(true);
        }
    });

    test('Ctrl+Space inside a string or a REM offers nothing', async () => {
        for (const text of ['x$ = "list!.', 'x$ = "li', 'rem list!.', 'rem li']) {
            const document = await parse(source + text);
            const items = await complete(document, source.length + text.length, CompletionTriggerKind.Invoked);
            expect(items.map(i => i.label), text).toEqual([]);
        }
    });

    test('a global completion running beside a member completion keeps its own items', async () => {
        const members = await parse(source);
        const globals = await parse('foo$ = "a"\nprint ');
        const completeMembers = () => complete(members, source.lastIndexOf('.') + 1, CompletionTriggerKind.Invoked);
        const completeGlobals = () => complete(globals, globals.textDocument.getText().length, CompletionTriggerKind.Invoked);
        const labels = (items: CompletionItem[]) => items.map(i => i.label);
        const membersAlone = labels(await completeMembers());
        const globalsAlone = labels(await completeGlobals());
        expect(globalsAlone).toContain('foo$');

        const [members1, globals1, members2] = await Promise.all([completeMembers(), completeGlobals(), completeMembers()]);
        expect(labels(globals1)).toEqual(globalsAlone);
        expect(labels(members1)).toEqual(membersAlone);
        expect(labels(members2)).toEqual(membersAlone);
    });

    test('an inline tag without text in a doc comment does not truncate the list', async () => {
        const inheritDocSource = `
class public PriceList
    rem /**
    rem  * {@inheritDoc}
    rem  * @deprecated Use the customer's own discount
    rem  */
    method public void setDiscount(BBjNumber percent)
    methodend
    rem /**
    rem  * {@inheritDoc} Not @deprecated, nor {@deprecated}.
    rem  */
    method public BBjNumber lineAmount(BBjNumber qty)
        methodret qty
    methodend
    rem /** @deprecated */
    method public void last()
    methodend
classend
declare PriceList list!
x = list!.
`;
        // Rendering the documentation parses the same comment; only the deprecated check is tested here.
        const documentation = vi.spyOn(services.BBj.documentation.DocumentationProvider, 'getDocumentation').mockReturnValue(undefined);
        try {
            const document = await parse(inheritDocSource);
            const items = await complete(document, inheritDocSource.lastIndexOf('.') + 1, CompletionTriggerKind.TriggerCharacter);
            const tags = (label: string) => items.find(i => i.label === label)?.tags ?? [];
            expect(items.map(i => i.label)).toEqual(expect.arrayContaining(['setDiscount(percent)', 'lineAmount(qty)', 'last()']));
            expect(tags('setDiscount(percent)')).toContain(CompletionItemTag.Deprecated);
            expect(tags('last()')).toContain(CompletionItemTag.Deprecated);
            expect(tags('lineAmount(qty)')).not.toContain(CompletionItemTag.Deprecated);
        } finally {
            documentation.mockRestore();
        }
    });
});
