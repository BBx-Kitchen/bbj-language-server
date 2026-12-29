import { EmptyFileSystem } from 'langium';
import { parseHelper } from 'langium/test';
import { beforeAll, describe, expect, test } from 'vitest';
import { Model } from '../src/language/generated/ast.js';
import { createBBjTestServices } from './bbj-test-module.js';
import { initializeWorkspace } from './test-helper.js';

/** Which signature and which parameter signature help marks, and which overload hover shows. */
describe('Signature help and hover on a call', () => {
    const services = createBBjTestServices(EmptyFileSystem);
    const parse = parseHelper<Model>(services.BBj);

    beforeAll(async () => {
        await initializeWorkspace(services.shared);
    });

    const source = `
class public Cust
    method public Cust()
    methodend
    method public Cust(BBjString id$)
    methodend
    method public Cust(BBjNumber n)
    methodend
    method public Cust(BBjString id$, BBjNumber n)
    methodend
    method public Cust foo()
    methodend
    method public Cust foo(BBjString a$)
    methodend
    method public Cust foo(BBjNumber a)
    methodend
    method public Cust foo(BBjString a$, BBjNumber b)
    methodend
classend
declare Cust c!
n = 5
`;

    // `|` marks the cursor.
    async function at(line: string) {
        const document = await parse(`${source}${line.replace('|', '')}\n`);
        return { document, params: {
            textDocument: { uri: document.uri.toString() },
            position: document.textDocument.positionAt(source.length + line.indexOf('|'))
        } };
    }

    async function signatureHelp(line: string) {
        const { document, params } = await at(line);
        return services.BBj.lsp.SignatureHelp!.provideSignatureHelp(document, params);
    }

    async function hover(line: string): Promise<string | undefined> {
        const { document, params } = await at(line);
        const content = await services.BBj.lsp.HoverProvider!.getHoverContent(document, params);
        return (content?.contents as { value: string } | undefined)?.value;
    }

    for (const [line, label] of [
        ['c!.foo(|n)', 'foo(BBjString a$)'],
        ['z! = new Cust(|n)', 'Cust(BBjString id$)'],
        ['c!.foo(|5)', 'foo(BBjNumber a)'],
        ['c!.foo(|)', 'foo()'],
        ['c!.foo("a",|)', 'foo(BBjString a$, BBjNumber b)'],
        ['z! = new Cust(|5)', 'Cust(BBjNumber n)']
    ]) {
        test(`${line} marks ${label}`, async () => {
            const help = await signatureHelp(line);
            expect(help!.signatures[help!.activeSignature!].label).toBe(label);
        });
    }

    test('hover on a call whose arguments fit several overloads shows the first of those', async () => {
        expect(await hover('c!.f|oo(n)')).toContain('foo(BBjString a$)');
        expect(await hover('c!.f|oo(5)')).toContain('foo(BBjNumber a)');
    });

    test('new X[...] is an array: hover shows the class, and there is no signature help', async () => {
        for (const line of ['z! = new C|ust[3]', 'z! = new C|ust[(3)]']) {
            expect(await hover(line)).toBe('__class Cust__\n\n');
        }
        for (const line of ['z! = new Cust[|3]', 'z! = new Cust[(|3)]', 'z! = new Cust[(3)|]']) {
            expect(await signatureHelp(line)).toBeUndefined();
        }
    });

    for (const [line, parameter] of [
        ['z! = new Cust(|)', 0],
        ['z! = new Cust(|"a",1)', 0],
        ['z! = new Cust("a"|,1)', 0],
        ['z! = new Cust("a",|1)', 1],
        ['z! = new Cust("a",1|)', 1],
        ['c!.foo(|)', 0],
        ['c!.foo("a"|)', 0],
        ['c!.foo("a",|)', 1],
        ['c!.foo("a",1|)', 1],
        ['c!.foo("a",len("b")|)', 1],
        ['c!.foo("a",c!.foo(1|))', 0],
        ['c!.foo(n[1,2]|)', 0],
        ['c!.foo("a",1).foo("b"|)', 0],
        ['c!.foo("a",1).foo("b",1|)', 1]
    ] as const) {
        test(`${line} marks parameter ${parameter}`, async () => {
            expect((await signatureHelp(line))!.activeParameter).toBe(parameter);
        });
    }

    describe('the cursor on a space in a complete call', () => {
        for (const [line, label, parameter] of [
            ['c!.foo("a",| 1)', 'foo(BBjString a$, BBjNumber b)', 1],
            ['c!.foo("a", | 1)', 'foo(BBjString a$, BBjNumber b)', 1],
            ['c!.foo("a"| , 1)', 'foo(BBjString a$, BBjNumber b)', 0],
            ['c!.foo(| "a", 1)', 'foo(BBjString a$, BBjNumber b)', 0],
            ['c!.foo(| )', 'foo()', 0],
            ['z! = new Cust("a",| 1)', 'Cust(BBjString id$, BBjNumber n)', 1],
            ['c!.foo("a"| + new Cust(5).foo(), 1)', 'foo(BBjString a$, BBjNumber b)', 0],
            ['z! = new Cust(len("b")| , 1)', 'Cust(BBjString id$, BBjNumber n)', 0]
        ] as const) {
            test(`${JSON.stringify(line)} marks ${label}, parameter ${parameter}`, async () => {
                const help = await signatureHelp(line);
                expect(help!.signatures[help!.activeSignature!].label).toBe(label);
                expect(help!.activeParameter).toBe(parameter);
            });
        }

        test('there is no signature help on a space outside the call', async () => {
            for (const line of ['c!.foo("a")| ', 'n =| len("a")', 'c!.foo("a") |; n = 2', 'print n| ']) {
                expect(await signatureHelp(line), line).toBeUndefined();
            }
        });
    });

    describe('a call that is not complete yet', () => {
        for (const [line, label, parameter] of [
            ['c!.foo(|', 'foo()', 0],
            ['c!.foo("a",|', 'foo(BBjString a$, BBjNumber b)', 1],
            ['c!.foo("a", |', 'foo(BBjString a$, BBjNumber b)', 1],
            ['c!.foo("a", 1|', 'foo(BBjString a$, BBjNumber b)', 1],
            ['c!.foo(|5', 'foo(BBjNumber a)', 0],
            ['c!.foo("a|', 'foo(BBjString a$)', 0],
            ['z! = new Cust(|', 'Cust()', 0],
            ['z! = new Cust("a", |', 'Cust(BBjString id$, BBjNumber n)', 1],
            ['c!.foo("a", c!.foo(|', 'foo()', 0],
            ['c!.foo(("a"), |', 'foo(BBjString a$, BBjNumber b)', 1],
            ['c!.foo("a", n[1, |', 'foo(BBjString a$, BBjNumber b)', 1],
            ['c!.foo("a;(",|', 'foo(BBjString a$, BBjNumber b)', 1],
            ['n = 1; c!.foo("a", |; n = 2', 'foo(BBjString a$, BBjNumber b)', 1],
            ['if c!.foo("a", | then n = 1', 'foo(BBjString a$, BBjNumber b)', 1],
            ['z! = new Cust("a",|)', 'Cust(BBjString id$, BBjNumber n)', 1],
            ['z! = new Cust("a", |)', 'Cust(BBjString id$, BBjNumber n)', 1],
            ['z! = new Cust(|, 1)', 'Cust(BBjString id$, BBjNumber n)', 0],
            ['c!.foo("a", new Cust("a", |), 1)', 'Cust(BBjString id$, BBjNumber n)', 1],
            ['c!.foo("a", |\nprint n\nc!.foo()', 'foo(BBjString a$, BBjNumber b)', 1]
        ] as const) {
            test(`${JSON.stringify(line)} marks ${label}, parameter ${parameter}`, async () => {
                const help = await signatureHelp(line);
                expect(help!.signatures[help!.activeSignature!].label).toBe(label);
                expect(help!.activeParameter).toBe(parameter);
            });
        }

        test('there is no signature help in a remark or outside a call', async () => {
            for (const line of ['rem c!.foo("a", |', 'n = (1 + |', 'print n|', 'print n, |']) {
                expect(await signatureHelp(line), line).toBeUndefined();
            }
        });

        test('the document itself is not changed or replaced', async () => {
            const { document, params } = await at('c!.foo("a", |');
            const { value } = document.parseResult;
            const text = document.textDocument.getText();
            await services.BBj.lsp.SignatureHelp!.provideSignatureHelp(document, params);
            expect(document.parseResult.value).toBe(value);
            expect(document.textDocument.getText()).toBe(text);
            expect(services.shared.workspace.LangiumDocuments.getDocument(document.uri)).toBe(document);
        });
    });
});
