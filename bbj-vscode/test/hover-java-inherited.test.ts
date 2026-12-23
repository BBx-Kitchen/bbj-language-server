import { EmptyFileSystem, EmptyFileSystemProvider, FileSystemNode, LangiumDocument } from 'langium';
import { parseHelper } from 'langium/test';
import { URI } from 'vscode-uri';
import { beforeAll, describe, expect, test } from 'vitest';
import { JavadocProvider } from '../src/language/java-javadoc.js';
import { Model } from '../src/language/generated/ast.js';
import { createBBjTestServices } from './bbj-test-module.js';
import { initializeWorkspace } from './test-helper.js';

/**
 * Bug 35686 (Stephan, 2026-12-23): public methods a class inherits from its base classes must
 * show their javadoc. The interop service lists inherited public methods on the subclass
 * (Class.getMethods()), and the javadoc lookup uses the class the member belongs to, so the
 * javadoc files list inherited methods on each subclass with the base class's text; the
 * generator in tools/javadoc-json does that (BBjButton lists BBjControl's methods).
 * Fields the same way (BBjThinClient.USER_PROPERTIES_COOKIES; the generator writes them since
 * the fields were found missing, 2026-12-23).
 * Fixture: com.test.Control and com.test.Button in bbj-test-module.ts.
 */
const javadocJson = {
    name: 'com.test',
    classes: [
        {
            name: 'Control',
            fields: [{ name: 'MODE_TEXT', docu: 'Shows the text only.' }],
            methods: [
                { name: 'isDestroyed', docu: 'Returns whether the control has been destroyed.', params: [] },
                { name: 'setText', docu: 'Sets the text of the control.', params: [{ name: 'p_text', type: 'String' }] }
            ]
        },
        {
            name: 'Button',
            // inherited from Control, as the generator writes it
            fields: [{ name: 'MODE_TEXT', docu: 'Shows the text only.' }],
            methods: [
                { name: 'click', docu: 'Clicks the button.', params: [] },
                // inherited from Control, as the generator writes them
                { name: 'isDestroyed', docu: 'Returns whether the control has been destroyed.', params: [] },
                { name: 'setText', docu: 'Sets the text of the control.', params: [{ name: 'p_text', type: 'String' }] }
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

describe('Hover on Java methods inherited from a base class', () => {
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
            return (hover?.contents as { value: string } | undefined)?.value.replace(/\\/g, '');
        };
    });

    test('a method the Java class declares itself', async () => {
        const value = await hoverAt(`
use com.test.Button
declare Button b!
b!.click()
`, 'b!.cl');
        expect(value).toContain('click()');
        expect(value).toContain('Clicks the button.');
    });

    test('a public method inherited from the base class shows the base class text', async () => {
        const value = await hoverAt(`
use com.test.Button
declare Button b!
x = b!.isDestroyed()
`, 'b!.isD');
        expect(value).toContain('isDestroyed()');
        expect(value).toContain('Returns whether the control has been destroyed.');
    });

    test('an inherited method with a parameter', async () => {
        const value = await hoverAt(`
use com.test.Button
declare Button b!
b!.setText("OK")
`, 'b!.setT');
        expect(value).toContain('setText(String p_text)');
        expect(value).toContain('Sets the text of the control.');
    });

    test('a BBj class that extends the Java class: inherited methods on an instance', async () => {
        const value = await hoverAt(`
class public OkButton extends com.test.Button
classend
declare OkButton ok!
ok! = new OkButton()
x = ok!.isDestroyed()
`, 'ok!.isD');
        expect(value).toContain('isDestroyed()');
        expect(value).toContain('Returns whether the control has been destroyed.');
    });

    test('a BBj class that extends the Java class: inherited method called inside the class', async () => {
        const value = await hoverAt(`
class public OkButton extends com.test.Button
    method public void press()
        #setText("pressed")
    methodend
classend
`, '#setT');
        expect(value).toContain('setText(String p_text)');
        expect(value).toContain('Sets the text of the control.');
    });

    test('a Java field shows its javadoc, also inherited by the subclass', async () => {
        const own = await hoverAt(`
use com.test.Control
declare Control c!
x = c!.MODE_TEXT
`, 'c!.MODE');
        expect(own).toContain('Shows the text only.');
        const inherited = await hoverAt(`
use com.test.Button
declare Button b!
x = b!.MODE_TEXT
`, 'b!.MODE');
        expect(inherited).toContain('Shows the text only.');
    });
});
