import { type IToken, NoViableAltException } from 'chevrotain';
import type { LangiumCompletionParser, LangiumParser } from 'langium';

/** The members of Chevrotain's parser used here; its published types leave out all but `LA`. */
type ChevrotainErrorInternals = {
    raiseNoAltException(occurrence: number, expected: string | undefined): never;
    SAVE_ERROR(error: NoViableAltException): NoViableAltException;
    LA(howMuch: number): IToken;
    getCurrRuleFullName(): string;
};

/**
 * Makes the parser report "no alternative fits here" without listing what would have fitted.
 *
 * Chevrotain works out every possible sequence of three tokens for that list. At the start of a
 * BBj statement this took over a second for each error, blocking the server on every key typed,
 * and gave a message of 175,000 characters. The error message provider cannot prevent it, as it
 * is called with the finished list, and a smaller `maxLookahead` also changes how Chevrotain
 * parses. Hence this replaces the method that raises the error; the error itself, its tokens and
 * the recovery after it stay the same.
 *
 * If a Chevrotain update renames the method, parsing still works but is slow again;
 * `no-alternative-error.test.ts` then fails.
 */
export function skipAlternativesInErrors(parser: LangiumParser | LangiumCompletionParser): void {
    const wrapper = (parser as unknown as { wrapper: ChevrotainErrorInternals }).wrapper;
    wrapper.raiseNoAltException = () => {
        const token = wrapper.LA(1);
        const message = noAlternativeMessage(wrapper.getCurrRuleFullName(), token);
        throw wrapper.SAVE_ERROR(new NoViableAltException(message, token, wrapper.LA(0)));
    };
}

function noAlternativeMessage(ruleName: string, token: IToken): string {
    // Some tokens include the line break after them; the end of the file has no text.
    const image = token.image.trim().split(/[\r\n]/, 1)[0];
    const found = image ? `\`${image}\`` : 'end of file';
    // Langium adds an invisible character to the rule name.
    return /^RPAREN\b/.test(ruleName)
        ? `Expecting \`)\` but found ${found}.`
        // The parser can stop before the wrong token, as in `print (`, so do not call this one wrong.
        : `Incomplete or invalid syntax at ${found}.`;
}
