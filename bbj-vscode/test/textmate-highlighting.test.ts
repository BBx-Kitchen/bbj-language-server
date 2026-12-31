import { readFileSync } from 'fs';
import { beforeAll, describe, expect, test } from 'vitest';
import * as oniguruma from 'vscode-oniguruma';
import { INITIAL, IGrammar, Registry, StateStack, parseRawGrammar } from 'vscode-textmate';

/**
 * Real TextMate tokenization test for the BBj grammar. Regression for #107: a BBj
 * multiline string (opening quote is the last char on the line, continuation lines
 * begin with `:`) must stay in the string scope across all physical lines, instead of
 * dropping the string scope after the opening quote.
 */

const STRING_SCOPE = 'string.quoted.double.bbj';

let grammar: IGrammar;

beforeAll(async () => {
    await oniguruma.loadWASM(readFileSync('node_modules/vscode-oniguruma/release/onig.wasm'));
    const registry = new Registry({
        onigLib: Promise.resolve({
            createOnigScanner: (patterns: string[]) => new oniguruma.OnigScanner(patterns),
            createOnigString: (s: string) => new oniguruma.OnigString(s),
        }),
        loadGrammar: async (scopeName: string) => {
            if (scopeName === 'source.bbj') {
                const content = readFileSync('syntaxes/bbj.tmLanguage.json', 'utf8');
                return parseRawGrammar(content, 'bbj.tmLanguage.json');
            }
            return null;
        },
    });
    const loaded = await registry.loadGrammar('source.bbj');
    if (!loaded) throw new Error('failed to load source.bbj grammar');
    grammar = loaded;
});

/** Tokenize multiple lines, carrying grammar state across line breaks (as an editor does). */
function tokenizeLines(lines: string[]): Array<Array<{ text: string; scopes: string[] }>> {
    let ruleStack: StateStack = INITIAL;
    return lines.map(line => {
        const result = grammar.tokenizeLine(line, ruleStack);
        ruleStack = result.ruleStack;
        return result.tokens.map(t => ({ text: line.substring(t.startIndex, t.endIndex), scopes: t.scopes }));
    });
}

