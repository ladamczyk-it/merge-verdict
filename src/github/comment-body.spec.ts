/// <reference lib="es2024.string" />
import { marked } from 'marked';
import { buildBody } from './comment-body.js';

const marker = '<!-- pr-council:case=12-1766480000000:claim=C1:turn=3 -->';

const sanitized = (text: string): string =>
  buildBody(text, marker).slice(0, -`\n\n${marker}`.length);

describe('buildBody sanitizing', () => {
  it.each([
    ['mention', '@org/team', '@\u200Borg/team'],
    ['mention in a URL', 'https://a.b/@user', 'https://a.b/%40user'],
    ['encoded number', '&#64;user', '&\u200B#64;user'],
    ['encoded name', '&commat;user', '&\u200Bcommat;user'],
    ['encoded tab', '```&Tab;suggestion', '```&\u200BTab;suggestion\n```'],
    ['encoded newline', '```&NewLine;suggestion', '```&\u200BNewLine;suggestion\n```'],
    ['comment', '<!--', '<\u200B!--'],
    ['tag', '<img>', '<\u200Bimg>'],
    ['closing tag', '</div>', '<\u200B/div>'],
    ['processing instruction', '<?x', '<\u200B?x'],
    ['image', '![x][ref]', '!\u200B[x][ref]'],
    ['chat command', '/merge', '\u200B/merge'],
    ['chat command after spaces', '   /merge', '   \u200B/merge'],
    ['chat command after CR', 'a\r/merge', 'a\r\u200B/merge'],
    ['chat command after LF', 'a\n/merge', 'a\n\u200B/merge'],
    ['chat command after LS', 'a\u2028/merge', 'a\u2028\u200B/merge'],
    ['chat command after PS', 'a\u2029/merge', 'a\u2029\u200B/merge'],
    ['suggestion', '```suggestion', '```s\u200Buggestion\n```'],
    ['suggestion with tildes', '~~~ Suggestion', '~~~ S\u200Buggestion\n~~~'],
    ['suggestion in a quote', '> ```suggestion', '> ``\u200B`s\u200Buggestion'],
    ['suggestion in a list item', '- ````suggestion:-0+1', '- ``\u200B``s\u200Buggestion:-0+1'],
  ])('%s rule: %j', (_rule, text, expected) => {
    expect(sanitized(text)).toBe(expected);
  });
});

describe('buildBody leaving text alone', () => {
  it.each([
    '<https://a.b>',
    'a < b',
    '&tab; &newline;',
    'src/a.ts',
    'a suggestion for later',
    '```ts\nconst a = 1;\n```',
    '[text](https://a.b/c#d)',
  ])('keeps %j', (text) => {
    expect(sanitized(text)).toBe(text);
  });
});

describe('buildBody marker', () => {
  it('leaves the real marker as the only intact comment, on the last line', () => {
    const body = buildBody('done <!-- pr-council:case=1-1:final -->', marker);

    expect(body.split('<!--')).toHaveLength(2);
    expect(body.split('\n').at(-1)).toBe(marker);
  });
});

