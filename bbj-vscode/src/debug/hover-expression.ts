/******************************************************************************
 * Copyright 2023 TypeFox GmbH
 * This program and the accompanying materials are made available under the
 * terms of the MIT License, which is available in the project root.
 ******************************************************************************/

// Which text a debug hover evaluates, for BBj. VS Code's default takes only
// the word under the mouse, so hovering over qty in qty[i] showed the whole
// array. Rules:
// - the word under the mouse, with its type suffix ($ % !);
// - fields to the left belong to it: hovering over item$ in line.item$ gives
//   line.item$ (hovering over line gives line);
// - subscripts to the right belong to it: qty in qty[i] gives qty[i];
//   qty[i][j] style chains and line.items![2] too;
// - nothing inside a string literal or a REM comment.
// The server evaluates hovers only when they contain no call (parentheses), so
// a subscript with a call falls back to the plain variable.
// No vscode import: unit-tested with vitest (test/debug-hover-expression.test.ts).

/** The text a hover evaluates and where it is on the line. */
export interface HoverExpression {
  start: number;
  end: number;
  text: string;
}

const WORD = /[A-Za-z_][A-Za-z0-9_]*[$%!]?/y;

/** True if offset p_at is inside a "..." literal or after a REM on this line. */
function inStringOrComment(p_line: string, p_at: number): boolean
{
  let inString: false | string = false; // the open quote character
  for (let i = 0; i < p_at; i++)
  {
    const c = p_line[i];
    if (c === '"' && inString !== "'")
      inString = inString ? false : '"';
    else if (c === "'" && inString !== '"')
      inString = inString ? false : "'"; // mnemonic, 'CS'
    else if (!inString && /^rem\b/i.test(p_line.slice(i)) && (i === 0 || /[\s;:]/.test(p_line[i - 1]))
             && /^[\s;:]*(\d+\s+)?$/.test(p_line.slice(0, i).replace(/^.*;/, '')))
      return true;
  }
  return inString !== false;
}

/** The [...] starting at p_at (balanced, no strings inside), or null. */
function subscriptAt(p_line: string, p_at: number): string | null
{
  if (p_line[p_at] !== '[')
    return null;
  let depth = 0;
  for (let i = p_at; i < p_line.length; i++)
  {
    const c = p_line[i];
    if (c === '"')
      return null;
    if (c === '[')
      depth++;
    else if (c === ']' && --depth === 0)
      return p_line.slice(p_at, i + 1);
  }
  return null;
}

/**
 * The expression to evaluate for a hover at character p_ch of p_line,
 * as {start, end, text}, or null when there is nothing to evaluate.
 */
export function hoverExpression(p_line: string, p_ch: number): HoverExpression | null
{
  // The word under the mouse.
  let start = p_ch;
  while (start > 0 && /[A-Za-z0-9_$%!]/.test(p_line[start - 1]))
    start--;
  while (start < p_ch && !/[A-Za-z_]/.test(p_line[start]))
    start++;
  WORD.lastIndex = start;
  const m = WORD.exec(p_line);
  if (!m || p_ch < start || p_ch > start + m[0].length)
    return null;
  if (inStringOrComment(p_line, start))
    return null;
  // Glued to a digit or $: part of a literal such as $0D0A$ or 1E5, not a name.
  if (start > 0 && /[0-9$]/.test(p_line[start - 1]))
    return null;
  let end = start + m[0].length;
  // A name without a type suffix followed by a field (line in line.item$) is
  // the record of a templated string (line$), not the numeric variable line:
  // show nothing rather than a wrong value.
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(m[0]) && p_line[end] === '.' && p_line[start - 1] !== '.')
    return null;

  // A word followed by "(": a function or method call, nothing to show;
  // except a string variable, where name$(1,3) is a substring: show name$.
  if (/^\s*\(/.test(p_line.slice(end)))
  {
    if (!m[0].endsWith('$') || p_line[start - 1] === '.')
      return null;
    return { start, end, text: m[0] };
  }

  // Fields to the left: a.b.c (and a[1].b).
  for (;;)
  {
    let i = start;
    if (p_line[i - 1] !== '.')
      break;
    i--;
    let j = i;
    // After a call (a.b(1).c) the value depends on the call: nothing to show.
    if (p_line[j - 1] === ')')
      return null;
    if (p_line[j - 1] === ']')
    {
      // a subscript before the dot: find its [
      let depth = 0, k = j - 1;
      for (; k >= 0; k--)
      {
        if (p_line[k] === ']')
          depth++;
        else if (p_line[k] === '[' && --depth === 0)
          break;
      }
      if (k < 0)
        break;
      j = k;
    }
    let w = j;
    while (w > 0 && /[A-Za-z0-9_$%!]/.test(p_line[w - 1]))
      w--;
    if (w === j || !/[A-Za-z_]/.test(p_line[w]))
      break;
    start = w;
  }

  // A field of a custom class (#Orders) is not the plain variable Orders,
  // which the server would evaluate instead: show nothing.
  if (p_line[start - 1] === '#')
    return null;

  // Subscripts to the right, unless they contain a call.
  for (;;)
  {
    const s = subscriptAt(p_line, end);
    if (!s || s.includes('('))
      break;
    end += s.length;
  }
  return { start, end, text: p_line.slice(start, end) };
}

