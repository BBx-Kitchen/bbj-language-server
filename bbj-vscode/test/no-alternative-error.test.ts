import { EmptyFileSystem } from 'langium';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBBjTestServices } from './bbj-test-module.js';

const { parser } = createBBjTestServices(EmptyFileSystem).BBj;

type RecordedError = { name: string, message: string };

function documentErrors(text: string): RecordedError[] {
    return parser.LangiumParser.parse(text).parserErrors;
}

/** The completion parser does not return its errors; they stay on Chevrotain's parser inside it. */
function completionErrors(text: string): RecordedError[] {
    parser.CompletionParser.parse(text);
    return (parser.CompletionParser as unknown as { wrapper: { errors: RecordedError[] } }).wrapper.errors;
}

describe('error when no alternative of the grammar fits', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    // Chevrotain calls the message provider only after it has worked out all expected token
    // sequences, which takes over a second. A failure here after a Chevrotain update means that
    // the override in bbj-no-alternative-error.ts is no longer used.
    test.each([
        ['document parser', 'print (', documentErrors],
        ['document parser', '# = 1', documentErrors],
        ['completion parser', 'print (', completionErrors],
        // For Ctrl+Space after `#ti` Langium parses the text without the name typed so far.
        ['completion parser', '#', completionErrors],
    ])('%s does not work out the expected tokens for `%s`', (_parser, text, errorsOf) => {
        const buildMessage = vi.spyOn(parser.ParserErrorMessageProvider, 'buildNoViableAltMessage');
        expect(errorsOf(text).map(error => error.name)).toContain('NoViableAltException');
        expect(buildMessage).not.toHaveBeenCalled();
    });

    test.each([
        ['an incomplete statement', 'print (', 'Incomplete or invalid syntax at `(`.'],
        ['the end of the file', 'print #', 'Incomplete or invalid syntax at end of file.'],
        ['a missing closing parenthesis', 'x = max(1\nprint 1', 'Expecting `)` but found `print`.'],
        ['a missing closing parenthesis at the end', 'x = max(1', 'Expecting `)` but found end of file.'],
        ['a token that includes its line break', 'switch (rem note\nprint 1', 'Expecting `)` but found `rem note`.'],
    ])('the message names the place: %s', (_name, text, message) => {
        expect(documentErrors(text)[0].message).toBe(message);
    });

    test('the error keeps its position and the parser goes on after it', () => {
        const { parserErrors, value } = parser.LangiumParser.parse('x = max(1\nprint 1\ny = 2\n');
        expect(parserErrors).toHaveLength(1);
        expect(parserErrors[0].token).toMatchObject({ image: 'print', startLine: 2, startColumn: 1 });
        expect(parserErrors[0]).toHaveProperty('previousToken.image', '1');
        expect(value).toHaveProperty('statements.length', 3);
    });
});
