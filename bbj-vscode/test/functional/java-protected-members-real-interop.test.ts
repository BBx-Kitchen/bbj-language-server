import { AstUtils, LangiumDocument } from 'langium';
import { NodeFileSystem } from 'langium/node';
import { parseHelper } from 'langium/test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver';
import { isMemberCall, isSymbolRef, Model } from '../../src/language/generated/ast.js';
import { createBBjServices } from '../../src/language/bbj-module.js';
import { UNKNOWN_JAVA_MEMBER_CODE } from '../../src/language/validations/check-unknown-java-member.js';
import { indexJavaClasspathDocument, initializeWorkspace, shouldRunBBjTests } from '../test-helper.js';

/**
 * Bug 35686 against the LIVE java-interop service: the protected members of the real
 * java.util.ArrayList (removeRange, and modCount inherited from AbstractList) resolve inside a
 * BBj class that extends it, and nowhere else. java-protected-members.test.ts covers the same
 * rule with fixture classes; this file proves that the service really sends those members.
 *
 * Needs a bbj-ls that lists protected members (BASIS/bbj-ls 6a5c84c, 2026-12-23). With an older
 * one the tests are skipped with a note, because the feature is not there to test.
 */
describe('Protected members of a real Java class (real interop)', async () => {
    const run = await shouldRunBBjTests();

    const services = createBBjServices(NodeFileSystem);
    const parse = parseHelper<Model>(services.BBj);
    let serviceListsProtected = false;

    beforeAll(async () => {
        if (!run) return;
        if (!services.BBj.java.JavadocProvider.isInitialized()) {
            services.BBj.java.JavadocProvider.initialize([], services.shared.workspace.FileSystemProvider);
        }
        const interop = services.BBj.java.JavaInteropService;
        interop.setConnectionConfig('127.0.0.1', 5008);
        await initializeWorkspace(services.shared);
        await interop.loadImplicitImports();
        await indexJavaClasspathDocument(services.shared);

        const arrayList = await interop.resolveClassByName('java.util.ArrayList');
        // A service that does not answer must fail here, not look like an old one.
        expect(arrayList.error).toBeUndefined();
        expect(arrayList.methods.some(m => m.name === 'add')).toBe(true);
        serviceListsProtected = arrayList.methods.some(m => m.name === 'removeRange');
    }, 120000);

    beforeEach(ctx => {
        if (run && !serviceListsProtected) {
            ctx.skip('the running bbj-ls does not list protected members (needs BASIS/bbj-ls 6a5c84c)');
        }
    });

    const myList = (body: string) => `
use java.util.ArrayList

class public MyList extends ArrayList
    method public void trim()
${body}
    methodend
classend
`;

    const validate = (source: string) => parse(source, { validation: true });

    /** Whether the only reference named `name` is linked. */
    function linked(document: LangiumDocument<Model>, name: string): boolean {
        const refs = AstUtils.streamAllContents(document.parseResult.value)
            .map(n => isMemberCall(n) ? n.member : isSymbolRef(n) ? n.symbol : undefined)
            .filter(r => r !== undefined && r.$refText === name).toArray();
        expect(refs).toHaveLength(1);
        return refs[0]!.ref !== undefined;
    }

    function messagesAbout(document: LangiumDocument, name: string): string[] {
        return (document.diagnostics ?? []).map(d => Diagnostic.getMessageString(d)).filter(m => m.includes(name));
    }

    test.runIf(run).each([
        ['#removeRange(0, 1)', 'removeRange'],
        ['#this!.removeRange(0, 1)', 'removeRange'],
        ['n = #modCount', 'modCount'],
    ])('inside the subclass %s resolves and is clean', async (statement, name) => {
        const document = await validate(myList(`        ${statement}`));
        expect(linked(document, name)).toBe(true);
        expect(messagesAbout(document, name)).toEqual([]);
    }, 60000);

    test.runIf(run)('outside, on an instance of the subclass, removeRange is one Error that says it is protected', async () => {
        const document = await validate(myList('        x = 1') + 'declare MyList ml!\nml! = new MyList()\nml!.removeRange(0, 1)\n');
        expect(linked(document, 'removeRange')).toBe(false);
        const errors = (document.diagnostics ?? []).filter(d => d.data?.code === UNKNOWN_JAVA_MEMBER_CODE);
        expect(errors).toHaveLength(1);
        expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
        expect(messagesAbout(document, 'removeRange')).toEqual([expect.stringContaining("Method 'removeRange' is protected in")]);
    }, 60000);

    test.runIf(run)('outside, on the Java class itself, removeRange is the same Error', async () => {
        const document = await validate('use java.util.ArrayList\ndeclare ArrayList al!\nal! = new ArrayList()\nal!.removeRange(0, 1)\n');
        expect(linked(document, 'removeRange')).toBe(false);
        expect(messagesAbout(document, 'removeRange')).toEqual([expect.stringContaining("Method 'removeRange' is protected in")]);
    }, 60000);

    test.runIf(run)('outside, a public method of the subclass stays clean', async () => {
        const document = await validate(myList('        x = 1') + 'declare MyList ml!\nml! = new MyList()\nml!.add("x")\n');
        expect(linked(document, 'add')).toBe(true);
        expect(messagesAbout(document, 'add')).toEqual([]);
    }, 60000);
});