describe('TextMate highlighting (#107)', () => {
    test('a `:`-continued multiline string stays in string scope across lines', () => {
        // From the issue. Inner quotes are single quotes: inside a BBj "double" string a
        // bare " would close it (""" escapes), so the real example uses '...'.
        const lines = [
            'pos! = inputD!.executeScript("',
            ': (async () => {',
            ":  await customElements.whenDefined('bbj-inputd');",
            ':  return (await component.getPart(\'input\')).selectionStart',
            ':", BBjAPI.TRUE)',
        ];
        const perLine = tokenizeLines(lines);

        // Opening line: the trailing `"` opens the string.
        expect(perLine[0].some(t => t.scopes.includes(STRING_SCOPE)), 'opening quote starts a string').toBe(true);

        // Continuation lines (1..3) must be entirely inside the string scope.
        for (let i = 1; i <= 3; i++) {
            const allString = perLine[i].every(t => t.scopes.includes(STRING_SCOPE));
            expect(allString, `line ${i} ("${lines[i]}") should be fully inside the string`).toBe(true);
        }

        // Final line: the closing `"` ends the string; the code after it (BBjAPI, TRUE)
        // must NOT be string-scoped.
        const lastLine = perLine[4];
        const apiToken = lastLine.find(t => t.text.includes('BBjAPI'));
        expect(apiToken, 'BBjAPI token present on the closing line').toBeDefined();
        expect(apiToken!.scopes.includes(STRING_SCOPE), 'code after the closing quote is not string-scoped').toBe(false);
    });

    test('a normal single-line string still terminates at its closing quote', () => {
        const [tokens] = tokenizeLines(['x$ = "hello" + y$']);
        const yToken = tokens.find(t => t.text.includes('y$'));
        expect(yToken, 'y$ token present').toBeDefined();
        expect(yToken!.scopes.includes(STRING_SCOPE), 'text after the closed string is not string-scoped').toBe(false);
    });

    // P62-D2-007: string content must carry only the string scope, never
    // constant.character.escape.bbj — BBj has no character-escape syntax inside strings.
    test('P62-D2-007 — string content carries no character-escape scope', () => {
        const [tokens] = tokenizeLines(['x$ = "hello" + y$']);
        // Every token whose text is (part of) the string's inner content "hello" — excludes the
        // quote delimiters (separate begin/end punctuation tokens) and the surrounding code.
        const contentTokens = tokens.filter(t => t.text.length > 0 && 'hello'.includes(t.text));
        expect(contentTokens.length, 'at least one content token found inside the string').toBeGreaterThan(0);
        for (const t of contentTokens) {
            expect(t.scopes.includes(STRING_SCOPE), `"${t.text}" carries the string scope`).toBe(true);
            expect(t.scopes.includes('constant.character.escape.bbj'), `"${t.text}" must not carry the escape scope`).toBe(false);
        }
    });

    // P62-D2-008: a bare REM at end of line (no trailing space/tab) is still a comment.
    test('P62-D2-008 — a bare REM at end of line is recognised as a comment', () => {
        const [tokens] = tokenizeLines(['REM']);
        const remToken = tokens.find(t => t.text === 'REM');
        expect(remToken, 'REM token present').toBeDefined();
        expect(remToken!.scopes.some(s => s.startsWith('comment.line.bbj')), 'bare REM is comment-scoped').toBe(true);
    });

    test('P62-D2-008 — REM followed by text still scopes as a comment as before', () => {
        const [tokens] = tokenizeLines(['REM this is a comment']);
        const remToken = tokens.find(t => t.text.startsWith('REM'));
        expect(remToken, 'REM token present').toBeDefined();
        expect(remToken!.scopes.some(s => s.startsWith('comment.line.bbj')), 'REM with text is comment-scoped').toBe(true);
    });

    // P62-D2-009: IOL=/LEN= immediately followed by a value must scope as a keyword — the
    // realistic, overwhelmingly common form in real BBj code.
    test('P62-D2-009 — IOL= and LEN= with a value attached are scoped as keywords', () => {
        const [tokens] = tokenizeLines(['OPEN(1)"file",IOL=5']);
        const iolToken = tokens.find(t => t.text === 'IOL=');
        expect(iolToken, 'IOL= token present').toBeDefined();
        expect(iolToken!.scopes.includes('keyword.control.bbj'), 'IOL= scoped as keyword').toBe(true);

        const [tokens2] = tokenizeLines(['x=LEN=10']);
        const lenToken = tokens2.find(t => t.text === 'LEN=');
        expect(lenToken, 'LEN= token present').toBeDefined();
        expect(lenToken!.scopes.includes('keyword.control.bbj'), 'LEN= scoped as keyword').toBe(true);
    });

    // #730: keyword.control.bbj must list the keywords from bbj.langium, and must not list
    // function names (DIR, ISZ, TBL) that the grammar does not treat as keywords.
    describe('keyword.control.bbj stays in sync with bbj.langium (#730)', () => {
        const KEYWORD_SCOPE = 'keyword.control.bbj';
        const MISSING_KEYWORDS = [
            'BACKGROUND', 'CAST', 'CHANOPT', 'CLEARP', 'CLIPCLEAR', 'CLIPFROMFILE', 'CLIPLOCK', 'CLIPTOFILE',
            'CLIPUNLOCK', 'DATA', 'DELETE', 'DENUM', 'DOM', 'DREAD', 'DUMP', 'ENDTRACE', 'FILE', 'FILEOPT',
            'FLOATINGPOINT', 'FNEND', 'FROM', 'FULLTEXT', 'INDEXED', 'INPUTE', 'INPUTN', 'IOLIST', 'LCHECKIN',
            'LIMIT', 'LOAD', 'LOCK', 'ON', 'PREFIX', 'REMOVE', 'RESCLOSE', 'RESET', 'RESTORE', 'RETRY', 'SAVE',
            'SAVEP', 'SELECT', 'SERIAL', 'SETDAY', 'SETDRIVE', 'SETTERM', 'SETTIME', 'SETTRACE', 'SORT', 'SORTBY',
            'SQLCOMMIT', 'SQLROLLBACK', 'START', 'TABLE', 'UNLOCK', 'UPDATELIC', 'VOID', 'WHERE', 'XCALL', 'XFILE',
        ];

        for (const kw of MISSING_KEYWORDS) {
            test(`${kw} is scoped as a keyword`, () => {
                const [tokens] = tokenizeLines([`${kw} x`]);
                const keywordTexts = tokens.filter(t => t.scopes.includes(KEYWORD_SCOPE)).map(t => t.text.toUpperCase());
                expect(keywordTexts.includes(kw), `${kw} scoped as keyword`).toBe(true);
            });
        }

        for (const fn of ['DIR', 'ISZ', 'TBL']) {
            test(`${fn} is not scoped as a keyword`, () => {
                const [tokens] = tokenizeLines([`x$ = ${fn}("")`]);
                // Unmatched code is grouped into larger tokens, so check that no keyword-scoped token covers the name.
                const keywordTexts = tokens.filter(t => t.scopes.includes(KEYWORD_SCOPE)).map(t => t.text.toUpperCase());
                expect(keywordTexts.some(text => text.includes(fn)), `${fn} scoped as keyword`).toBe(false);
            });
        }
    });
});
