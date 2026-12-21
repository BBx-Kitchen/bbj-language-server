import { EmptyFileSystem } from 'langium';
import { parseHelper } from 'langium/test';
import { beforeAll, describe, expect, test } from 'vitest';
import { CompletionItem, CompletionTriggerKind } from 'vscode-languageserver';
import { Model } from '../src/language/generated/ast.js';
import { createBBjTestServices } from './bbj-test-module.js';
import { initializeWorkspace } from './test-helper.js';

/**
 * Editor documentation item 3: completion items for BBj class members and variables carry
 * the rendered doc comment, and their detail is the declaration (`BBjNumber total`), not
 * the internal AST type name (`FieldDecl`) Langium's default puts there.
 */
describe('Completion documentation for BBj members and variables', () => {
    const services = createBBjTestServices(EmptyFileSystem);
    const parse = parseHelper<Model>(services.BBj);

    beforeAll(async () => {
        await initializeWorkspace(services.shared);
    });

    async function completeAt(source: string, marker: string): Promise<CompletionItem[]> {
        const document = await parse(source);
        const offset = source.lastIndexOf(marker) + marker.length;
        const list = await services.BBj.lsp.CompletionProvider!.getCompletion(document, {
            textDocument: { uri: document.uri.toString() },
            position: document.textDocument.positionAt(offset),
            context: { triggerKind: CompletionTriggerKind.Invoked }
        });
        return list?.items ?? [];
    }

    const calc = `
class public Calc
    REM /**
    REM  * The total so far.
    REM  */
    field public BBjNumber total
    REM /**
    REM  * Adds two numbers.
    REM  * @param p_a the first number
    REM  * @return the sum
    REM  */
    method public BBjNumber add(BBjNumber p_a)
        methodret p_a
    methodend
classend
declare Calc c!
`;

    test('a documented field shows its comment and its declaration as detail', async () => {
        const items = await completeAt(`${calc}c!.`, 'c!.');
        const total = items.find(i => i.label === 'total');
        expect(total?.detail).toBe('BBjNumber total');
        expect(total?.documentation).toEqual({ kind: 'markdown', value: 'The total so far.' });
    });

    test('a documented method shows its rendered comment', async () => {
        const items = await completeAt(`${calc}c!.`, 'c!.');
        const add = items.find(i => i.label === 'add(p_a)');
        expect(add?.detail).toBe('add(BBjNumber p_a)');
        expect((add?.documentation as { value: string }).value)
            .toBe('Adds two numbers.\n\n**Parameters**\n- `p_a` — the first number\n\n**Returns** the sum');
    });

    test('a variable shows its type as detail', async () => {
        const items = await completeAt('name$ = "x"\ncount% = 1\nPRINT na', 'PRINT na');
        expect(items.find(i => i.label === 'name$')?.detail).toBe('string name$');
        const all = await completeAt('name$ = "x"\ncount% = 1\nPRINT co', 'PRINT co');
        expect(all.find(i => i.label === 'count%')?.detail).toBe('integer count%');
    });

    test('no completion item shows an internal AST type name as detail', async () => {
        const items = await completeAt(`${calc}x$ = "a"\ndim a$[2]\nPRINT `, 'PRINT ');
        const leaked = items.filter(i => i.detail !== undefined && /^[A-Z][A-Za-z]*(Decl|Class|Assignment|Statement|Ref)$/.test(i.detail));
        expect(leaked.map(i => `${i.label}: ${i.detail}`)).toEqual([]);
    });
});
