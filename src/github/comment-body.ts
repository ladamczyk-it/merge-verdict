import type { RoleType } from '#generated/prisma/enums.js';

export const roleLabels: Record<RoleType, string> = {
  PROSECUTOR: '🔍 Prosecutor',
  ATTORNEY: '🛡️ Attorney',
  JUDGE: '⚖️ Judge',
};

const ZWSP = '\u200B';
const bodyLengthLimit = 65_536;

// The rules over-match on purpose, inside code blocks too: Markdown is not parsed.
const sanitize = (text: string): string =>
  text
    // Mentions; a URL gets %40 so that the link still works.
    .replace(/https?:\/\/\S*|@/g, (found) =>
      found === '@' ? `@${ZWSP}` : found.replaceAll('@', '%40')
    )
    // Numeric entities, and the named ones for "@", tab and newline (the last two can hide a
    // suggestion fence).
    .replace(/&(?=#|commat;|Tab;|NewLine;)/g, `&${ZWSP}`)
    // HTML tags and comments, such as a forged marker; <https://...> autolinks stay.
    .replace(/<(?!https?:\/\/)(?=[a-z/!?])/gi, `<${ZWSP}`)
    // Images, which load remote content.
    .replace(/!(?=\[)/g, `!${ZWSP}`)
    // Chat commands: a "/" that starts a line.
    .replace(/^(?:(?![\r\n\u2028\u2029])\s)*(?=\/)/gm, `$&${ZWSP}`)
    // Committable suggestions. The lookbehind takes exactly three fence characters, which longer
    // fences contain too: a greedy run would be quadratic.
    .replace(/s(?=uggestion)(?<=[`~]{3}(?:(?![\r\n\u2028\u2029])\s)*s)/gi, `$&${ZWSP}`);

// No run of 3+ fence characters is left, in the text or in any prefix of it.
const breakRuns = (text: string): string => text.replace(/`{2}(?=`)|~{2}(?=~)/g, `$&${ZWSP}`);

// Closes a fence left open, so that what follows the text is not rendered as code. Where a run of
// 3+ is anything but a plain fence, Markdown's rules are not guessed: the runs are broken.
const closeFence = (text: string): string => {
  let fence = '';
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (fence) {
      // A closer is a run of one character: it starts with the opener only if it is long enough.
      if (/^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1].startsWith(fence)) {
        fence = '';
      }
    } else if (/`{3}|~{3}/.test(line)) {
      const opener = /^(`{3,}|~{3,})[^`~]*$/.exec(line)?.[1];
      if (!opener) {
        return breakRuns(text);
      }
      fence = opener;
    }
  }
  return fence ? `${text}\n${fence}` : text;
};

// A cut drops a trailing half of a surrogate pair.
const cut = (text: string, length: number): string =>
  text.slice(0, length).replace(/[\uD800-\uDBFF]$/, '');

export const buildBody = (text: string, marker: string): string => {
  const sanitized = sanitize(text.slice(0, bodyLengthLimit));
  const tail = `\n\n${marker}`;
  const whole = closeFence(sanitized) + tail;
  if (text.length <= bodyLengthLimit && whole.length <= bodyLengthLimit) {
    return whole;
  }
  const ending = `\n\n[shortened]${tail}`;
  const room = bodyLengthLimit - ending.length;
  // The fence rule runs on the cut text; the spare characters are for the closing fence.
  const head = cut(sanitized, room - 100);
  const closed = closeFence(head);
  return (closed.length <= room ? closed : cut(breakRuns(head), room)) + ending;
};
