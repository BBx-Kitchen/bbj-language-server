import { EmptyFileSystem } from 'langium';
import { parseHelper } from 'langium/test';
import { beforeAll, describe, expect, test } from 'vitest';
import { CompletionItemKind, CompletionTriggerKind } from 'vscode-languageserver';
import { JavaMethod, JavaMethodParameter, Model } from '../src/language/generated/ast.js';
import { createBBjTestServices } from './bbj-test-module.js';
import { initializeWorkspace } from './test-helper.js';

/**
 * #774: a BBj class's constructors are its methods named like the class. Hover on the class
 * name in `new Customer(...)` shows the constructor the call selects with its doc comment,
 * signature help inside `new Customer(` lists the constructors, and constructor completion
 * offers them (it looked for methods named `create`, which BBj does not use).
 */
describe('BBj constructors in hover, signature help and completion', () => {
    const services = createBBjTestServices(EmptyFileSystem);
    const parse = parseHelper<Model>(services.BBj);

    beforeAll(async () => {
        await initializeWorkspace(services.shared);
    });

    const source = `
class public Customer
    field public BBjString Id$
    REM /**
    REM  * Creates a customer with no orders yet.
    REM  *
    REM  * @param id$ The customer number
    REM  * @param name$ The customer's name
    REM  */
    method public Customer(BBjString id$, BBjString name$)
        #Id$ = id$
    methodend
    REM /**
    REM  * Creates an anonymous customer.
    REM  */
    method public Customer()
    methodend
classend

c! = new Customer("C-1", "Acme")
d! = new Customer()
`;

    test('hover on the class name of a new call shows the selected constructor and its doc comment', async () => {
        const document = await parse(source);
        const text = document.textDocument.getText();
        const hoverAt = async (after: string) => {
            const offset = text.indexOf('Customer', text.indexOf(after));
            const hover = await services.BBj.lsp.HoverProvider!.getHoverContent(document, {
                textDocument: { uri: document.uri.toString() },
                position: document.textDocument.positionAt(offset)
            });
            return (hover?.contents as { value: string } | undefined)?.value ?? '';
        };

        const two = await hoverAt('c! = new ');
        expect(two).toContain('__new Customer(BBjString id$, BBjString name$)__');
        expect(two).toContain('Creates a customer with no orders yet.');
        expect(two).toContain('The customer number');

        const none = await hoverAt('d! = new ');
        expect(none).toContain('__new Customer()__');
        expect(none).toContain('Creates an anonymous customer.');
    });

    test('signature help inside new Customer( lists the constructors, the selected one active', async () => {
        const document = await parse(source);
        const text = document.textDocument.getText();
        const help = await services.BBj.lsp.SignatureHelp!.provideSignatureHelp(document, {
            textDocument: { uri: document.uri.toString() },
            position: document.textDocument.positionAt(text.indexOf('"Acme"'))
        });

        expect(help).toBeDefined();
        expect(help!.signatures.map(s => s.label)).toEqual([
            'Customer(BBjString id$, BBjString name$)',
            'Customer()'
        ]);
        expect(help!.activeSignature).toBe(0);
        expect(help!.activeParameter).toBe(1);
        const active = help!.signatures[0];
        expect((active.documentation as { value: string }).value).toContain('Creates a customer with no orders yet.');
        expect((active.parameters![1].documentation as { value: string }).value).toBe("The customer's name");

        // The constructor without parameters is declared second.
        const none = await services.BBj.lsp.SignatureHelp!.provideSignatureHelp(document, {
            textDocument: { uri: document.uri.toString() },
            position: document.textDocument.positionAt(text.indexOf(')', text.indexOf('d! = new ')))
        });
        expect(none!.activeSignature).toBe(1);
    });

    test('constructor completion offers the methods named like the class', async () => {
        const text = source + 'e! = new Customer()\n';
        const document = await parse(text);
        const list = await services.BBj.lsp.CompletionProvider!.getCompletion(document, {
            textDocument: { uri: document.uri.toString() },
            position: document.textDocument.positionAt(text.lastIndexOf(')')),
            context: { triggerKind: CompletionTriggerKind.Invoked }
        });
        const constructors = (list?.items ?? []).filter(i => i.kind === 4).map(i => i.label);

        expect(constructors).toEqual(['Customer(id$, name$)', 'Customer()']);
    });

    describe('constructor items only where the argument list is empty', () => {
        const usage = `${source}name$ = "x"\n`;

        // `|` marks the cursor.
        async function completeAt(line: string, triggerCharacter?: string) {
            const text = `${usage}${line}\n`;
            const offset = text.indexOf('|');
            const document = await parse(text.replace('|', ''));
            const list = await services.BBj.lsp.CompletionProvider!.getCompletion(document, {
                textDocument: { uri: document.uri.toString() },
                position: document.textDocument.positionAt(offset),
                context: triggerCharacter
                    ? { triggerKind: CompletionTriggerKind.TriggerCharacter, triggerCharacter }
                    : { triggerKind: CompletionTriggerKind.Invoked }
            });
            const items = list?.items ?? [];
            return {
                labels: items.map(i => i.label),
                constructors: items.filter(i => i.kind === CompletionItemKind.Constructor).map(i => i.label)
            };
        }

        beforeAll(async () => {
            // The HashMap test double has no constructors: give it the no-arg and the capacity one.
            const hashMap = services.BBj.java.JavaInteropService.getResolvedClass('java.util.HashMap')!;
            const constructor = (...parameters: string[]): JavaMethod => {
                const method = {
                    $type: JavaMethod.$type, $container: hashMap, $containerProperty: 'constructors',
                    name: 'HashMap', returnType: 'void', parameters: [], deprecated: false
                } as unknown as JavaMethod;
                method.parameters = parameters.map(name => ({
                    $type: JavaMethodParameter.$type, $container: method, $containerProperty: 'parameters', name, type: 'int'
                } as JavaMethodParameter));
                return method;
            };
            hashMap.constructors.push(constructor(), constructor('capacity'));
        });

        for (const [className, expected] of [
            ['Customer', ['Customer(id$, name$)', 'Customer()']],
            ['java.util.HashMap', ['HashMap()', 'HashMap(int capacity)']]
        ] as const) {
            for (const line of [`z! = new ${className}(|)`, `z! = new ${className}( | )`, `z! = new Customer("a", new ${className}(|))`]) {
                test(`offered at ${line}`, async () => {
                    expect((await completeAt(line)).constructors).toEqual(expected);
                    expect((await completeAt(line, '(')).constructors).toEqual(expected);
                });
            }

            for (const line of [`z! = new ${className}(na|)`, `z! = new ${className}(name$, len(na|))`, `z! = new ${className}(len(|))`]) {
                test(`variables, not constructors, at ${line}`, async () => {
                    const { labels, constructors } = await completeAt(line);
                    expect(constructors).toEqual([]);
                    expect(labels).toContain('name$');
                });
            }

            for (const line of [`z! = new ${className}(name$, na|)`, `z! = new ${className}(|name$)`, `z! = new ${className}()|`, `z! = new ${className}[|3]`]) {
                test(`not offered at ${line}`, async () => {
                    expect((await completeAt(line)).constructors).toEqual([]);
                });
            }

            test(`typing ( after len inside new ${className}( offers nothing`, async () => {
                expect((await completeAt(`z! = new ${className}(len(|))`, '(')).labels).toEqual([]);
            });
        }

        test('the class name of a new call completes to the class', async () => {
            const { labels, constructors } = await completeAt('z! = new Cust|omer()');
            expect(constructors).toEqual([]);
            expect(labels).toContain('Customer');
        });
    });
});
