import { AstUtils, EmptyFileSystem, LangiumDocument } from 'langium';
import { parseHelper } from 'langium/test';
import { beforeAll, describe, expect, test } from 'vitest';
import { CompletionTriggerKind, Diagnostic } from 'vscode-languageserver';
import { isJavaField, isJavaMethod, isMemberCall, isMethodCall, isSymbolRef, JavaClass, Model } from '../src/language/generated/ast.js';
import { UNKNOWN_JAVA_MEMBER_CODE } from '../src/language/validations/check-unknown-java-member.js';
import { createBBjTestServices } from './bbj-test-module.js';
import { initializeWorkspace } from './test-helper.js';

/**
 * Bug 35686: a protected Java member can be used inside a BBj class that extends the Java class
 * declaring it, on any receiver; nowhere else. Checked with bbjcpl -t (see java-protected-access.ts).
 * Fixture (bbj-test-module.ts): com.test.Control declares the protected method onEvent() and
 * field eventCount; com.test.Button extends Control and lists them too, without a declaringClass,
 * as an older service does. com.test.Slider also extends Control, and names the declaring classes.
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

    describe('the class that declares the member decides', () => {
        const inClass = (superClass: string, body: string) => `
class public Mine${superClass && ` extends ${superClass}`}
    method public void go()
        declare com.test.Slider s!
        ${body}
    methodend
classend
`;
        const program = (body: string) => `declare com.test.Slider s!\n${body}\n`;

        function protectedErrors(diagnostics: Diagnostic[]): string[] {
            return diagnostics.filter(d => d.data?.code === UNKNOWN_JAVA_MEMBER_CODE).map(d => Diagnostic.getMessageString(d));
        }

        test.each([
            ['a field a sibling inherits', 'com.test.Button', 'x = s!.eventCount', 'eventCount'],
            ['the same field, extending the declaring class', 'com.test.Control', 'x = s!.eventCount', 'eventCount'],
            ['a static method a sibling inherits', 'com.test.Button', 'x = com.test.Slider.register()', 'register'],
            ['a static field a sibling inherits', 'com.test.Button', 'x = com.test.Slider.KIND', 'KIND'],
            ['a member of java.lang.Object, extending nothing', '', 's!.finalize()', 'finalize'],
            ['a member of java.lang.Object, extending an unresolvable class', 'com.test.NoSuchClass', 's!.finalize()', 'finalize'],
        ])('usable: %s', async (_title, superClass, body, name) => {
            const { resolved, diagnostics } = await linked(inClass(superClass, body), name);
            expect(resolved).toBe(true);
            expect(protectedErrors(diagnostics)).toEqual([]);
        });

        test.each([
            ['a method the sibling redeclares', 'com.test.Button', 's!.onEvent()', 'onEvent', "Method 'onEvent' is protected in Slider"],
            ['the same method, extending its superclass', 'com.test.Control', 's!.onEvent()', 'onEvent', "Method 'onEvent' is protected in Slider"],
            ['an inherited field, extending nothing', '', 'x = s!.eventCount', 'eventCount', "Field 'eventCount' is protected in Control"],
            ['an inherited field, extending an unresolvable class', 'com.test.NoSuchClass', 'x = s!.eventCount', 'eventCount', "Field 'eventCount' is protected in Control"],
        ])('not usable: %s', async (_title, superClass, body, name, message) => {
            const { resolved, diagnostics } = await linked(inClass(superClass, body), name);
            expect(resolved).toBe(false);
            expect(protectedErrors(diagnostics)).toEqual([expect.stringContaining(message)]);
        });

        test.each([
            ['register', 'x = com.test.Slider.register()'],
            ['KIND', 'x = com.test.Slider.KIND'],
        ])('a static protected member (%s) is not usable extending nothing, nor in a program', async (name, body) => {
            expect((await linked(inClass('', body), name)).resolved).toBe(false);
            expect((await linked(program(body), name)).resolved).toBe(false);
        });

        test('a member of java.lang.Object is not usable in a program', async () => {
            const { resolved, diagnostics } = await linked(program('s!.finalize()'), 'finalize');
            expect(resolved).toBe(false);
            expect(protectedErrors(diagnostics)).toEqual(["Method 'finalize' is protected in Object: only code inside a BBj class can use it"]);
        });

        test('a BBj class that extends another BBj class has the Java superclass of that one', async () => {
            const base = 'class public Base extends com.test.Button\nclassend\n';
            expect((await linked(base + inClass('Base', 'x = s!.eventCount'), 'eventCount')).resolved).toBe(true);
            expect((await linked(base + inClass('Base', 's!.onEvent()'), 'onEvent')).resolved).toBe(false);
        });

        test('the same rule for a receiver that is a BBj class', async () => {
            const other = 'class public MySlider extends com.test.Slider\nclassend\n';
            const body = (use: string) => `declare MySlider m!\n        ${use}`;
            expect((await linked(other + inClass('com.test.Button', body('x = m!.eventCount')), 'eventCount')).resolved).toBe(true);
            expect((await linked(other + inClass('', body('m!.finalize()')), 'finalize')).resolved).toBe(true);
            const redeclared = await linked(other + inClass('com.test.Button', body('m!.onEvent()')), 'onEvent');
            expect(redeclared.resolved).toBe(false);
            expect(protectedErrors(redeclared.diagnostics)).toEqual([expect.stringContaining("Method 'onEvent' is protected in Slider")]);
        });
    });

    describe('a field and a method with the same name', () => {
        const inSlider = (body: string) => `
class public MySlider extends com.test.Slider
    method public void go()
        declare com.test.Slider s!
        ${body}
    methodend
classend
`;
        async function target(source: string, name: string) {
            const document = await parse(source);
            const ref = AstUtils.streamAllContents(document.parseResult.value)
                .map(n => isMemberCall(n) ? n.member : isSymbolRef(n) ? n.symbol : undefined)
                .find(r => r?.$refText === name);
            return ref?.ref;
        }

        test.each([
            ['x! = #mark()', 'mark'],
            ['x! = #this!.mark()', 'mark'],
            ['x! = s!.mark()', 'mark'],
            ['x! = com.test.Slider.level()', 'level'],
        ])('%s finds the method', async (body, name) => {
            expect(isJavaMethod(await target(inSlider(body), name))).toBe(true);
        });

        test.each([
            ['x = #mark', 'mark'],
            ['#mark = 1', 'mark'],
            ['x = #this!.mark', 'mark'],
            ['x = s!.mark', 'mark'],
            ['x = com.test.Slider.level', 'level'],
        ])('%s finds the field', async (body, name) => {
            expect(isJavaField(await target(inSlider(body), name))).toBe(true);
        });

        test('the call has the type of the method: a member of its result resolves', async () => {
            expect((await linked(inSlider('x! = s!.mark().getClass()'), 'getClass')).resolved).toBe(true);
        });
    });

    describe('protected overloads', () => {
        async function callType(source: string): Promise<string | undefined> {
            const document = await parse(source);
            const call = AstUtils.streamAllContents(document.parseResult.value).find(isMethodCall)!;
            const type = services.BBj.types.Inferer.getType(call) as JavaClass | undefined;
            return type?.name.split('.').pop();
        }
        const inClass = (superClass: string) => `
class public Mine extends ${superClass}
    method public void go()
        declare com.test.Slider s!
        s!.pick("x")
    methodend
classend
`;

        test('one that is not accessible does not decide the type of a call', async () => {
            expect(await callType('declare com.test.Slider s!\ns!.pick("x")\n')).toBe('String');
            expect(await callType(inClass('com.test.Button'))).toBe('String');
        });

        test('one that is accessible does', async () => {
            expect(await callType(inClass('com.test.Slider'))).toBe('HashMap');
        });

        test('hover and signature help leave out one that is not accessible', async () => {
            const shown = async (source: string) => {
                const document = await parse(source);
                const at = (offset: number) => ({ textDocument: { uri: document.uri.toString() }, position: document.textDocument.positionAt(offset) });
                const hover = await services.BBj.lsp.HoverProvider!.getHoverContent(document, at(source.indexOf('pick') + 1));
                const help = await services.BBj.lsp.SignatureHelp!.provideSignatureHelp(document, at(source.indexOf('"x"')));
                return { hover: JSON.stringify(hover?.contents), signatures: help?.signatures.map(s => s.label) };
            };
            const outside = await shown('declare com.test.Slider s!\ns!.pick("x")\n');
            expect(outside.hover).toContain('p_any');
            expect(outside.signatures).toEqual([expect.stringContaining('p_any')]);
            const inside = await shown(inClass('com.test.Slider'));
            expect(inside.hover).toContain('p_text');
            expect(inside.signatures).toHaveLength(2);
        });

        test('inlay hints name the parameter of the accessible overload', async () => {
            const labels = async (source: string) => {
                const document = await parse(source);
                const hints = await services.BBj.lsp.InlayHintProvider!.getInlayHints(document, {
                    textDocument: { uri: document.uri.toString() },
                    range: { start: { line: 0, character: 0 }, end: document.textDocument.positionAt(source.length) }
                });
                return (hints ?? []).map(h => String(h.label));
            };
            expect(await labels('declare com.test.Slider s!\ns!.pick("x")\n')).toEqual([expect.stringContaining('p_any')]);
            expect(await labels(inClass('com.test.Slider'))).toEqual([expect.stringContaining('p_text')]);
        });
    });
});
