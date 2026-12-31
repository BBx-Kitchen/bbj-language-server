import { AstUtils, DocumentState, URI, type FileSystemNode, type FileSystemProvider } from 'langium';
import { parseHelper } from 'langium/test';
import { Diagnostic } from 'vscode-languageserver';
import { describe, expect, test, vi } from 'vitest';
import { createBBjTestServices } from './bbj-test-module.js';
import { BBjWorkspaceManager } from '../src/language/bbj-ws-manager.js';
import { recallLangiumSnapshot } from '../src/language/bbj-diagnostic-reconciliation.js';
import { isUse, type Model } from '../src/language/generated/ast.js';

/**
 * A file opened without a workspace folder gets the PREFIX of config.bbx (#751). The working
 * directory, here the file's own directory, still comes first, and nothing is indexed in
 * advance, so the files it uses have to be loaded in that order.
 */

class InMemoryFileSystemProvider implements FileSystemProvider {
    private readonly files: Map<string, string>;
    constructor(files: Record<string, string>) {
        this.files = new Map(Object.entries(files).map(([file, text]) => [URI.file(file).fsPath, text]));
    }
    async stat(uri: URI): Promise<FileSystemNode> { return this.statSync(uri); }
    statSync(uri: URI): FileSystemNode {
        const isFile = this.files.has(uri.fsPath);
        return { isFile, isDirectory: !isFile, uri };
    }
    async exists(uri: URI): Promise<boolean> { return this.existsSync(uri); }
    existsSync(uri: URI): boolean { return this.files.has(uri.fsPath); }
    async readFile(uri: URI): Promise<string> { return this.readFileSync(uri); }
    readFileSync(uri: URI): string {
        const content = this.files.get(uri.fsPath);
        if (content === undefined) throw new Error(`ENOENT: ${uri.fsPath}`);
        return content;
    }
    async readBinary(uri: URI): Promise<Uint8Array> { return this.readBinarySync(uri); }
    readBinarySync(uri: URI): Uint8Array { return new TextEncoder().encode(this.readFileSync(uri)); }
    async readDirectory(): Promise<FileSystemNode[]> { return []; }
    readDirectorySync(): FileSystemNode[] { return []; }
    /** Changes a file on disk, or deletes it, without telling the server. */
    set(file: string, text: string | undefined): void {
        const path = URI.file(file).fsPath;
        if (text === undefined) this.files.delete(path); else this.files.set(path, text);
    }
}

const helper = (extra = '') => `class public Helper\nclassend\n${extra}`;

/** Opens /work/main.bbj against `files`, with the PREFIX /pfx read from config.bbx. */
async function openMain(text: string, files: Record<string, string>, folders: string[] = []) {
    const fileSystem = new InMemoryFileSystemProvider({ '/cfg/config.bbx': 'PREFIX "/pfx/"\n', ...files });
    const services = createBBjTestServices({ fileSystemProvider: () => fileSystem });
    const wsManager = services.shared.workspace.WorkspaceManager as BBjWorkspaceManager;
    vi.spyOn(wsManager, 'getResolvedConfigPath').mockReturnValue(
        { path: URI.file('/cfg/config.bbx').fsPath, source: 'setting', exists: true, problem: null });
    const workspaceFolders = folders.map(folder => ({ uri: URI.file(folder).toString(), name: folder }));
    await wsManager.initializeWorkspace(workspaceFolders);
    // The test harness does not record the folders itself
    (wsManager as unknown as { folders: typeof workspaceFolders }).folders = workspaceFolders;
    const doc = await parseHelper<Model>(services.BBj)(text, { documentUri: URI.file('/work/main.bbj').toString(), validation: true });
    const documents = services.shared.workspace.LangiumDocuments;
    const builder = services.shared.workspace.DocumentBuilder;
    let checks = 0;
    builder.onDocumentPhase(DocumentState.Validated, checked => { if (checked === doc) checks++; });
    return {
        wsManager,
        setFile: (file: string, text: string | undefined) => fileSystem.set(file, text),
        /** Opens main.bbj in the editor, which a file inside PREFIX needs to be checked at all. */
        openInEditor: () => {
            const { textDocument } = doc;
            vi.spyOn(services.shared.workspace.TextDocuments, 'get').mockImplementation(
                uri => uri.toString() === doc.uri.toString() ? textDocument : undefined);
        },
        /** How often main.bbj was checked since it was opened. */
        checks: () => checks,
        /** Rebuilds as after an edit of main.bbj, or after the client reported other files. */
        rebuild: (changed = ['/work/main.bbj'], deleted: string[] = []) => {
            fileSystem.set('/work/main.bbj', text);
            return builder.update(changed.map(file => URI.file(file)), deleted.map(file => URI.file(file)));
        },
        diagnostics: () => (doc.diagnostics ?? []).map(d => `${d.severity}:${d.range.start.line + 1} ${Diagnostic.getMessageString(d)}`),
        messages: () => (doc.diagnostics ?? []).map(d => Diagnostic.getMessageString(d)),
        /** Everything the last validation found, before errors hide the warnings. */
        remembered: () => (recallLangiumSnapshot(doc)?.diagnostics ?? []).map(d => Diagnostic.getMessageString(d)),
        /** The files that the USE statements of main.bbj link to. */
        useTargets: () => AstUtils.streamAllContents(doc.parseResult.value).filter(isUse)
            .map(use => use.bbjClass?.ref && AstUtils.getDocument(use.bbjClass.ref).uri.path).toArray(),
        loaded: (file: string) => documents.getDocument(URI.file(file)),
    };
}

