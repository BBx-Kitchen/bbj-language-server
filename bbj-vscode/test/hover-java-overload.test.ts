import { EmptyFileSystem, EmptyFileSystemProvider, FileSystemNode, LangiumDocument } from 'langium';
import { parseHelper } from 'langium/test';
import { URI } from 'vscode-uri';
import { beforeAll, describe, expect, test } from 'vitest';
import { JavadocProvider } from '../src/language/java-javadoc.js';
import { Model } from '../src/language/generated/ast.js';
import { createBBjTestServices } from './bbj-test-module.js';
import { initializeWorkspace } from './test-helper.js';

/**
 * Editor documentation item 6: hovering an overloaded Java method shows the overload the
 * call's arguments select, with that overload's javadoc. Hover used to show the linker's
 * pick (the first overload by name) and the first javadoc entry with that name.
 * Fixture: the fake com.test.SysGui in bbj-test-module.ts, whose (int, String) openWindow
 * overload is reflected first.
 */
const javadocJson = {
    name: 'com.test',
    classes: [
        {
            name: 'SysGui',
            fields: [],
            methods: [
                { name: 'openWindow', docu: 'Opens a window with a title and flags.', params: [{ name: 'p_title', type: 'String' }, { name: 'p_flags', type: 'String' }] },
                { name: 'openWindow', docu: 'Opens a window in a context.', params: [{ name: 'p_context', type: 'int' }, { name: 'p_title', type: 'String' }] },
                // Untyped entries (old-format javadoc): which entry is which overload is a guess.
                { name: 'showDialog', docu: 'Shows a dialog in a context.', params: [{ name: 'p_context' }, { name: 'p_title' }] },
                { name: 'showDialog', docu: 'Shows a dialog with flags.', params: [{ name: 'p_title' }, { name: 'p_flags' }] }
            ]
        }
    ]
};

class JavadocFileSystem extends EmptyFileSystemProvider {
    override async readFile(): Promise<string> {
        return JSON.stringify(javadocJson);
    }
    override async readDirectory(): Promise<FileSystemNode[]> {
        return [{ isFile: true, isDirectory: false, uri: URI.parse('file:///javadoc/com.test.json') }];
    }
}

describe('Hover on overloaded Java methods', () => {
    let hoverAt: (source: string, marker: string) => Promise<string | undefined>;

    beforeAll(async () => {
        const javadocProvider = new JavadocProvider();
        await javadocProvider.initialize([URI.parse('file:///javadoc')], new JavadocFileSystem());
        const services = createBBjTestServices(EmptyFileSystem, javadocProvider);
        await initializeWorkspace(services.shared);
        const parse = parseHelper<Model>(services.BBj);
        hoverAt = async (source: string, marker: string) => {
            const document: LangiumDocument<Model> = await parse(source);
            const offset = source.indexOf(marker) + marker.length;
            const hover = await services.BBj.lsp.HoverProvider!.getHoverContent(document, {
                textDocument: { uri: document.uri.toString() },
                position: document.textDocument.positionAt(offset)
            });
            // The Java signature is markdown-escaped (`\(`); compare the text without escapes.
            return (hover?.contents as { value: string } | undefined)?.value.replace(/\\/g, '');
        };
    });

    const program = (call: string) => `
use com.test.SysGui
declare SysGui sg!
w! = sg!.${call}
`;

    test('the overload the arguments select is shown with its own javadoc', async () => {
        const value = await hoverAt(program('openWindow("test", "flags")'), 'sg!.open');
        expect(value).toContain('openWindow(String p_title, String p_flags)');
        expect(value).toContain('Opens a window with a title and flags.');
        expect(value).not.toContain('in a context');
    });

    test('the first-reflected overload still gets its own javadoc, not the first entry by name', async () => {
        const value = await hoverAt(program('openWindow(1, "test")'), 'sg!.open');
        expect(value).toContain('openWindow(int p_context, String p_title)');
        expect(value).toContain('Opens a window in a context.');
    });

    test('ambiguous untyped javadoc entries show no javadoc text instead of a guessed one', async () => {
        const value = await hoverAt(program('showDialog("test", "flags")'), 'sg!.show');
        expect(value).toContain('showDialog(');
        expect(value).not.toContain('Shows a dialog');
    });
});