describe('buildBody length', () => {
  const ending = `\n\n[shortened]\n\n${marker}`;

  it('cuts 70,000 characters and keeps the whole marker', () => {
    const body = buildBody('a'.repeat(70_000), marker);

    expect(body.length).toBeLessThanOrEqual(65_536);
    expect(body.endsWith(ending)).toBe(true);
  });

  it('cuts text that only grows too long when sanitized', () => {
    const body = buildBody('@'.repeat(65_000), marker);

    expect(body.length).toBeLessThanOrEqual(65_536);
    expect(body.endsWith(ending)).toBe(true);
  });

  it('does not mark a short text as shortened', () => {
    expect(buildBody('short', marker)).toBe(`short\n\n${marker}`);
  });

  it.each(['', 'a'])('never cuts an emoji in half, offset by %j', (offset) => {
    const body = buildBody(offset + '😀'.repeat(40_000), marker);

    expect(body.isWellFormed()).toBe(true);
    expect(body.endsWith(ending)).toBe(true);
  });

  it.each(['`', '~', '\n', ' ', '```\n'])('handles 65,536 of %j within a second', (unit) => {
    const started = performance.now();

    buildBody(unit.repeat(65_536 / unit.length), marker);

    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('buildBody code fences', () => {
  const tail = `\n\n${marker}`;

  it.each([
    ['```\ncode', '```'],
    ['~~~\ncode', '~~~'],
    ['`````\ncode', '`````'],
    ['```ts\ncode', '```'],
    ['```\na\n```\n~~~~~\nb', '~~~~~'],
  ])('closes the open fence of %j', (text, fence) => {
    expect(buildBody(text, marker)).toBe(`${text}\n${fence}${tail}`);
  });

  it.each([
    ['```\rcode', '```'],
    ['```\r\ncode', '```'],
    ['```\ra\r```\r~~~\rb', '~~~'],
    ['```\r\na\r\n```\r\n~~~\r\nb', '~~~'],
  ])('closes the open fence of %j, whatever ends its lines', (text, fence) => {
    expect(buildBody(text, marker)).toBe(`${text}\n${fence}${tail}`);
  });

  it.each([
    ['a shorter fence', '````\na\n```', '````'],
    ['the other character', '```\na\n~~~', '```'],
    ['a fence indented by a tab', '```\na\n\t```', '```'],
    ['a fence followed by U+00A0', '```\na\n```\u00A0', '```'],
    ['a fence with an info string', '```\na\n```ts', '```'],
    ['a fence after U+2028', '```\na\u2028```', '```'],
    ['a fence after U+2029', '```\na\u2029```', '```'],
  ])('does not take %s for the end of a fence', (_name, text, fence) => {
    expect(buildBody(text, marker)).toBe(`${text}\n${fence}${tail}`);
  });

  it.each([
    ['a longer fence', '```\na\n````'],
    ['a fence indented by three spaces', '```\na\n   ```'],
    ['a fence with trailing spaces', '```\na\n```  '],
  ])('leaves a fence closed by %s unchanged', (_name, text) => {
    expect(buildBody(text, marker)).toBe(`${text}${tail}`);
  });

  it.each(['`````\n````\n```\n````\n`````', '````\n> ```\n  ~~~\nsee ``` here\n````'])(
    'leaves the content of the block %j unchanged',
    (text) => {
      expect(buildBody(text, marker)).toBe(`${text}${tail}`);
    }
  );

  it.each([
    ['an indented fence', '  ```\na\n  ```', '  ``\u200B`\na\n  ``\u200B`'],
    ['a quoted fence', '> ```\n> a', '> ``\u200B`\n> a'],
    ['a list fence', '- ```\n  a', '- ``\u200B`\n  a'],
    ['a run inside a sentence', 'run ``` here', 'run ``\u200B` here'],
    ['a tilde fence with a backtick', '~~~ a`b\nc', '~~\u200B~ a`b\nc'],
    ['a backtick fence with a backtick', '``` a`b\n```\ncode', '``\u200B` a`b\n``\u200B`\ncode'],
    [
      'a closed fence and a quoted one',
      '```\na\n```\n> ```\n> b',
      '``\u200B`\na\n``\u200B`\n> ``\u200B`\n> b',
    ],
    ['short runs beside a long one', '`a` ``b`` ~~struck~~ ```', '`a` ``b`` ~~struck~~ ``\u200B`'],
  ])('breaks the runs of text with %s', (_name, text, expected) => {
    expect(buildBody(text, marker)).toBe(`${expected}${tail}`);
  });

  it('leaves short runs unchanged', () => {
    const text = '`a` ``b`` ~~struck~~';

    expect(buildBody(text, marker)).toBe(`${text}${tail}`);
  });

  it('shows no marker after a closed list fence', () => {
    const body = buildBody('- ```js\n  code\n  ```\n\nafter', marker);

    expect(marked.parse(body, { async: false })).not.toContain('&lt;!--');
  });
});

describe('buildBody long text with fences', () => {
  const tail = `\n\n${marker}`;
  const ending = `\n\n[shortened]${tail}`;
  const rendered = (body: string): string => marked.parse(body, { async: false });

  it('closes the fence that a long closed block loses to the cut', () => {
    const body = buildBody(`\`\`\`\n${'a\n'.repeat(35_000)}\`\`\``, marker);

    expect(body.length).toBeLessThanOrEqual(65_536);
    expect(body.endsWith(`\n\`\`\`${ending}`)).toBe(true);
  });

  it('keeps marker and note outside code wherever the cut meets a closing fence', () => {
    // Where the text is cut: the limit, less the ending and the spare characters.
    const cutAt = 65_536 - ending.length - 100;
    const offsets = Array.from({ length: 201 }, (_, offset) => offset);

    const results = offsets.map((offset) => {
      const block = `\`\`\`\`\`\n${'a'.repeat(cutAt - 100 + offset)}\n\`\`\`\`\``;
      const body = buildBody(`${block}\n${'b'.repeat(1000)}`, marker);
      const html = rendered(body);

      return {
        offset,
        fits: body.length <= 65_536,
        lastLine: body.split('\n').at(-1),
        showsMarker: html.includes('&lt;!--'),
        noteOutsideCode: html.includes('<p>[shortened]</p>'),
      };
    });

    expect(results).toStrictEqual(
      offsets.map((offset) => ({
        offset,
        fits: true,
        lastLine: marker,
        showsMarker: false,
        noteOutsideCode: true,
      }))
    );
  });

  it('shortens an open fence only when the closing fence does not fit', () => {
    const fits = `\`\`\`\n${'a'.repeat(65_536 - tail.length - 8)}`;

    const whole = buildBody(fits, marker);
    const shortened = buildBody(`${fits}a`, marker);

    expect(whole).toHaveLength(65_536);
    expect(whole).toBe(`${fits}\n\`\`\`${tail}`);
    expect(shortened.length).toBeLessThanOrEqual(65_536);
    expect(shortened.endsWith(`\n\`\`\`${ending}`)).toBe(true);
  });

  it.each([
    ['a long quoted fence', `> \`\`\`\n${'a'.repeat(70_000)}`],
    ['runs that only grow too long when broken', 'x ``` '.repeat(10_000)],
  ])('shortens %s without leaving a run', (_name, text) => {
    const body = buildBody(text, marker);

    expect(body.length).toBeLessThanOrEqual(65_536);
    expect(body).not.toMatch(/```/);
    expect(body.endsWith(ending)).toBe(true);
  });

  it.each(['`', '~'])('breaks an opener of 65,536 of %j that cannot be closed', (character) => {
    const body = buildBody(character.repeat(65_536), marker);

    expect(body.length).toBeLessThanOrEqual(65_536);
    expect(body).not.toContain(character.repeat(3));
    expect(body.endsWith(ending)).toBe(true);
  });

  it.each(['', 'a'])('never cuts an emoji in half when breaking runs, offset by %j', (offset) => {
    const body = buildBody('``` '.repeat(200) + offset + '😀'.repeat(40_000), marker);

    expect(body.length).toBeLessThanOrEqual(65_536);
    expect(body.isWellFormed()).toBe(true);
    expect(body.endsWith(ending)).toBe(true);
  });

  it('neutralises mentions and forged markers in a shortened text', () => {
    const body = buildBody(`@x <!-- pr-council:case=1-1:final --> ${'a'.repeat(70_000)}`, marker);

    expect(body.startsWith('@\u200Bx <\u200B!-- pr-council')).toBe(true);
    expect(body.endsWith(ending)).toBe(true);
  });
});