describe('USE in a file opened without a workspace folder (#751)', () => {
    const USE = 'use ::Helper.bbj::Helper\n';

    test('the file next to it wins over a PREFIX file of the same name', async () => {
        const main = await openMain(USE, { '/work/Helper.bbj': helper(), '/pfx/Helper.bbj': helper() });
        expect(main.useTargets()).toEqual(['/work/Helper.bbj']);
        expect(main.loaded('/pfx/Helper.bbj')).toBeUndefined();
        expect(main.messages()).toEqual([]);
    });

    test('a file that is only in PREFIX is found there', async () => {
        const main = await openMain(USE, { '/pfx/Helper.bbj': helper() });
        expect(main.useTargets()).toEqual(['/pfx/Helper.bbj']);
        expect(main.messages()).toEqual([]);
    });

    test('a file next to it can use another file next to it', async () => {
        const main = await openMain(USE, {
            '/work/Helper.bbj': helper('use ::Second.bbj::Second\n'),
            '/work/Second.bbj': 'class public Second\nclassend\n',
            '/pfx/Second.bbj': 'class public Second\nclassend\n',
        });
        expect(main.loaded('/work/Second.bbj')).toBeDefined();
        expect(main.loaded('/pfx/Second.bbj')).toBeUndefined();
    });

    test('the same holds for a file outside the open folder, as when IntelliJ opens one', async () => {
        const main = await openMain(USE, { '/work/Helper.bbj': helper(), '/pfx/Helper.bbj': helper() }, ['/project']);
        expect(main.useTargets()).toEqual(['/work/Helper.bbj']);
        expect(main.messages()).toEqual([]);
    });

    test('a file loaded only for USE reports no errors of its own', async () => {
        const main = await openMain(USE, { '/work/Helper.bbj': helper('use ::missing.bbj::Missing\n') });
        expect(main.useTargets()).toEqual(['/work/Helper.bbj']);
        expect(main.loaded('/work/Helper.bbj')!.diagnostics ?? []).toEqual([]);
    });

    test('a path that leaves the directory is not read', async () => {
        const main = await openMain('use ::../secret/Helper.bbj::Helper\n', { '/secret/Helper.bbj': helper() });
        expect(main.loaded('/secret/Helper.bbj')).toBeUndefined();
    });

    test('a PREFIX library keeps resolving its own USE through PREFIX', async () => {
        const main = await openMain('use ::sub/Lib.bbj::Lib\n', {
            '/pfx/sub/Lib.bbj': 'use ::Helper.bbj::Helper\nclass public Lib\nclassend\n',
            '/pfx/sub/Helper.bbj': helper(),
            '/pfx/Helper.bbj': helper(),
        });
        expect(main.loaded('/pfx/Helper.bbj')).toBeDefined();
        expect(main.loaded('/pfx/sub/Helper.bbj')).toBeUndefined();
    });
});

