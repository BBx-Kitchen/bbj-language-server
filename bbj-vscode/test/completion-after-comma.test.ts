import { EmptyFileSystem } from 'langium';
import { parseHelper } from 'langium/test';
import { CompletionTriggerKind } from 'vscode-languageserver';
import { describe, expect, test } from 'vitest';
import { createBBjTestServices } from './bbj-test-module.js';
import { Model } from '../src/language/generated/ast.js';

const bbjServices = createBBjTestServices(EmptyFileSystem).BBj;

const PROLOGUE = [
    'class public Customer',
    '    method public Customer(BBjString id$, BBjNumber percent)',
    '    methodend',
    '    method public void pay(BBjNumber a, BBjNumber b)',
    '    methodend',
    'classend',
    'name$ = "C"',
    'discount = 5',
    'dim list[5,5]',
    'declare Customer c!',
    ''
].join('\n');

let counter = 0;

/** The labels offered on Ctrl+Space at the `<|>` marker in `line`, with code before and after it. */
async function labelsAt(line: string): Promise<string[]> {
    const text = `${PROLOGUE}${line}\nprint 2\n`;
    const offset = text.indexOf('<|>');
    const doc = await parseHelper<Model>(bbjServices)(
        text.replace('<|>', ''), { documentUri: `file:///after-comma-${counter++}.bbj` });
    const list = await bbjServices.lsp.CompletionProvider!.getCompletion(doc, {
        textDocument: { uri: doc.textDocument.uri },
        position: doc.textDocument.positionAt(offset),
        context: { triggerKind: CompletionTriggerKind.Invoked }
    });
    return (list?.items ?? []).map(item => item.label);
}

describe('completion after a comma', () => {
    test.each([
        ['constructor, second argument', 'c! = new Customer(name$, di<|>)'],
        ['constructor, second argument, nothing typed', 'c! = new Customer(name$, <|>)'],
        ['constructor, no space after the comma', 'c! = new Customer(name$,di<|>)'],
        ['constructor, call not closed', 'c! = new Customer(name$, di<|>'],
        ['method, second argument', 'c!.pay(1, di<|>)'],
        ['method, second argument, nothing typed', 'c!.pay(1, <|>)'],
        ['function, second argument', 'x = max(1, di<|>)'],
        ['function, third argument', 'x = max(1, 2, di<|>)'],
        ['function, inner call', 'x = max(1, max(2, di<|>))'],
        ['array index', 'x = list[1, di<|>]'],
        ['start of a continuation line, nothing typed', 'x = max(1,\n:<|>)'],
        ['OPEN, after the channel', 'open (1, di<|>)'],
        ['PRINT, second item', 'print 1, di<|>'],
        ['PRINT, second item, nothing typed', 'print 1, <|>'],
        ['PRINT to a channel, second item', 'print (1)name$, di<|>'],
        ['INPUT, second item', 'input name$, di<|>'],
    ])('%s offers variables', async (_name, line) => {
        expect(await labelsAt(line)).toContain('discount');
    });

    test('a string variable is offered as second constructor argument', async () => {
        expect(await labelsAt('c! = new Customer(name$, na<|>)')).toContain('name$');
    });

    test('the ERR option of a call is still offered', async () => {
        expect((await labelsAt('x = max(1, <|>)')).map(label => label.toUpperCase())).toContain('ERR');
    });

    test('a statement is offered on the line after the trailing comma of PRINT', async () => {
        expect((await labelsAt('print 1,\npri<|>')).map(label => label.toUpperCase())).toContain('PRINT');
    });
});

describe('the comma a text ends on', () => {
    const lastToken = (text: string, mode?: 'full' | 'partial') =>
        bbjServices.parser.Lexer.tokenize(text, mode && { mode }).tokens.at(-1)?.tokenType.name;

    test.each(['print 1,', 'print 1, ', 'print 1,\n:', 'print 1,\r\n: '])('is a separator in partial mode: %j', text => {
        expect(lastToken(text, 'partial')).toBe(',');
    });

    test.each(['print 1,\n', 'print 1, \r\n', 'print 1,;'])('ends the line in partial mode when something ends the item list: %j', text => {
        const names = bbjServices.parser.Lexer.tokenize(text, { mode: 'partial' }).tokens.map(t => t.tokenType.name);
        expect(names).toContain('ENDLINE_PRINT_COMMA');
    });

    test('ends the line in full mode', () => {
        expect(lastToken('print 1,')).toBe('ENDLINE_PRINT_COMMA');
        expect(lastToken('print 1,', 'full')).toBe('ENDLINE_PRINT_COMMA');
    });
});

describe('the completion parser at the comma a text ends on', () => {
    const parser = bbjServices.parser.CompletionParser;

    // Choosing the next item with no token left took over a second for INPUT and READ.
    test.each(['input name$,', 'read a,', 'print 1,', 'x = max(1,'])('stops there and leaves it over: %j', text => {
        const result = parser.parse(text);
        expect(result.tokens.slice(result.tokenIndex).map(t => t.tokenType.name)).toEqual([',']);
        expect(parser.currIdx).toBe(result.tokens.length - 2);
    });

    test('parses the next text from the start again', () => {
        const expected = parser.parse('a = 1').elementStack;
        parser.parse('input name$,');
        const result = parser.parse('a = 1');
        expect(result.tokenIndex).toBe(result.tokens.length);
        expect(result.elementStack).toEqual(expected);
    });
});
