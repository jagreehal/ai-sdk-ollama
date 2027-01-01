/**
 * Property test: write a known value as messy JSON, and expect the repair to
 * give that value back. Add to the generators when a new kind of damage is found.
 * To search further: `REPAIR_RUNS=60000 npx vitest run json-text-repair.property`.
 */
import { describe, expect, it } from 'vitest';
import { jsonrepair } from 'jsonrepair';
import { cascadeRepairText, parseJSONWithRepair } from './json-text-repair';

const RUNS = Number(process.env.REPAIR_RUNS ?? 3000);

/** Seeded, so that a failure can be repeated. */
function createRandom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const int = (max: number) => Math.floor(next() * max);
  const pick = <T>(items: readonly T[]): T => items[int(items.length)]!;
  const words = (items: readonly string[], max: number) =>
    Array.from({ length: 1 + int(max) }, () => pick(items)).join('');
  return { int, pick, words, chance: (p: number) => next() < p };
}
type Random = ReturnType<typeof createRandom>;

// Everything the bracket and comment scanner has to tell apart.
const TEXT = [
  'red',
  'é',
  '5',
  ' ',
  ' # ',
  '#fff',
  '# ',
  '[',
  ']',
  '{',
  '}',
  ',',
  ':',
  ' // ',
  '/* ',
  'http://a.b',
];
const COMMENT_TEXT = [...TEXT, '"', "'", "it's", '“', '’', '`', ' "x" '];
const QUOTES = ['""', "''", '“”', '‘’', '``', '´´', '“"'] as const;

/** A value, how to write it cleanly, and how to write it with comments. */
type Sample = {
  value: unknown;
  clean: string;
  messy: string;
  /** Has no quotes, so a comment right after it would read as part of it. */
  isBare?: boolean;
};

