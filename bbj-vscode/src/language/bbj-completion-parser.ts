import { EOF, type TokenType } from 'chevrotain';
import { type GrammarAST, LangiumCompletionParser } from 'langium';

/**
 * Finds where in the grammar the cursor of a completion request is. The parsed text ends at the
 * cursor, so nothing after it helps the parser to choose between alternatives.
 *
 * That matters after a comma: in `max(1, |` it can start the next argument or the `,ERR=` option,
 * and without a following token the parser always took the option, so only `ERR` was offered. A
 * comma that ends the text is therefore not recorded as parsed. Langium passes it on as a leftover
 * token, and its search for the next features follows every alternative that accepts it.
 */
export class BBjCompletionParser extends LangiumCompletionParser {

    override consume(idx: number, tokenType: TokenType, feature: GrammarAST.AbstractElement): void {
        if (!this.isRecording() && tokenType.name === ',' && this.isLastToken(this.currIdx + 1)) {
            this.wrapper.wrapConsume(idx, tokenType);
            return;
        }
        super.consume(idx, tokenType, feature);
    }

    /** Chevrotain appends end-of-file tokens to its input, so the length alone does not tell. */
    private isLastToken(index: number): boolean {
        const next = this.wrapper.input[index + 1];
        return next === undefined || next.tokenType === EOF;
    }
}
