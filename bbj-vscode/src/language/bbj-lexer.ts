import { DEFAULT_TOKENIZE_OPTIONS, DefaultLexer, LexerResult, TextDocument, TokenizeOptions } from "langium";

/** A comma with nothing after it but spaces and the start of a `:` continuation line. */
const ENDS_ON_COMMA = /,(?:[ \t]|\r?\n:)*$/;

export class BbjLexer extends DefaultLexer {

    override tokenize(text: string, options: TokenizeOptions = DEFAULT_TOKENIZE_OPTIONS): LexerResult {
        const joined = this.joinLines(text);
        const result = super.tokenize(joined.text, options);
        if (joined.joints.length > 0) {
            this.restorePositions(result, text, joined.joints);
        }
        if (options.mode === 'partial' && ENDS_ON_COMMA.test(text)) {
            this.separatorInsteadOfTrailingComma(result);
        }
        return result;
    }

    /**
     * A partial text is the code up to the cursor of a completion request, so its end is not the
     * end of a line: the comma in `max(1, |` separates two arguments. The line break added by
     * {@link prepareLineSplitter} makes it an ENDLINE_PRINT_COMMA, the comma that ends a PRINT or
     * INPUT item list, which no argument list accepts, and completion then found nothing.
     */
    protected separatorInsteadOfTrailingComma(result: LexerResult): void {
        const last = result.tokens.at(-1);
        const separator = this.tokenTypes[','];
        if (separator?.tokenTypeIdx !== undefined && last?.tokenType.name === 'ENDLINE_PRINT_COMMA') {
            last.tokenType = separator;
            last.tokenTypeIdx = separator.tokenTypeIdx;
        }
    }

    /** The text to lex: every `:` continuation line is joined to the line before it. */
    protected prepareLineSplitter(text: string): string {
        return this.joinLines(text).text;
    }

    /**
     * Joins the `:` continuation lines, so that a name or string split over two lines is one token.
     * Only the line break and the `:` are left out; {@link restorePositions} accounts for them.
     *
     * A line ends at CRLF or LF, never at a lone `\r` (P67-WR-04), and every line keeps its own
     * line break, so mixed files keep their offsets (P61-D2-006). One line break is added at the
     * end, because several tokens need one after them.
     */
    private joinLines(text: string): JoinedText {
        const joints: Joint[] = [];
        let joined = '';
        let copied = 0;
        for (const match of text.matchAll(/\r?\n:/g)) {
            joined += text.substring(copied, match.index);
            copied = match.index + match[0].length;
            joints.push({ joined: joined.length, original: copied });
        }
        joined += text.substring(copied) + (text.includes('\r\n') ? '\r\n' : '\n');
        return { text: joined, joints };
    }

    /** Gives tokens and errors found in the joined text their position in the original text. */
    private restorePositions(result: LexerResult, text: string, joints: Joint[]): void {
        const document = TextDocument.create('', '', 0, text);
        const toOriginal = (offset: number): number => {
            // The last joint at or before the offset
            let low = 0;
            let high = joints.length;
            while (low < high) {
                const middle = (low + high) >>> 1;
                if (joints[middle].joined <= offset) {
                    low = middle + 1;
                } else {
                    high = middle;
                }
            }
            const joint = joints[low - 1];
            return joint ? joint.original + offset - joint.joined : offset;
        };
        for (const token of [...result.tokens, ...result.hidden]) {
            // endOffset is the last character of the token. It is converted by itself, as a token
            // can start on one line and end on the next.
            const endOffset = token.endOffset ?? token.startOffset + token.image.length - 1;
            if (endOffset < joints[0].joined) {
                continue;
            }
            token.startOffset = toOriginal(token.startOffset);
            token.endOffset = toOriginal(endOffset);
            const start = document.positionAt(token.startOffset);
            const end = document.positionAt(token.endOffset);
            token.startLine = start.line + 1;
            token.startColumn = start.character + 1;
            token.endLine = end.line + 1;
            token.endColumn = end.character + 1;
        }
        for (const error of result.errors) {
            const end = toOriginal(error.offset + error.length - 1) + 1;
            error.offset = toOriginal(error.offset);
            error.length = end - error.offset;
            const start = document.positionAt(error.offset);
            error.line = start.line + 1;
            error.column = start.character + 1;
            error.message = this.errorMessageProvider.buildUnexpectedCharactersMessage(
                text, error.offset, error.length, error.line, error.column);
        }
    }

}

/** Where the text after a `:` starts, in the joined and in the original text. */
type Joint = { joined: number, original: number };

type JoinedText = { text: string, joints: Joint[] };
