import { EmptyFileSystem, LangiumDocument } from 'langium';
import { parseHelper } from 'langium/test';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { CompletionTriggerKind } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { BbjClass, isBbjClass, Program } from '../src/language/generated/ast.js';
import { createBBjTestServices } from './bbj-test-module.js';
import { initializeWorkspace } from './test-helper.js';

/** How BBj doc comments render where Langium's JSDoc parser or renderer does not follow Javadoc. */
describe('BBj doc comment rendering', () => {
    const services = createBBjTestServices(EmptyFileSystem);
    const parse = parseHelper<Program>(services.BBj);
    const documentation = services.BBj.documentation.DocumentationProvider;

    beforeAll(async () => {
        await initializeWorkspace(services.shared);
    });

    /** `class Calc` with `lines` as the doc comment of its method `add`. */
    function calc(...lines: string[]): string {
        return `
class public Other
    method public void reset()
    methodend
classend
class public Calc
    REM /**
${lines.map(line => `    REM  * ${line}`).join('\n')}
    REM  */
    method public BBjNumber add(BBjNumber p_a, BBjNumber p_b)
        methodret p_a
    methodend
classend
`;
    }

    function classNamed(document: LangiumDocument<Program>, name: string): BbjClass {
        return document.parseResult.value.statements.filter(isBbjClass).find(c => c.name === name)!;
    }

    /** The rendered comment of `Calc.add`, each link target cut to its `#Lline,column`. */
    function render(document: LangiumDocument<Program>): string {
        return documentation.getDocumentation(classNamed(document, 'Calc').members[0])!.replace(/\]\([^)#]*#L(\d+)%2C(\d+)\)/g, '](L$1,$2)');
    }

    async function rendered(...lines: string[]): Promise<string> {
        return render(await parse(calc(...lines)));
    }

    describe('an inline tag without text', () => {
        test('is dropped, the rest of the comment still renders', async () => {
            expect(await rendered('{@inheritDoc}', 'Adds {@code }two.', '@param p_a the first'))
                .toBe('Adds two.\n\n**Parameters**\n- `p_a` — the first');
        });

        test('does not cut off the completion list', async () => {
            const source = `${calc('{@inheritDoc}', '@return the sum')}declare Calc c!\nx = c!.`;
            const document = await parse(source);
            const list = await services.BBj.lsp.CompletionProvider!.getCompletion(document, {
                textDocument: { uri: document.uri.toString() },
                position: document.textDocument.positionAt(source.length),
                context: { triggerKind: CompletionTriggerKind.Invoked }
            });

            const add = list?.items.find(i => i.label === 'add(p_a, p_b)');
            expect(add?.documentation).toEqual({ kind: 'markdown', value: '**Returns** the sum' });
        });

        test('a comment that cannot be rendered is shown as it is written', async () => {
            const document = await parse(calc('See {@link Nowhere}.'));
            const spy = vi.spyOn(services.shared.workspace.IndexManager, 'allElements').mockImplementation(() => { throw new Error('test'); });
            try {
                expect(render(document)).toContain('See {@link Nowhere}.');
            } finally {
                spy.mockRestore();
            }
        });
    });

    describe('a block tag whose text starts with an inline tag', () => {
        test('keeps its text in its section', async () => {
            expect(await rendered('Sum.', '@throws {@link Other} when bad', '@throws {@link Nowhere} never', '@see {@link Other the other}',
                '@see {@link Nowhere Other one}', '@return {@code true} if ok', '@param {@code p_a} the', 'first', '@todo {@code x} later'))
                .toBe('Sum.\n\n**Parameters**\n- `p_a` — the first\n\n**Returns** `true` if ok\n\n'
                    + '**Throws**\n- [Other](L2,14) — when bad\n- `Nowhere` — never\n\n'
                    + '**See**\n- [the other](L2,14)\n- Other one\n\n*@todo*\n`x` later');
        });

        test('a link label with spaces is the whole name of the exception', async () => {
            expect(await rendered('@throws {@link Other the other} when bad')).toBe('**Throws**\n- [the other](L2,14) — when bad');
        });

        test('a parameter named by {@code} has its text in signature help', async () => {
            const document = await parse(`${calc('@param {@code p_a} the first')}declare Calc c!\nx = c!.add(1, 2)\n`);
            const help = await services.BBj.lsp.SignatureHelp!.provideSignatureHelp(document, {
                textDocument: { uri: document.uri.toString() },
                position: document.textDocument.positionAt(document.textDocument.getText().indexOf('1, 2'))
            });

            expect(help!.signatures[0].parameters![0].documentation).toEqual({ kind: 'markdown', value: 'the first' });
            expect(help!.signatures[0].documentation).toBeUndefined();
        });
    });

    test('a link target keeps the spaces inside its parameter list', async () => {
        expect(await rendered('{@link #add(BBjNumber, BBjNumber) label}, {@link #add(BBjNumber, BBjNumber)}, {@linkcode Other#reset() do reset}, {@link Nowhere#x(A, B) none}'))
            .toBe('[label](L10,29), [#add(BBjNumber, BBjNumber)](L10,29), [`do reset`](L3,24), none');
    });

    describe('Class#member links', () => {
        const other = (members: string) => `class public Elsewhere\n${members}classend\n`;
        const reset = 'method public void reset()\nmethodend\n';

        async function edit(document: LangiumDocument, text: string): Promise<void> {
            services.shared.workspace.TextDocuments.set(TextDocument.create(document.uri.toString(), 'bbj', document.textDocument.version + 1, text));
            await services.shared.workspace.DocumentBuilder.update([document.uri], []);
        }

        test('resolve in the same file, also after an edit moves the member', async () => {
            const document = await parse(calc('@see other#RESET'));
            expect(render(document)).toBe('**See**\n- [other#RESET](L3,24)');

            await edit(document, `\n\n${document.textDocument.getText()}`);
            expect(render(services.shared.workspace.LangiumDocuments.getDocument(document.uri) as LangiumDocument<Program>))
                .toBe('**See**\n- [other#RESET](L5,24)');
        });

        test('resolve in another file, and follow its edits', async () => {
            const documentUri = URI.file('/doc-comment/elsewhere.bbj').toString();
            const target = await parse(other(reset), { documentUri });
            const document = await parse(calc('@see Elsewhere#reset'));
            expect(render(document)).toBe('**See**\n- [Elsewhere#reset](L2,20)');

            await edit(target, other(`field public BBjNumber n\n${reset}`));
            expect(render(document)).toBe('**See**\n- [Elsewhere#reset](L3,20)');

            await edit(target, other(''));
            expect(render(document)).toBe('**See**\n- Elsewhere#reset');
        });
    });
});
