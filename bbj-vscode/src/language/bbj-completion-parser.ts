import { EOF, type TokenType } from 'chevrotain';
import { type CompletionParserResult, type GrammarAST, LangiumCompletionParser } from 'langium';

/** Thrown to leave the parser at the comma a text ends on; never leaves {@link BBjCompletionParser}. */
const STOP_AT_LAST_COMMA = new Error('The text ends on a comma');

/**
 * Finds where in the grammar the cursor of a completion request is. The parsed text ends at the
 * cursor, so nothing after it helps the parser to choose between alternatives.
 *
 * That matters after a comma: in `max(1, |` it can start the next argument or the `,ERR=` option,
 * and without a following token the parser always took the option, so only `ERR` was offered. A
 * comma that ends the text is therefore not recorded as parsed. Langium passes it on as a leftover
 * token, and its search for the next features follows every alternative that accepts it.
 *
 * The parser also stops there. Going on could not change the result, but choosing an alternative
 * for the next item with no token left to look at took over a second for INPUT and READ.
 */
export class BBjCompletionParser extends LangiumCompletionParser {

    override parse(input: string): CompletionParserResult {
        try {
            return super.parse(input);
        } catch (error) {
            if (error !== STOP_AT_LAST_COMMA) {
                throw error;
            }
            this.unorderedGroups.clear();
            // Langium keeps these private; this is the result its own parse() returns.
            return {
                tokens: this['tokens'],
                elementStack: [...this['lastElementStack']],
                tokenIndex: this['nextTokenIndex']
            };
        }
    }

    override consume(idx: number, tokenType: TokenType, feature: GrammarAST.AbstractElement): void {
        if (!this.isRecording() && tokenType.name === ',' && this.isAtLastComma()) {
            throw STOP_AT_LAST_COMMA;
        }
        super.consume(idx, tokenType, feature);
    }

    /** Chevrotain appends end-of-file tokens to its input, so the length alone does not tell. */
    private isAtLastComma(): boolean {
        const next = this.wrapper.input[this.currIdx + 1];
        const afterNext = this.wrapper.input[this.currIdx + 2];
        return next?.tokenType.name === ',' && (afterNext === undefined || afterNext.tokenType === EOF);
    }
}
