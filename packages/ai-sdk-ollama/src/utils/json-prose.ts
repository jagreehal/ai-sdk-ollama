/**
 * Telling data from prose. `jsonrepair` reads almost any text as JSON, so a
 * repaired value has to be checked against the reply it came from.
 */

import { matchesSchemaType } from './json-schema-coercion';
import { unwrapReply } from './json-reply';
import {
  COMMENTS_AND_STRINGS,
  firstValueLength,
  outlineOf,
} from './json-tokens';

/** Every quote jsonrepair accepts. */
const QUOTES = new Set(['"', "'", '“', '”', '‘', '’', '`', '´']);

/**
 * The quoted strings in a reply, with their quotes, written the way they read
 * once parsed: `"a" + "b"` joined, escapes that JSON does not need decoded, and
 * stray backslashes dropped, as jsonrepair does.
 */
function quotedStrings(text: string): string[] {
  const joined = text.replaceAll(/["'“”‘’`´]\s*\+\s*["'“”‘’`´]/g, '');
  const matches = joined.match(COMMENTS_AND_STRINGS) ?? [];
  return matches
    .filter((match) => QUOTES.has(match[0]!) && !match.startsWith('```'))
    .map((match) =>
      match.replaceAll(
        /\\(?:u([\da-fA-F]{4})|(.))/gs,
        (escape, code: string | undefined, char: string) => {
          if (code) return String.fromCodePoint(Number.parseInt(code, 16));
          return /["'\\bfnrtu]/.test(char) ? escape : char;
        },
      ),
    );
}

/** Whether `quoted`, which includes its quotes, is how the reply wrote `value`. */
function isQuoted(quoted: string | undefined, value: string): boolean {
  // Compare up to the first character that may be escaped in the reply.
  const start = /^[^"'\\\p{Cc}“”‘’`´]*/u.exec(value)?.[0] ?? '';
  if (!quoted?.startsWith(start, 1)) return false;
  // A whole string also has to end there: `"Hi there", Hi` quotes no `Hi`.
  const end = quoted[start.length + 1];
  return start !== value || end === undefined || QUOTES.has(end);
}

/**
 * Whether an array has a key in it, as in `["name": "John"]`, which jsonrepair
 * reads as the strings `name`, `:` and `John`.
 */
export function hasKeyInArray(text: string): boolean {
  const open: string[] = [];
  for (const [token] of outlineOf(text).matchAll(
    // `[note: this]` may be a string without quotes. `[10:30]` is one too, but
    // jsonrepair reads two values.
    /[[\]{}]|""\s*:|(?<=[[,]\s*)(?:[\p{L}_$][\p{L}\p{N}_$-]*\s*:\s*""|\d+:)/gu,
  )) {
    if (token === '[' || token === '{') open.push(token);
    else if (token === ']' || token === '}') open.pop();
    else if (open.at(-1) === '[') return true;
  }
  return false;
}

/**
 * Whether the text around an array or object presents it as the answer, as in
 * `Here is the record: {...}`, and not as an aside or part of a refusal.
 * Refusals and examples are recognised in English.
 */
function isIntroduced(text: string, schema: unknown): boolean {
  const isRefusal =
    /\b(?:cannot|can not|(?:ca|could|wo)n['’]?t|could not|unable|sorry)\b/i;
  const isExample =
    /(?:^|[.!?\n]\s*)(?:an? |for )?(?:example|instance|e\.g\.?)\s*:$/i;
  const json = unwrapReply(text, schema);
  const start = text.indexOf(json);
  const before = text.slice(0, start);
  if (isRefusal.test(before + text.slice(start + json.length))) return false;
  if (isExample.test(before.trim())) return false;

  const outline = outlineOf(text);
  const count = (bracket: string) => outline.split(bracket).length;
  // With its opening bracket missing, the JSON starts before the first bracket.
  if (count('}') > count('{') || count(']') > count('[')) return true;

  const withoutComments = text.replaceAll(
    COMMENTS_AND_STRINGS,
    (match, hash, comment) => (hash || comment ? ' ' : match),
  );
  if (!/[[{]/.test(withoutComments)) return true;
  const [, lead = '', , tail = ''] =
    /^([^[{]*)([[{].*[\]}])?([^\]}]*)$/s.exec(withoutComments) ?? [];
  if (isRefusal.test(tail)) return false;
  if (isExample.test(lead.trim())) return false;
  return (
    !lead.trim() ||
    (/(?:[:!`]|```\w*|^json|^\w+\()$/i.test(lead.trim()) &&
      !isRefusal.test(lead))
  );
}

/**
 * Whether a repair made JSON out of prose. `jsonrepair` turns a refusal such as
 * "Sorry, I cannot" into a string, or into an array split at the commas. What
 * gives it away is a string that the reply never quoted.
 */
export function isRepairedProse(
  text: string,
  value: unknown,
  schema: unknown,
): boolean {
  if (
    typeof value === 'object' &&
    value !== null &&
    !isIntroduced(text, schema)
  ) {
    return true;
  }

  const quoted = quotedStrings(text);
  let next = 0;
  // Each quoted string counts once, in order: `"No", No` quotes only one.
  const isUnquoted = (item: unknown) => {
    if (typeof item === 'string') {
      while (next < quoted.length && !isQuoted(quoted[next], item)) next++;
      return next++ >= quoted.length;
    }
    // Pass over the strings inside an object or array.
    JSON.stringify(item, (key, inner: unknown) => {
      if (key && isQuoted(quoted[next], key)) next++;
      if (typeof inner === 'string' && isQuoted(quoted[next], inner)) next++;
      return inner;
    });
    return false;
  };

  if (!Array.isArray(value)) {
    // Fine when the schema asks for a string, but not when it allows more.
    const allows = (example: unknown) => matchesSchemaType(example, schema);
    const allowsMore =
      allows([]) ||
      (allows('') && [{}, 0, true, null].some((other) => allows(other)));
    return allowsMore && isUnquoted(value);
  }

  // Brackets make it an array even if its strings lack quotes: `[red, blue]`,
  // or `red, blue]` and `[1], red]` with the first one missing.
  const body = outlineOf(unwrapReply(text, schema).replaceAll(/```\w*/g, ''));
  // Text after the array, as in `[1, 2] Hope this helps`, is not part of it.
  const rest = body.slice(firstValueLength(body));
  if (/^[{[]/.test(body) && /^\s*["\p{L}\p{N}]/u.test(rest)) return true;
  const isBracketed =
    (body.startsWith('[') && /^[\s,\]}]*$/.test(rest)) ||
    (body.endsWith(']') && body.split(']').length > body.split('[').length);
  return !isBracketed && value.some((item) => isUnquoted(item));
}

/** Whether text has an opening bracket with JSON after it, or a quoted key. */
export function looksLikeJSON(text: string): boolean {
  return /[{[]\s*(?:["'“‘`´{[}\]\d-]|[\p{L}\p{N}_$-]+\s*:)|["'”’`´]\s*:/u.test(
    text,
  );
}
