import { describe, expect, test } from 'vitest';
import { hoverExpression } from '../src/debug/hover-expression.js';

// [line, text under the mouse (first occurrence, mouse on its 2nd char), expected]
// The cases of the prototype's expression.test.js, unchanged.
const cases: Array<[string, string, string | null]> = [
    ['line.amount = fnamount(qty[i], price[i])', 'qty', 'qty[i]'],
    ['line.amount = fnamount(qty[i], price[i])', 'price', 'price[i]'],
    ['line.amount = fnamount(qty[i], price[i])', 'i]', 'i'],
    ['line.amount = fnamount(qty[i], price[i])', 'amount', 'line.amount'],
    ['line.amount = fnamount(qty[i], price[i])', 'line', null],
    ['line.amount = fnamount(qty[i], price[i])', 'fnamount', null],
    ['  line.item$ = "item-" + str(i)', 'item$', 'line.item$'],
    ['  line.item$ = "item-" + str(i)', 'str', null],
    ['  line.item$ = "item-" + str(i)', 'tem-', null],
    ['  items!.addItem(line.item$)', 'items!', 'items!'],
    ['  items!.addItem(line.item$)', 'addItem', null],
    ['x = grid[i, j+1] + grid[k]', 'grid', 'grid[i, j+1]'],
    ['x = m[i][j]', 'm[', 'm[i][j]'],
    ['x = qty[fnidx(i)]', 'qty', 'qty'],
    ['x = order!.lines![2].qty', 'qty', 'order!.lines![2].qty'],
    ['x = order!.lines![2].qty', 'lines!', 'order!.lines![2]'],
    ['print name$(1,3)', 'name$', 'name$'],
    ['rem qty[i] is the quantity', 'qty', null],
    ['x = 1; rem qty[i] here', 'qty', null],
    ['remaining = 3', 'remaining', 'remaining'],
    ['total% = count% * 2', 'count%', 'count%'],
    ['x = 42', '42', null],
    // show nothing rather than a wrong variable
    ['    #Orders = #Orders + 1', 'Orders', null],
    ['x = a!.b(1).c', 'c', null],
    ['print $0D0A$', 'D0A', null],
    ["print 'CS', x", 'CS', null],
    ["print 'CS', x", 'x', 'x'],
    ['x = order!.total', 'total', 'order!.total'],
    ['x = order!.total', 'order!', 'order!'],
];

describe('debug hover expression', () => {
    test.each(cases)('%j at "%s" gives %j', (line, under, want) => {
        const at = line.indexOf(under) + 1;
        const got = hoverExpression(line, at);
        expect(got ? got.text : null).toBe(want);
        if (got) {
            expect(line.slice(got.start, got.end)).toBe(got.text);
        }
    });
});
