import { DEFAULT_TOKENIZE_OPTIONS, DefaultLexer, LexerResult, TokenizeOptions } from "langium";

/** A comma with nothing after it but spaces and the start of a `:` continuation line. */
const ENDS_ON_COMMA = /,(?:[ \t]|\r?\n:)*$/;

export class BbjLexer extends DefaultLexer {

    override tokenize(text: string, options: TokenizeOptions = DEFAULT_TOKENIZE_OPTIONS): LexerResult {
        const result = super.tokenize(this.prepareLineSplitter(text), options);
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

    protected prepareLineSplitter(text: string): string {
        const windowsEol = text.includes('\r\n');
        // Split into (line, delimiter) pairs so each line's own original EOL can be re-emitted
        // below instead of a single globally-detected one — using one global EOL for every line
        // corrupts every downstream token offset on mixed CRLF/LF input (P61-D2-006).
        // Deliberately does NOT split on a bare `\r`: the prior splitter (/\r?\n/g) left a lone
        // `\r` embedded inside its line, and widening that here would change what the
        // colon-continuation loop below sees as a line boundary — beyond this fix's CRLF/LF
        // scope (P67-WR-04).
        const parts = text.split(/(\r\n|\n)/);
        const lines: string[] = [];
        const delimiters: string[] = [];
        for (let i = 0; i < parts.length; i += 2) {
            lines.push(parts[i]);
            if (i + 1 < parts.length) {
                delimiters.push(parts[i + 1]);
            }
        }
        for (let i = 0; i < lines.length - 1; i++) {
            const start = i + 1;
            let lineIndex = start;
            let nextLine = lines[lineIndex];
            let end = 0;
            while (nextLine && nextLine.charAt(0) === ':') {
                end = lineIndex;
                nextLine = lines[++lineIndex];
            }
            if (end > 0) {
                let line = lines[i];
                const lineAmount = end - start + 1;
                const replaceLines = new Array<string>(lineAmount).fill('');
                const splitLines = lines.splice(start, lineAmount, ...replaceLines).map(e => e.substring(1));
                const padding = ' '.repeat(splitLines.length);
                line = [line, ...splitLines, padding].join('');
                lines[i] = line;
                i = end;
            }
        }
        // The last element has no captured delimiter (it's either the true final line with no
        // trailing terminator, or the empty tail after a genuine trailing terminator); fall back
        // to the single detected EOL there, matching this function's prior behavior exactly.
        const eol = windowsEol ? '\r\n' : '\n';
        return lines.map((line, i) => line + (delimiters[i] ?? eol)).join('');
    }

}
