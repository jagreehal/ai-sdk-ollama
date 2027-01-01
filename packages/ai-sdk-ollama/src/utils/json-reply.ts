/**
 * Finding the JSON in a model's reply: taking off the text around it and putting
 * back outer brackets the model left out.
 */

import { matchesSchemaType, propertyNames } from './json-schema-coercion';
import {
  COMMENTS_AND_STRINGS,
  firstValueLength,
  outlineOf,
} from './json-tokens';

/** Drop a sign-off such as `Hope this helps` after a whole object. */
export function removeSignOff(text: string): string {
  const outline = outlineOf(text);
  if (!outline.startsWith('{')) return text;
  const rest = outline.slice(firstValueLength(outline)).trim();
  const end = text.lastIndexOf('}') + 1;
  const isProse = /^\p{L}[^[\]{}":]*$/u.test(rest);
  return isProse && outlineOf(text.slice(end)) === rest
    ? text.slice(0, end)
    : text;
}

/** Take the text out of a code block that makes up the whole reply. */
function unfence(text: string): string {
  const fenced = /^\s*```\w*\s(.*)```\s*$/s.exec(text)?.[1];
  const isOneBlock = fenced !== undefined && !/^[ \t]*```/m.test(fenced);
  return (isOneBlock ? fenced : text).trim();
}

/** Whether text is an array or object, give or take its outer brackets. */
function isContainer(text: string, schema: unknown): boolean {
  const body = unfence(text);
  const outline = outlineOf(body);
  return (
    (/^[{[]/.test(outline) && firstValueLength(outline) === outline.length) ||
    restoreOpeningBracket(body) !== body ||
    restoreBraces(body, schema) !== undefined
  );
}

/**
 * Take the JSON out of what a model writes around it: a lead-in such as `Here is
 * the array:`, a code block, and a sign-off on its own line after an object.
 */
export function unwrapReply(reply: string, schema: unknown): string {
  const withoutSignOff =
    /^(.*[\]}"'\d`])[ \t]*[\n\r]\s*\p{L}[^[\]{}":`]*$/su.exec(reply)?.[1];
  for (const text of [withoutSignOff, reply]) {
    if (text === undefined) continue;
    const json = [
      restoreBraces(text, schema) && text,
      /^[^`]*```\w*\s([^`]*)```[^`]*$/.exec(text)?.[1]?.trim(),
      /^\s*`([^`]*)`\s*$/.exec(text)?.[1]?.trim(),
      removePreface(text),
      text,
    ].find((part) => part && isContainer(part, schema));
    // Text after an array may be one more item.
    if (json && (text === reply || !json.startsWith('['))) return json;
  }
  return reply;
}

function removePreface(text: string): string | undefined {
  const preface =
    /^\s*(?:json\s|\p{L}(?:[^[\]{}"“”‘`´'’:#/]|(?<=\p{L})['’](?=\p{L}))*(?::|!|\s(?=```)))\s*/iu.exec(
      text,
    )?.[0];
  if (!preface) return undefined;
  const json = text.slice(preface.length);
  // `profile: {"a": 1}` may be a key that lost the braces around it.
  const isKey =
    json.startsWith('{') && /^\S+:[ \t]*$/.test(preface.trimStart());
  return isKey ? undefined : json;
}

/**
 * Drop the extra commas in `[1,,2]`, which jsonrepair reads as `[[1], 2]`, and
 * put objects that follow each other on separate lines, where it reads them.
 */
export function separateValues(text: string): string {
  const pattern = new RegExp(
    String.raw`${COMMENTS_AND_STRINGS.source}|(?<commas>,(?:\s*,)+)|(?<objects>\}[ \t]*(?=\{\s*\S))`,
    COMMENTS_AND_STRINGS.flags,
  );
  return text.replaceAll(pattern, (match, ...rest) => {
    const { commas, objects } = rest.at(-1) as Record<string, string>;
    if (commas) return ',';
    return objects ? '}\n' : match;
  });
}

/**
 * Put back both braces around `scores: [1, 2]`, unless the key may be a lead-in
 * such as `Result: [1, 2]`. It is a key if it has quotes, if another key follows
 * or if the schema lists it. Without a schema, lowercase has to do.
 */
export function restoreBraces(
  text: string,
  schema: unknown,
): string | undefined {
  const body = unfence(text);
  const outline = outlineOf(body);
  let depth = 0;
  const topLevel = outline.replaceAll(/[[{]|[\]}]|[^[\]{}]+/g, (part) => {
    if (/[[{]/.test(part)) depth++;
    else if (/[\]}]/.test(part)) depth--;
    else if (depth === 0) return part;
    return '';
  });
  const hasMoreKeys = /,\s*(?:""|[\p{L}\p{N}_$-]+)\s*:/u.test(topLevel);
  // In `Answer: name: "John"` the first word is a lead-in.
  const key =
    /^(?:""|([\p{L}\p{N}_$-]+))\s*:(?!\s*(?:""|[\p{L}\p{N}_$-]+)\s*:)/u.exec(
      outline,
    );
  if (!key) return undefined;
  const [, name] = key;
  const isListed = (word: string) =>
    propertyNames(schema).has(word) ||
    (/^(?!json$)\p{Ll}/u.test(word) &&
      ['', [], {}].every((value) => matchesSchemaType(value, schema)));
  if (name && !hasMoreKeys && !isListed(name)) return undefined;
  const isBalanced =
    outline.split('{').length === outline.split('}').length &&
    outline.split('[').length === outline.split(']').length;
  // On its own line, or a comment at the end would hide the brace.
  return isBalanced ? `{${body}\n}` : undefined;
}

/**
 * Put back a missing opening bracket, which jsonrepair cannot do for objects.
 * Also takes the JSON out of a code fence, where it cannot do so for arrays or
 * drop an extra closing bracket.
 */
export function restoreOpeningBracket(text: string): string {
  const body = unfence(text);
  const outline = outlineOf(body);
  const count = (bracket: string) => outline.split(bracket).length;

  // `[1, 2]]` and `{"a": 1}]` have a closing bracket too many instead, which
  // jsonrepair handles.
  const hasExtraBracket =
    outline.startsWith('[') ||
    (outline.startsWith('{') &&
      /^[\s\]]*$/.test(outline.slice(firstValueLength(outline))));
  const missesBracket = !hasExtraBracket && count(']') > count('[');
  if (outline.endsWith(']') && missesBracket) return `[${body}`;
  // An object also has to start with a key.
  const startsWithKey = /^(?:""|[\p{L}\p{N}_$-]+)\s*:/u.test(outline);
  if (outline.endsWith('}') && count('}') > count('{') && startsWithKey) {
    return `{${body}`;
  }
  return body;
}