function comment(random: Random): string {
  let text = random.words(COMMENT_TEXT, 4);
  // An odd `"` may be the end of a string with a stray quote: `["5" # wide", 2]`.
  if (/[^\s#]"\s*[,:\]}][^"]*$/.test(text)) text += ' x "y" z';
  const end = random.pick(['\n', '\r\n', '\r']);
  return random.pick([
    ` # ${text}${end}`,
    ` // ${text}${end}`,
    ` /* ${text.replaceAll('*/', '')} */ `,
  ]);
}

function scalar(random: Random): Sample {
  if (random.chance(0.4)) {
    const value = random.pick([0, 1, -2.5, true, false, null]);
    return { value, clean: String(value), messy: String(value) };
  }
  if (random.chance(0.1)) {
    const value = random.pick(['red', 'dark red']);
    return { value, clean: value, messy: value, isBare: true };
  }
  return text(random);
}

function text(random: Random): Sample {
  const value = random.words(TEXT, 4);
  const [open, close] = random.pick(QUOTES);
  const escaped = random.chance(0.3);
  const written = value.replaceAll(/./g, (char) =>
    escaped && random.chance(0.3) ? escape(random, char) : char,
  );
  const clean = open! + written + close!;
  return { value, clean, messy: clean };
}

/** Another way to write a character that means the same. */
function escape(random: Random, char: string): string {
  const code = char.codePointAt(0)!.toString(16).padStart(4, '0');
  return random.pick([
    String.raw`\u${code}`,
    String.raw`\u${code.toUpperCase()}`,
    char === '/' ? String.raw`\/` : char,
  ]);
}

function container(random: Random, depth: number): Sample {
  const isArray = random.chance(0.5);
  const gap = (): string =>
    random.chance(0.25) ? comment(random) + gap() : '';
  const items = Array.from({ length: 1 + random.int(3) }, () =>
    depth > 0 && random.chance(0.3)
      ? container(random, depth - 1)
      : scalar(random),
  );
  const keys = items.map((_, i) => `${random.pick(['k', 'clé'])}${i}`);
  const quote = random.pick(['"', "'", '']);
  const write = (style: 'clean' | 'messy', space: () => string) =>
    items
      .map((item, i) => {
        const key = isArray ? '' : `${quote}${keys[i]}${quote}:${space()}`;
        // Right after a value, a `#` comment needs no space.
        const after = item.isBare ? '' : space().replace(/^ # /, ' #');
        return space() + key + item[style] + after;
      })
      .join(',');
  const [open, close] = isArray ? '[]' : '{}';
  return {
    value: isArray
      ? items.map((item) => item.value)
      : Object.fromEntries(items.map((item, i) => [keys[i], item.value])),
    clean: open + write('clean', () => '') + close,
    messy: open + write('messy', gap) + (random.chance(0.3) ? ',' : '') + close,
  };
}

function damage(random: Random, { messy, value }: Sample): string {
  const trailing = random.chance(0.3) ? comment(random) : '';
  // `[1], 2]` and `{"a": 1}]` may miss a first bracket or have one too many.
  const first: unknown = Array.isArray(value) ? value[0] : undefined;
  const isAmbiguous =
    Array.isArray(first) ||
    (typeof first === 'object' && (value as unknown[]).length === 1);
  const text = random.pick([
    messy,
    isAmbiguous ? messy : messy.slice(1), // missing opening bracket
    messy + messy.at(-1), // one closing bracket too many
    messy + random.pick([']', '}']),
  ]);
  return random.chance(0.2)
    ? `\`\`\`json\n${text}${trailing}\n\`\`\``
    : text + trailing;
}

const parse = (text: string | null): unknown => {
  try {
    return JSON.parse(text!);
  } catch {
    return undefined;
  }
};
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const repairAlone = (text: string) => {
  try {
    return parse(jsonrepair(text));
  } catch {
    return undefined;
  }
};

describe('repairing generated replies', () => {
  it('gives back a fenced string', async () => {
    for (let seed = 1; seed <= RUNS; seed++) {
      const { value, clean } = text(createRandom(seed));
      if (!same(repairAlone(clean), value)) continue;
      // JSON inside a string is unwrapped on purpose.
      if (typeof parse(value as string) === 'object') continue;

      const reply = `\`\`\`json\n${clean}\n\`\`\``;
      const { data } = await parseJSONWithRepair(reply, cascadeRepairText);
      expect({ seed, reply, data }).toEqual({ seed, reply, data: value });
    }
  }, 120_000);

  it('gives back the value after a lead-in', async () => {
    for (let seed = 1; seed <= RUNS; seed++) {
      const random = createRandom(seed);
      const { value, clean, messy } = container(random, 1);
      if (!same(repairAlone(clean), value)) continue;

      const preface = random.pick([
        'Here is the JSON:',
        "Sure, here's it:",
        'Result:\n',
      ]);
      const reply = `${preface}${random.pick([' ', '\n'])}${messy}`;
      const { data } = await parseJSONWithRepair(reply, cascadeRepairText);
      expect({ seed, reply, data }).toEqual({ seed, reply, data: value });
    }
  }, 120_000);

  it('does not make prose part of the value', async () => {
    for (let seed = 1; seed <= RUNS; seed++) {
      const random = createRandom(seed);
      const { value, clean } = container(random, 1);
      if (!same(repairAlone(clean), value)) continue;

      const prose = random.pick([
        'Hope this helps',
        'Sorry, that is all.',
        '"Hope this helps," it said.',
      ]);
      const reply = random.pick([`${clean}\n${prose}`, `${prose}\n${clean}`]);
      const result = await parseJSONWithRepair(reply, cascadeRepairText);
      const isAccepted = result.success && !same(result.data, value);
      expect({ seed, reply, isAccepted }).toEqual({
        seed,
        reply,
        isAccepted: false,
      });
    }
  }, 120_000);

  it('gives back the value that was written', async () => {
    const failures: unknown[] = [];
    let checked = 0;
    for (let seed = 1; seed <= RUNS; seed++) {
      const random = createRandom(seed);
      const sample = container(random, 1);
      const reply = damage(random, sample);
      // Skip strings that jsonrepair misreads even in an undamaged reply.
      if (!same(repairAlone(sample.clean), sample.value)) continue;
      checked++;

      const { data } = await parseJSONWithRepair(reply, cascadeRepairText);
      if (!same(data, sample.value)) {
        failures.push({ seed, reply, expected: sample.value, actual: data });
      }
    }

    expect(checked).toBeGreaterThan(RUNS / 2);
    failures.sort(
      (a, b) => JSON.stringify(a).length - JSON.stringify(b).length,
    );
    expect(failures.slice(0, 5)).toEqual([]);
  }, 120_000);
});
