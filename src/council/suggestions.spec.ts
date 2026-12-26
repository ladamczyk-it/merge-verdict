import { findSuggestions } from './suggestions.js';

const fence = '```';

function block(code: string, info = 'suggestion', marks = fence): string {
  return `${marks}${info}\n${code}${marks}`;
}

function exact(code: string) {
  return { code, isExact: true };
}

describe('findSuggestions', () => {
  it('gives the code of a suggestion block, its blank line included', () => {
    expect(findSuggestions(block('  const a = 1;\n\n'))).toStrictEqual([
      exact('  const a = 1;\n\n'),
    ]);
  });

  it('keeps tabs, trailing spaces and a line of only spaces', () => {
    expect(findSuggestions(block('\tif (x) {\na  \n    \n'))).toStrictEqual([
      exact('\tif (x) {\na  \n    \n'),
    ]);
  });

  it('reads CRLF line ends as line breaks', () => {
    expect(findSuggestions(`${fence}suggestion\r\na\r\nb\r\n${fence}`)).toStrictEqual([
      exact('a\nb\n'),
    ]);
  });

  it('tells an empty block from a block with one blank line', () => {
    expect(findSuggestions(block(''))).toStrictEqual([exact('')]);
    expect(findSuggestions(block('\n'))).toStrictEqual([exact('\n')]);
  });

  it('gives two blocks in order', () => {
    expect(findSuggestions(`${block('a\n')}\n\n${block('b\n')}`)).toStrictEqual([
      exact('a\n'),
      exact('b\n'),
    ]);
  });

  it('keeps the inner fences of a four-backtick block', () => {
    const inner = `${block('x();\n', 'js')}\n`;

    expect(findSuggestions(block(inner, 'suggestion', '````'))).toStrictEqual([exact(inner)]);
  });

  it.each([
    ['a quote', `> ${fence}suggestion\n> a\n>   b\n> ${fence}`],
    ['a list', `- item\n\n  ${fence}suggestion\n  a\n    b\n  ${fence}`],
  ])('finds a block in %s without its marks', (_place, body) => {
    expect(findSuggestions(body)).toStrictEqual([exact('a\n  b\n')]);
  });

  it.each([
    ['a fence of tildes', block('a\n', 'suggestion', '~~~')],
    ['the info string Suggestion', block('a\n', 'Suggestion')],
    ['the info string suggestion foo', block('a\n', 'suggestion foo')],
  ])('finds %s', (_case, body) => {
    expect(findSuggestions(body)).toStrictEqual([exact('a\n')]);
  });

  it.each([
    ['inside an HTML comment', `<!--\n${block('a\n')}\n-->`],
    ['inside a md code block', block(`${block('a\n')}\n`, 'md', '````')],
    ['with the language js', block('a\n', 'js')],
    ['with the language suggestions', block('a\n', 'suggestions')],
  ])('finds nothing in a block %s', (_case, body) => {
    expect(findSuggestions(body)).toStrictEqual([]);
  });

  it('keeps an HTML comment in the code', () => {
    expect(findSuggestions(block('<!-- keep -->\n'))).toStrictEqual([exact('<!-- keep -->\n')]);
  });

  it('flags invisible characters and says the code is not exact', () => {
    expect(findSuggestions(block('a\u200Bb\n'))).toStrictEqual([
      { code: 'a[1 invisible characters]b\n', isExact: false },
    ]);
  });

  it('returns a code of 10000 characters and leaves out a longer one', () => {
    const longest = `${'a'.repeat(9999)}\n`;

    expect(findSuggestions(block(longest))).toStrictEqual([exact(longest)]);
    expect(findSuggestions(block(`a${longest}`))).toStrictEqual([
      { code: null, note: 'left out: longer than 10000 characters' },
    ]);
  });

  it('leaves out a code that its flags push over the limit', () => {
    expect(findSuggestions(block(`${'a'.repeat(9990)}\u200B\n`))).toStrictEqual([
      { code: null, note: 'left out: longer than 10000 characters' },
    ]);
  });

  it('gives a note for a body the parser cannot read', () => {
    expect(findSuggestions('>'.repeat(65_536))).toStrictEqual([
      { code: null, note: 'left out: the comment could not be parsed' },
    ]);
  });
});
