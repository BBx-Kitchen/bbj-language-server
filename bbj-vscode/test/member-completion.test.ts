import { EmptyFileSystem, LangiumDocument } from 'langium';
import { parseHelper } from 'langium/test';
import { beforeAll, describe, expect, test } from 'vitest';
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
});
