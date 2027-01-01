/**
 * Telling comments and strings apart from the rest of a model's reply, so that
 * repairs can look at its brackets alone.
 */

const SINGLE_QUOTES = '‘’`´';
const CURLY_QUOTES = `“”${SINGLE_QUOTES}`;
const WORD = String.raw`[\p{L}\p{N}_]`;
const SCALAR = String.raw`-?\d[\d.eE+-]*|[Tt]rue|[Ff]alse|null|None`;
/** Where a value can begin, up to the value itself. */
const VALUE_START = String.raw`(?:^|[\n\r,:[]|\*\/)\s*`;

/** `# note` after a complete value, or where none has begun. */
const SPACED_HASH = String.raw`(?=\s)(?<=(?:^|\*\/|[\n\r,:[\]{}"'${CURLY_QUOTES}]|${VALUE_START}(?:${SCALAR}|#[^\s,\]}#]+))[ \t]*#)`;
/** `#note` after a complete value. */
const HASH_AFTER_VALUE = String.raw`(?<=(?:[{}\]"'${CURLY_QUOTES}][ \t]*|${VALUE_START}(?:${SCALAR})[ \t]*)#)`;
/**
 * `#note` where an item can begin. `#fff` is a value there, unless the next line
 * goes on without the `,` or bracket that follows a value, or it has several
 * words.
 */
const HASH_BEFORE_ITEM = String.raw`(?<=(?:\*\/|[,[\n\r])[ \t]*#)(?=\S[^\n\r,]{0,300}(?<![\]}:][ \t]*)[\n\r]\s*[^\s,\]}:]|[^\s,\]}]{1,300}[ \t]+(?!#|\/[/*])[^\n\r,\]}]{0,300}[\n\r]\s*[\]}])`;
/** `#note` between a key and a value that follows on the next line. */
const HASH_AFTER_COLON = String.raw`(?<=:[ \t]*#)(?=\S[^\n\r,]{0,300}[\n\r]\s*(?!"[^"\n\r]*"\s*:|[\p{L}\p{N}_$-]+\s*:)[^\s,\]}])`;

const CODE_FENCE = '```\\w*';
const HASH_COMMENT = String.raw`#(?:${SPACED_HASH}|${HASH_AFTER_VALUE}|${HASH_BEFORE_ITEM}|${HASH_AFTER_COLON})[^\n\r\u2028\u2029]*[\u2028\u2029]?`;
/**
 * Comments that start with a slash. `http://` is a URL, using the same schemes as
 * jsonrepair, which reads anything else before `://` as a key and a comment.
 */
const SLASH_COMMENT = String.raw`\/\*.*?(?:\*\/|$)|(?:(?<!\b(?:https?|ftp|mailto|file|data|irc):)\/\/|\/\/(?=\s))[^\n\r]*`;
/** Each captures its closing quote. An apostrophe within a word is no quote. */
const STRINGS = [
  String.raw`"(?:[^"\\]|\\.?)*("|$)`,
  String.raw`(?<!${WORD})'(?:[^'\\]|\\.?|'(?=${WORD}))*('|$)`,
  String.raw`[“”](?:[^“”"\\]|\\.?)*([“”"]|$)`,
  String.raw`(?<!${WORD})[${SINGLE_QUOTES}](?:[^${SINGLE_QUOTES}'\\]|\\.?|[${SINGLE_QUOTES}'](?=${WORD}))*([${SINGLE_QUOTES}']|$)`,
];

/**
 * Matches `#` comments (group 1), other comments (group 2) and quoted strings
 * (groups 3 to 6 hold the closing quote, empty when there is none). The quotes
 * are those jsonrepair accepts. Code fences match without a group.
 */
export const COMMENTS_AND_STRINGS = new RegExp(
  [CODE_FENCE, `(${HASH_COMMENT})`, `(${SLASH_COMMENT})`, ...STRINGS].join('|'),
  'gsu',
);

/**
 * Whether a `#` is in a string with a stray quote, as in `["5" # wide", 2]`,
 * rather than starting a comment: it follows what looks like the end of a value,
 * and later on the line a quote ends the string, with more JSON after it. A quote
 * after a space, or at the end of the line, is taken as part of a comment.
 */
function isInString(hash: string, before: string, after: string): boolean {
  const rest = /[^\s#]"\s*[,:\]}]([^"]*)$/.exec(hash)?.[1]?.trim();
  if (rest === undefined || hash.split('"').length % 2 === 1) return false;
  if (!/["”\]}][ \t]*$/.test(before)) return false;
  // In `"hi" # a mark", if needed` the JSON goes on with the comma on the next
  // line, and `if needed` is no part of it.
  const isJSON = /^(?:['{[\]},:\d-]|true|false|null)/i.test(rest);
  return isJSON || !/^\s*,/.test(after);
}

/** Remove the comments jsonrepair cannot read, or may turn into values. */
export function removeUnreadableComments(text: string): string {
  const { length } = text.trimEnd();
  return text.replaceAll(
    COMMENTS_AND_STRINGS,
    (match, hash: string | undefined, ...rest) => {
      const offset = rest.at(-2) as number;
      if (hash === undefined) {
        // jsonrepair reads past a carriage return that ends a `//` comment.
        const isCutShort = text[offset + match.length] === '\r';
        return match.startsWith('//') && isCutShort ? '' : match;
      }
      const before = text.slice(Math.max(0, offset - 20), offset);
      // `[1 #2, 3]` has no comment: it would swallow the rest of the JSON.
      const isValue =
        /^#\S.*[,\]}]/.test(hash) &&
        offset + hash.length >= length &&
        !/[\]}][ \t]*$/.test(before);
      const end = offset + hash.length;
      const after = text.slice(end, end + 20);
      return isValue || isInString(hash, before, after) ? match : '';
    },
  );
}

/**
 * Empty every quoted string and drop comments, so that only the brackets of the
 * JSON itself are left. An unclosed string is left as is.
 */
export function outlineOf(text: string): string {
  return text
    .replaceAll(
      COMMENTS_AND_STRINGS,
      (match, hash, comment, ...closingQuotes) => {
        if (hash || comment) return ' ';
        return closingQuotes.slice(0, 4).some(Boolean) ? '""' : match;
      },
    )
    .trim();
}

/** Length of the array or object that an outline starts with. */
export function firstValueLength(outline: string): number {
  let depth = 0;
  for (let index = 0; index < outline.length; index++) {
    const char = outline[index];
    if (char === '{' || char === '[') depth++;
    if ((char === '}' || char === ']') && --depth === 0) return index + 1;
  }
  return outline.length;
}