describe('RUN and CALL in a file opened without a workspace folder (#751)', () => {
    const unresolved = (messages: string[]) => messages.filter(message => message.includes('could not be resolved in the project directory'));

    test('an unknown program is not flagged, although config.bbx has a PREFIX', async () => {
        const main = await openMain('CALL "orders.bbj"\nRUN "orders.bbj"\n', {});
        expect(main.wsManager.getSettings()?.prefixes).toEqual(['/pfx/']);
        expect(unresolved(main.messages())).toEqual([]);
    });

    test('with a folder open it is still flagged', async () => {
        const main = await openMain('CALL "orders.bbj"\n', {}, ['/work']);
        expect(unresolved(main.messages())).toHaveLength(1);
    });
});

describe('USE of a tokenized file (#764, #90)', () => {
    const TOKENIZED = '<<bbj>>\u0004\u0000xx';
    const PFX = '/pfx/translations/bbtranslator.bbj';
    const USE = 'use ::translations/bbtranslator.bbj::BBTranslator\n';
    const SOURCE = `class public BBTranslator
  method public static BBTranslator getInstance(BBjString a!)
    methodret new BBTranslator()
  methodend
  method public BBTranslator clearCache()
    methodret #this!
  methodend
  method public void inherited()
  methodend
classend
`;
    const PROGRAM = `${USE}declare BBTranslator t!
declare bbtranslator lower!
t! = BBTranslator.getInstance("a")
t!.clearCache().clearCache()
lower!.clearCache()
u! = BBTranslator.getInstance("b").clearCache()
u!.clearCache()
v! = new BBTranslator()
v!.clearCache()
w! = cast(BBTranslator, u!)
w!.clearCache()
s! = new Sub()
s!.inherited()
s!.get(t!).clearCache()
class public Sub extends BBTranslator
  field private BBTranslator f!
  method public BBTranslator get(BBTranslator p!)
    p!.clearCache()
    #f!.clearCache()
    #inherited()
    #this!.inherited()
    #super!.inherited()
    methodret p!
  methodend
classend
`;
    const warning = (file = PFX, line = 1) =>
        `2:${line} Found '${URI.file(file).fsPath}', but the file is tokenized, so its classes cannot be checked.`;
    const NOT_FOUND = "1:1 File 'translations/bbtranslator.bbj' could not be resolved. Searched: "
        + ['/work/translations/bbtranslator.bbj', PFX].map(file => URI.file(file).fsPath).join(', ');

    test.each([
        ['in PREFIX', PFX, []],
        ['in PREFIX, with a folder open', PFX, ['/work']],
        ['next to a loose file', '/work/translations/bbtranslator.bbj', []],
        ['in the folder, but not indexed', '/work/translations/bbtranslator.bbj', ['/work']],
    ])('%s: one warning on the USE and nothing that follows from it', async (_where, file, folders) => {
        const main = await openMain(PROGRAM, { [file]: TOKENIZED }, folders);
        expect(main.diagnostics()).toEqual([warning(file)]);
    });

    test('a tokenized file that is loaded as a workspace document gets the same warning', async () => {
        const main = await openMain(PROGRAM, {}, ['/work']);
        const file = '/work/translations/bbtranslator.bbj';
        main.setFile(file, TOKENIZED);
        await main.rebuild([file]);
        expect(main.loaded(file)).toBeDefined();
        expect(main.diagnostics()).toEqual([warning(file)]);
    });

    test('a missing file keeps its error, and readable source has no diagnostics', async () => {
        expect((await openMain(PROGRAM, {}, ['/work'])).diagnostics()).toContain(NOT_FOUND);
        expect((await openMain(PROGRAM, { [PFX]: SOURCE }, ['/work'])).diagnostics()).toEqual([]);
    });

    test('names that do not come from the tokenized file are still reported', async () => {
        const main = await openMain(`${PROGRAM.replace('class public Sub', `declare Unknown x!
x!.foo()
Nowhere.foo()
o! = new Own()
o!.notThere()
class public Own
  method public void own()
    #gone()
  methodend
classend
class public Sub`)}`, { [PFX]: TOKENIZED }, ['/work']);
        const names = main.remembered().map(message => message.match(/named '([^']+)'/)?.[1]).filter(name => name);
        expect(names).toEqual(expect.arrayContaining(['Unknown', 'foo', 'Nowhere', 'notThere', 'gone']));
        expect(names.filter(name => /translator|clearCache|inherited|getInstance/i.test(name!))).toEqual([]);
        expect(main.remembered()).toContain(warning().substring(warning().indexOf(' ') + 1));
    });

    test('classes of a missing file are still reported beside a tokenized one', async () => {
        const main = await openMain(`${USE}use ::missing.bbj::Missing\ndeclare Missing m!\nm!.foo()\n`, { [PFX]: TOKENIZED }, ['/work']);
        const linking = main.remembered().filter(message => message.startsWith('Could not resolve reference'));
        expect(linking.filter(message => message.includes("'Missing'"))).toHaveLength(2);
        expect(linking.filter(message => message.includes("'foo'"))).toHaveLength(1);
        expect(main.messages().some(message => message.startsWith("File 'missing.bbj' could not be resolved"))).toBe(true);
    });

    test('the inline form is covered, with or without a USE of the file', async () => {
        const inline = `declare ::translations/bbtranslator.bbj::BBTranslator t!
t! = new ::translations/bbtranslator.bbj::BBTranslator()
t!.clearCache()
`;
        const files = { [PFX]: TOKENIZED };
        expect((await openMain(inline, files, ['/work'])).diagnostics()).toEqual([warning()]);
        expect((await openMain(USE + inline, files, ['/work'])).diagnostics()).toEqual([warning()]);
    });

    test('a class that reaches the program through another file is covered', async () => {
        const main = await openMain('use ::Factory.bbj::Factory\nf! = new Factory()\nf!.create().clearCache()\nf!.nope()\n', {
            '/pfx/Factory.bbj': `${USE}class public Factory\n  method public BBTranslator create()\n    methodret null()\n  methodend\nclassend\n`,
            [PFX]: TOKENIZED,
        }, ['/work']);
        expect(main.messages()).toEqual([expect.stringContaining("'nope'")]);
    });

    test('at startup, a closed workspace file that reaches the class through another file is published without it', async () => {
        const text = 'use ::Factory.bbj::Factory\nf! = new Factory()\nf!.create().clearCache()\nf!.nope()\n';
        const fileSystem = new InMemoryFileSystemProvider({
            '/cfg/config.bbx': 'PREFIX "/pfx/"\n',
            '/work/a.bbj': text,
            '/pfx/Factory.bbj': `${USE}class public Factory\n  method public BBTranslator create()\n    methodret null()\n  methodend\nclassend\n`,
            [PFX]: TOKENIZED,
        });
        const uri = URI.file('/work/a.bbj');
        vi.spyOn(fileSystem, 'readDirectory').mockImplementation(async () => [{ isFile: true, isDirectory: false, uri }]);
        const { shared } = createBBjTestServices({ fileSystemProvider: () => fileSystem });
        const wsManager = shared.workspace.WorkspaceManager as BBjWorkspaceManager;
        vi.spyOn(wsManager, 'getResolvedConfigPath').mockReturnValue(
            { path: URI.file('/cfg/config.bbx').fsPath, source: 'setting', exists: true, problem: null });
        const folders = [{ uri: URI.file('/work').toString(), name: 'work' }];
        (wsManager as unknown as { folders: typeof folders }).folders = folders;
        let published: string[] = [];
        shared.workspace.DocumentBuilder.onDocumentPhase(DocumentState.Validated, document => {
            if (document.uri.toString() === uri.toString()) {
                published = (document.diagnostics ?? []).map(d => Diagnostic.getMessageString(d));
            }
        });
        await wsManager.initializeWorkspace(folders);
        expect(published).toEqual([expect.stringContaining("'nope'")]);
        expect(shared.workspace.LangiumDocuments.getDocument(uri)?.diagnostics).toHaveLength(1);
    });

    test('unchanged source without an extension does not check the program again on every build', async () => {
        const main = await openMain('declare ::tool::Tool t!\n', {
            '/cfg/config.bbx': 'PREFIX "/work/"\n', '/work/tool': 'class public Tool\nclassend\n'
        }, ['/work']);
        main.openInEditor();
        await main.rebuild();
        const before = main.checks();
        await main.rebuild();
        await main.rebuild();
        expect(main.checks() - before).toBe(2);
    });

    test('the inline form follows source that appears earlier in PREFIX', async () => {
        const main = await openMain('declare ::x.bbj::X t!\n', {
            '/cfg/config.bbx': 'PREFIX "/p1/" "/p2/"\n', '/p2/x.bbj': TOKENIZED
        }, ['/work']);
        expect(main.diagnostics()).toEqual([warning('/p2/x.bbj')]);
        main.setFile('/p1/x.bbj', 'class public X\nclassend\n');
        await main.rebuild();
        expect(main.messages().filter(message => message.includes('tokenized'))).toEqual([]);
        // The inline form loads no source, so the class itself stays unresolved, as without /p2
        expect(main.messages()).toContainEqual(expect.stringContaining("'::x.bbj::X'"));
        main.setFile('/p1/x.bbj', undefined);
        await main.rebuild();
        expect(main.diagnostics()).toEqual([warning('/p2/x.bbj')]);
    });

    test('only the first file that BBj finds counts', async () => {
        const local = '/work/translations/bbtranslator.bbj';
        const source = await openMain(PROGRAM, { [local]: SOURCE, [PFX]: TOKENIZED });
        expect(source.diagnostics()).toEqual([]);
        const tokenized = await openMain(PROGRAM, { [local]: TOKENIZED, [PFX]: SOURCE });
        expect(tokenized.diagnostics()).toEqual([warning(local)]);
        // The same when the source further down is loaded already
        const later = await openMain(PROGRAM, { [PFX]: SOURCE });
        later.setFile(local, TOKENIZED);
        await later.rebuild();
        expect(later.diagnostics()).toEqual([warning(local)]);
        // Source that is present but not indexed is not passed over either
        const unindexed = await openMain(PROGRAM, { [local]: SOURCE, [PFX]: TOKENIZED }, ['/work']);
        expect(unindexed.diagnostics()).toContain(NOT_FOUND);
    });

    test('the result follows the file when it is replaced, deleted or created', async () => {
        const main = await openMain(PROGRAM, { [PFX]: TOKENIZED }, ['/work']);
        const after = async (text: string | undefined) => {
            main.setFile(PFX, text);
            await main.rebuild();
            return main.diagnostics();
        };
        expect(await after(SOURCE)).toEqual([]);
        expect(await after(TOKENIZED)).toEqual([warning()]);
        expect(await after(undefined)).toContain(NOT_FOUND);
        expect(await after(TOKENIZED)).toEqual([warning()]);
    });

    test('a reported deletion updates the program without an edit', async () => {
        const main = await openMain(PROGRAM, { [PFX]: TOKENIZED }, ['/work']);
        main.setFile(PFX, undefined);
        await main.rebuild([], [PFX]);
        expect(main.diagnostics()).toContain(NOT_FOUND);
    });

    test('a changed PREFIX applies to the next check', async () => {
        const main = await openMain(PROGRAM, { [PFX]: TOKENIZED, '/other/translations/bbtranslator.bbj': SOURCE }, ['/work']);
        main.wsManager.getSettings()!.prefixes = ['/other/'];
        await main.rebuild();
        expect(main.diagnostics()).toEqual([]);
    });

    test('a tokenized file outside every root is not looked at', async () => {
        const main = await openMain('use ::../secret/T.bbj::T\n', { '/secret/T.bbj': TOKENIZED }, ['/work']);
        expect(main.diagnostics()).toEqual([expect.stringMatching(/^1:1 File '..\/secret\/T.bbj' could not be resolved/)]);
    });
});
