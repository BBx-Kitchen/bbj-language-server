import { EmptyFileSystem } from 'langium';
import { parseHelper } from 'langium/test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { describe, expect, test } from 'vitest';
import { Model } from '../src/language/generated/ast.js';
import { createBBjTestServices } from './bbj-test-module.js';

const services = createBBjTestServices(EmptyFileSystem).BBj;

describe.each([['LF', '\n'], ['CRLF', '\r\n']])('token positions, %s', (_name, eol) => {
    test.each([
        'print', 'PRINT  ', '?', 'write', 'print;', 'print ; rem x', 'print\n\n  ', 'print 1,', 'print 1, ', 'print *', 'print (1)',
        'delete', 'save', 'enter', 'read', 'input  ', 'extract', 'find', 'read\n\n', 'read;', 'start', 'fnend', 'for i=1 to 2\nnext',
        'for i=1 to 2\nnext i', 'methodret', 'release', 'release 1', 'exit', 'exit 1', 'restore', 'table 00ff', 'rem x', 'rem', 'rem x\n\n',
        'x$="a\nb"', '/@@ a\nb @/'
    ])('every token after `%s` has the line and column of its offset', (code) => {
        const text = `a=1\n${code}\nlongname=1\nprint longname\n`.replaceAll('\n', eol);
        const document = TextDocument.create('', '', 0, text);
        for (const token of services.parser.Lexer.tokenize(text).tokens) {
            expect(text.substring(token.startOffset, token.endOffset! + 1)).toBe(token.image);
            expect({ image: token.image, line: token.startLine! - 1, character: token.startColumn! - 1 })
                .toEqual({ image: token.image, ...document.positionAt(token.startOffset) });
        }
    });

    test.each(['print', '?', 'write', 'print\n'])('rename is right after a bare `%s`', async (code) => {
        const text = `a=1\n${code}\nlongname=1\nprint longname\n`.replaceAll('\n', eol);
        const doc = await parseHelper<Model>(services)(text);
        const edit = await services.lsp.RenameProvider!.rename(doc, {
            textDocument: { uri: doc.textDocument.uri },
            position: doc.textDocument.positionAt(text.indexOf('longname')),
            newName: 'NEW'
        });
        expect(TextDocument.applyEdits(doc.textDocument, edit?.changes?.[doc.textDocument.uri] ?? []))
            .toBe(text.replaceAll('longname', 'NEW'));
    });
});
