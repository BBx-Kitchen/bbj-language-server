import { AstUtils, EmptyFileSystem, LangiumDocument } from 'langium';
import { parseHelper } from 'langium/test';
import { beforeAll, describe, expect, test } from 'vitest';
import { CompletionTriggerKind, Diagnostic } from 'vscode-languageserver';
import { isMemberCall, isSymbolRef, Model } from '../src/language/generated/ast.js';
import { UNKNOWN_JAVA_MEMBER_CODE } from '../src/language/validations/check-unknown-java-member.js';
import { createBBjTestServices } from './bbj-test-module.js';
import { initializeWorkspace } from './test-helper.js';

/**
 * Bug 35686: a BBj class that extends a Java class can use its protected members; nothing else
 * can. Rule from the engine (JavaTypeBase.AccessVisitor.visitBBjType3), checked with bbjcpl -t
 * on `class public MyList extends java.util.ArrayList` (see java-protected-access.ts).
 * Fixture (bbj-test-module.ts): com.test.Control declares the protected method onEvent() and
 * field eventCount; com.test.Button extends Control and lists them too, as java-interop does.
 */
describe('Protected Java members', () => {
    const services = createBBjTestServices(EmptyFileSystem);
    const parse = parseHelper<Model>(services.BBj);

    beforeAll(async () => {
        await initializeWorkspace(services.shared);
    });

    /** Whether the member reference named `name` (n-th occurrence, 0-based) is linked. */
    async function linked(source: string, name: string, occurrence = 0): Promise<{ resolved: boolean, diagnostics: Diagnostic[] }> {
        const document = await parse(source, { validation: true });
        const refs = AstUtils.streamAllContents(document.parseResult.value)
            .map(n => isMemberCall(n) ? n.member : isSymbolRef(n) ? n.symbol : undefined)
            .filter(r => r !== undefined && r.$refText === name).toArray();
        const ref = refs[occurrence];
        if (!ref) throw new Error(`no reference ${name} #${occurrence}`);
        return { resolved: ref.ref !== undefined, diagnostics: document.diagnostics ?? [] };
    }

    async function completionLabels(source: string): Promise<string[]> {
        const offset = source.indexOf('|');
        const document: LangiumDocument = await parse(source.replace('|', ''));
        const list = await services.BBj.lsp.CompletionProvider!.getCompletion(document, {
            textDocument: { uri: document.uri.toString() },
            position: document.textDocument.positionAt(offset),
            context: { triggerKind: CompletionTriggerKind.TriggerCharacter, triggerCharacter: '.' }
        });
        return (list?.items ?? []).map(i => i.label);
    }

    const okButton = (body: string) => `
class public OkButton extends com.test.Button
    method public void press()
${body}
    methodend
classend
`;

    test('inside the subclass: #onEvent(), #this!.onEvent(), #eventCount', async () => {
        expect((await linked(okButton('        #onEvent()'), 'onEvent')).resolved).toBe(true);
        expect((await linked(okButton('        #this!.onEvent()'), 'onEvent')).resolved).toBe(true);
        expect((await linked(okButton('        x = #eventCount'), 'eventCount')).resolved).toBe(true);
    });

    test('inside the subclass: a receiver of the Java superclass or one of its superclasses', async () => {
        expect((await linked(okButton('        declare com.test.Button b!\n        b!.onEvent()'), 'onEvent')).resolved).toBe(true);
        expect((await linked(okButton('        declare com.test.Control c!\n        c!.onEvent()'), 'onEvent')).resolved).toBe(true);
        expect((await linked(okButton('        declare OkButton o!\n        o!.onEvent()'), 'onEvent')).resolved).toBe(true);
    });

    test('a BBj subclass of the subclass', async () => {
        const source = okButton('') + `
class public BigButton extends OkButton
    method public void push()
        #onEvent()
    methodend
classend
`;
        expect((await linked(source, 'onEvent')).resolved).toBe(true);
    });

    test('in a program: not on a Java receiver, with an Error that says it is protected', async () => {
        const { resolved, diagnostics } = await linked('declare com.test.Button b!\nb!.onEvent()\n', 'onEvent');
        expect(resolved).toBe(false);
        const errors = diagnostics.filter(d => d.data?.code === UNKNOWN_JAVA_MEMBER_CODE);
        expect(errors).toHaveLength(1);
        expect(Diagnostic.getMessageString(errors[0])).toContain('protected');
    });

    test('in a program: not on an instance of the BBj subclass', async () => {
        const source = okButton('        x = 1') + 'declare OkButton o!\no! = new OkButton()\no!.onEvent()\n';
        const { resolved, diagnostics } = await linked(source, 'onEvent');
        expect(resolved).toBe(false);
        const errors = diagnostics.filter(d => d.data?.code === UNKNOWN_JAVA_MEMBER_CODE);
        expect(errors.map(d => Diagnostic.getMessageString(d))).toEqual([expect.stringContaining("Method 'onEvent' is protected in")]);
        // The Error replaces the linking Warning on the same reference.
        expect(diagnostics.filter(d => Diagnostic.getMessageString(d).includes('Could not resolve reference'))).toHaveLength(0);
    });

    test('an unknown member of a BBj subclass keeps the linking Warning', async () => {
        const source = okButton('        x = 1') + 'declare OkButton o!\no! = new OkButton()\no!.noSuchThing()\n';
        const { resolved, diagnostics } = await linked(source, 'noSuchThing');
        expect(resolved).toBe(false);
        expect(diagnostics.filter(d => d.data?.code === UNKNOWN_JAVA_MEMBER_CODE)).toHaveLength(0);
        expect(diagnostics.some(d => Diagnostic.getMessageString(d).includes('noSuchThing'))).toBe(true);
    });

    test('in a BBj class that does not extend it', async () => {
        const source = `
class public Other
    method public void t()
        declare com.test.Button b!
        b!.onEvent()
    methodend
classend
`;
        expect((await linked(source, 'onEvent')).resolved).toBe(false);
    });

    test('public members are unaffected everywhere', async () => {
        expect((await linked('declare com.test.Button b!\nb!.click()\n', 'click')).resolved).toBe(true);
    });

    test('completion offers the protected method inside the subclass only', async () => {
        const inside = await completionLabels(okButton('        declare com.test.Button b!\n        b!.|'));
        expect(inside.some(l => l.startsWith('onEvent'))).toBe(true);
        const outside = await completionLabels('declare com.test.Button b!\nb!.|\n');
        expect(outside.some(l => l.startsWith('click'))).toBe(true);
        expect(outside.some(l => l.startsWith('onEvent'))).toBe(false);
    });
});
