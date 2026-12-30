import { AstUtils, URI, type FileSystemNode, type FileSystemProvider } from 'langium';
import { parseHelper } from 'langium/test';
import { Diagnostic } from 'vscode-languageserver';
import { describe, expect, test, vi } from 'vitest';
import { createBBjTestServices } from './bbj-test-module.js';
import { BBjWorkspaceManager } from '../src/language/bbj-ws-manager.js';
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
    return {
        wsManager,
        messages: () => (doc.diagnostics ?? []).map(d => Diagnostic.getMessageString(d)),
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
