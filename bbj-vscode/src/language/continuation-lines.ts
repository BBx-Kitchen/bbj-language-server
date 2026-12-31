import type { TextDocument } from 'langium';

/**
 * Helpers for code that needs to know which lines belong to one statement line. A line that starts
 * with `:` continues the line before it: BBj reads both as one line, without the line break and
 * the `:`. Positions in the CST are those of the document, so two nodes of one BBj line can be on
 * different document lines.
 */

/** Returns the text of a line (zero-based), and an empty string for a line that does not exist. */
type LineText = (line: number) => string;

/** The first document line of the BBj line that `line` belongs to. */
export function firstContinuedLine(line: number, lineText: LineText): number {
    while (line > 0 && lineText(line).startsWith(':')) {
        line--;
    }
    return line;
}

/** The last document line of the BBj line that `line` belongs to. */
export function lastContinuedLine(line: number, lineText: LineText): number {
    while (lineText(line + 1).startsWith(':')) {
        line++;
    }
    return line;
}

type ContinuedLines = { text: string, first: number[], last: number[] };
const continuedLinesByDocument = new WeakMap<TextDocument, ContinuedLines>();

/**
 * The first and the last line of the BBj line each document line belongs to. Remembered until the
 * text changes, for checks that ask for every node: a statement can go on for thousands of lines.
 */
export function continuedLines(document: TextDocument): ContinuedLines {
    const text = document.getText();
    const known = continuedLinesByDocument.get(document);
    if (known?.text === text) {
        return known;
    }
    const first: number[] = [];
    const last: number[] = [];
    for (let line = 0; line < document.lineCount; line++) {
        const continues = line > 0 && text.charAt(document.offsetAt({ line, character: 0 })) === ':';
        first.push(continues ? first[line - 1] : line);
    }
    for (let line = first.length - 1; line >= 0; line--) {
        last[line] = first[line + 1] === first[line] ? last[line + 1] : line;
    }
    const lines = { text, first, last };
    continuedLinesByDocument.set(document, lines);
    return lines;
}

/** The text as BBj reads it: without the line breaks and `:` between continued lines. */
export function joinContinuationLines(text: string): string {
    return text.replace(/\r?\n:/g, '');
}
