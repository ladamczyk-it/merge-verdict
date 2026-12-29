import { marked, type Tokens } from 'marked';

import { flagInvisible } from './untrusted-text.js';

export type Suggestion = { code: string; isExact: boolean } | { code: null; note: string };

const maximumCodeLength = 10_000;

export function findSuggestions(body: string): Suggestion[] {
  const suggestions: Suggestion[] = [];

  try {
    // Nothing to await: the walker is synchronous, only its types allow promises.
    void marked.walkTokens(marked.lexer(body), (token) => {
      // The type of a token does not narrow it: marked's generic token takes any type.
      const { type, lang = '', text } = token as Tokens.Code;

      if (type === 'code' && /^suggestion(?!\S)/i.test(lang)) {
        const code = text === '' || text.endsWith('\n') ? text : `${text}\n`;
        const flagged = flagInvisible(code);

        suggestions.push(
          Math.max(code.length, flagged.length) > maximumCodeLength
            ? { code: null, note: `left out: longer than ${maximumCodeLength} characters` }
            : { code: flagged, isExact: flagged === code }
        );
      }
    });
  } catch {
    return [{ code: null, note: 'left out: the comment could not be parsed' }];
  }

  return suggestions;
}
