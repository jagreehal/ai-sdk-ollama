/** Working with the numbers in JSON text without the rounding of `JSON.parse`. */

/** Replace the numbers in valid JSON text, but not those inside strings. */
export function replaceNumbers(
  text: string,
  replace: (number: string) => string,
): string {
  return text.replaceAll(/"(?:[^"\\]+|\\.)*"|-?\d[\d.eE+-]*/g, (token) =>
    token.startsWith('"') ? token : replace(token),
  );
}

/**
 * Reshape valid JSON text, keeping every number as written. Parsing numbers
 * would round large integers and lose -0 and 1e999, so they travel as strings
 * that start with a marker found nowhere else in the JSON.
 */
export function reshapeJSONText(
  text: string,
  reshape: (value: unknown) => unknown,
): string {
  // Search the serialized form, where escapes cannot hide the marker.
  const taken = new Set(JSON.stringify(JSON.parse(text)).match(/#\d+:/g));
  let id = 0;
  while (taken.has(`#${id}:`)) id++;
  const marker = `#${id}:`;

  const marked = replaceNumbers(text, (number) => `"${marker}${number}"`);
  return JSON.stringify(reshape(JSON.parse(marked))).replaceAll(
    new RegExp(`"${marker}([^"]*)"`, 'g'),
    '$1',
  );
}

/** Whether JSON number text is a whole number before any rounding. */
export function isWholeNumber(text: string): boolean {
  const [, whole = '', fraction = '', exponent = '0'] =
    /^-?(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text.trim()) ?? [];
  const digits = whole + fraction;
  let end = digits.length;
  while (digits[end - 1] === '0') end--;
  // `end` digits remain, and the decimal point falls after this many of them.
  return end === 0 || whole.length + Number(exponent) >= end;
}

/**
 * Parse JSON for checking its types. Parsing rounds `9007199254740993.5` to a
 * whole number, so any other fraction takes its place.
 */
export function parseKeepingFractions(text: string): unknown {
  return JSON.parse(
    replaceNumbers(text, (number) => (isWholeNumber(number) ? number : '0.5')),
  );
}
