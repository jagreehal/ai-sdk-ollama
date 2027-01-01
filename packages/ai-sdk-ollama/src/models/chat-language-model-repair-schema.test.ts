import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JSONSchema7 } from '@ai-sdk/provider';
import {
  cascadeRepairText,
  parseJSONWithRepair,
} from '../utils/json-text-repair';
import { generateText, mockChat } from './chat-language-model.test-helpers';

describe('JSON replies of another shape than the schema', () => {
  beforeEach(() => vi.clearAllMocks());

  it('preserves JSON-looking strings allowed by an anyOf schema', async () => {
    const value = '{"name":"John","age":30}';
    const text = await generateText(JSON.stringify(value), undefined, {
      anyOf: [{ type: 'string' }, { type: 'null' }],
    });
    expect(JSON.parse(text!)).toBe(value);
  });

  it('returns a repaired false value for a boolean schema', async () => {
    const text = await generateText('```json\nfalse\n```', undefined, {
      type: 'boolean',
    });
    expect(text).toBe('false');
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it('preserves integer digits when wrapping a raw array', async () => {
    const text = await generateText('[9007199254740993]', undefined, {
      type: 'object',
      properties: { elements: { type: 'array', items: { type: 'integer' } } },
      required: ['elements'],
    });
    expect(text).toMatch(/\[\s*9007199254740993\s*\]/);
  });

  it('preserves strings that start with a NUL when wrapping a raw array', async () => {
    const elements = ['\u000042', 42];
    const text = await generateText(JSON.stringify(elements), undefined, {
      type: 'object',
      properties: { elements: { type: 'array' } },
      required: ['elements'],
    });
    expect(JSON.parse(text!)).toEqual({ elements });
  });

  it.each([
    ['a wrapped array', '[-0, 1e999, -1e999]', 'object'],
    ['an unwrapped array', '{"items": [-0, 1e999, -1e999]}', 'array'],
  ] as const)('keeps number values in %s', async (_name, reply, type) => {
    const text = await generateText(reply, undefined, {
      type,
      ...(type === 'object' && { properties: { elements: { type: 'array' } } }),
    });
    const numbers = [-0, Infinity, -Infinity];
    expect(JSON.parse(text!)).toEqual(
      type === 'object' ? { elements: numbers } : numbers,
    );
  });

  it.each([
    ['{"items": [9007199254740993, 1.50]}', '[9007199254740993,1.50]'],
    ['{"0": 9007199254740993, "2": -0}', '[9007199254740993,null,-0]'],
    [
      String.raw`{"id": 9007199254740993, "note": "\"7\", 8 \\"}`,
      String.raw`[{"id":9007199254740993,"note":"\"7\", 8 \\"}]`,
    ],
  ])('keeps digits and strings when reshaping %s', async (reply, expected) => {
    expect(await generateText(reply, undefined, { type: 'array' })).toBe(
      expected,
    );
  });

  it('keeps digits when unwrapping a single object', async () => {
    expect(await generateText('[{"age": 9007199254740993}]')).toBe(
      '{"age":9007199254740993}',
    );
  });

  it('does not reshape a raw array when text repair is disabled', async () => {
    const text = await generateText(
      '[1]',
      { objectGenerationOptions: { enableTextRepair: false } },
      { type: 'object', properties: { elements: { type: 'array' } } },
    );
    expect(text).toBe('[1]');
  });

  it.each<JSONSchema7>([
    { oneOf: [{ type: 'null' }, { anyOf: [{ type: 'string' }] }] },
    { $ref: '#/definitions/text', definitions: { text: { type: 'string' } } },
    { enum: ['{"name":"John"}'] },
    { const: '{"name":"John"}' },
    {},
  ])('leaves a string that contains JSON alone for %j', async (schema) => {
    const reply = JSON.stringify('{"name":"John"}');
    expect(await generateText(reply, undefined, schema)).toBe(reply);
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it.each<JSONSchema7>([
    { anyOf: [{ type: 'object' }, { type: ['array', 'null'] }] },
    { allOf: [{ type: 'object' }, { required: ['name'] }] },
  ])('unwraps double-encoded JSON when %j excludes strings', async (schema) => {
    const text = await generateText(
      JSON.stringify('{"name":"John"}'),
      undefined,
      schema,
    );
    expect(text).toBe('{"name":"John"}');
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it.each<[string, number, JSONSchema7]>([
    ['[1]', 3, { oneOf: [{ type: 'null' }, { anyOf: [{ type: 'object' }] }] }],
    ['[1]', 3, { allOf: [{ type: 'object' }, {}] }],
    ['1.5', 3, { anyOf: [{ type: 'integer' }, { type: 'null' }] }],
    ['null', 1, { anyOf: [{ type: 'object' }, { type: 'null' }] }],
    ['{"a":1}', 1, { anyOf: [{ type: 'array' }, { type: 'object' }] }],
    ['7', 1, { anyOf: [{ type: 'string' }, { type: ['integer', 'null'] }] }],
    ['[1]', 1, { $ref: '#/definitions/list' }],
  ])('asks for %s %i time(s) under %j', async (reply, calls, schema) => {
    expect(await generateText(reply, undefined, schema)).toBe(reply);
    expect(mockChat).toHaveBeenCalledTimes(calls);
  });

  it.each<[boolean, JSONSchema7]>([
    [true, { allOf: [{}, { anyOf: [{ type: 'object' }, { type: 'null' }] }] }],
    [true, { type: ['string', 'object'], allOf: [{ type: 'object' }] }],
    [false, { allOf: [{ type: 'string' }, {}] }],
    [false, { allOf: [{ $ref: '#/definitions/text' }] }],
  ])('unwraps double-encoded JSON (%s) under %j', async (unwraps, schema) => {
    const json = '{"name":"John"}';
    const reply = JSON.stringify(json);
    expect(await generateText(reply, undefined, schema)).toBe(
      unwraps ? json : reply,
    );
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it.each<[string, JSONSchema7]>([
    ['Sorry, I cannot, really', { type: 'array' }],
    [
      'Sorry, I cannot, really',
      { properties: { elements: {} }, type: 'object' },
    ],
    ['Sorry, I cannot, really', {}],
    ['I cannot help with that.', {}],
  ])(
    'does not make data out of the prose %j under %j',
    async (reply, schema) => {
      expect(await generateText(reply, undefined, schema)).toBe(reply);
      expect(mockChat).toHaveBeenCalledTimes(3);
    },
  );

  it.each([
    [String.raw`"ab\u0063"`, 'abc'],
    [String.raw`"caf\u00E9 \ud83d\ude00"`, 'café 😀'],
    [String.raw`"a\/b"`, 'a/b'],
    [String.raw`"\d red"`, 'd red'],
    ['"foo" + "bar"', 'foobar'],
    [String.raw`"\u0061", "b"`, ['a', 'b']],
  ])(
    'repairs the fenced string %j without a schema',
    async (json, expected) => {
      const reply = `\`\`\`json\n${json}\n\`\`\``;
      const { data } = await parseJSONWithRepair(reply, cascadeRepairText);
      expect(data).toEqual(expected);
    },
  );

  describe('combined schemas with references', () => {
    const person = {
      definitions: {
        person: { type: 'object' },
        list: { type: 'object', properties: { elements: { type: 'array' } } },
        loop: { $ref: '#/definitions/loop' },
      },
    } as const;

    const list = {
      type: 'object',
      properties: { elements: { type: 'array' } },
    };

    it.each<[string, number, JSONSchema7]>([
      ['[1]', 3, { ...person, $ref: '#/definitions/person' }],
      [
        '[1]',
        3,
        {
          $ref: '#/definitions/person%20record',
          definitions: { 'person record': { type: 'object' } },
        },
      ],
      [
        '[1]',
        3,
        {
          $ref: '#/definitions/100%',
          definitions: { '100%': { type: 'object' } },
        },
      ],
      // An anchor it cannot look up matches everything.
      ['[1]', 1, { anyOf: [{ $ref: '#person' }, { type: 'object' }] }],
      ['{"a":1}', 1, { ...person, $ref: '#/definitions/person' }],
      ['[1]', 1, { ...person, $ref: '#/definitions/loop' }],
      ['[1]', 3, { enum: ['red', null] }],
      ['null', 1, { enum: ['red', null] }],
      ['[1]', 3, { const: 'red' }],
    ])('asks for %s %i time(s) under %j', async (reply, calls, schema) => {
      expect(await generateText(reply, undefined, schema)).toBe(reply);
      expect(mockChat).toHaveBeenCalledTimes(calls);
    });

    it.each<JSONSchema7>([
      { anyOf: [{ type: 'null' }, list as JSONSchema7] },
      {
        allOf: [
          { type: 'object' },
          { properties: list.properties } as JSONSchema7,
        ],
      },
      { ...person, $ref: '#/definitions/list' },
      { ...(list as JSONSchema7), type: ['object', 'null'] },
    ])('wraps a raw array under %j', async (schema) => {
      expect(await generateText('[9007199254740993]', undefined, schema)).toBe(
        '{"elements":[9007199254740993]}',
      );
    });
  });

  it('preserves a refusal when an object-or-string schema permits strings', async () => {
    const reply = 'I cannot provide that.';
    const text = await generateText(reply, undefined, {
      type: ['object', 'string'],
    });
    expect(text).toBe(reply);
  });

  it('accepts the referenced type when a Draft 7 ref has a type sibling', async () => {
    const schema: JSONSchema7 = {
      $schema: 'http://json-schema.org/draft-07/schema#',
      $ref: '#/definitions/profile',
      type: 'string',
      definitions: { profile: { type: 'object' } },
    };
    expect(await generateText('{"name":"John",}', undefined, schema)).toBe(
      '{"name":"John"}',
    );
  });

  it('preserves prose when a string-or-number schema permits strings', async () => {
    const reply = 'I cannot provide that.';
    const text = await generateText(reply, undefined, {
      type: ['string', 'number'],
    });
    expect(text).toBe(reply);
  });

  it('copes with schemas that combine many alternatives', async () => {
    const list = { type: 'object', properties: { elements: {} } } as const;
    const either = { anyOf: [{ type: 'object' as const }, list] };
    const names = Array.from({ length: 30 }, (_, i) => `n${i}`);
    const all = names.map((name) => ({ $ref: `#/definitions/${name}` }));
    for (const schema of [
      { allOf: Array.from({ length: 30 }, () => either) },
      {
        $ref: '#/definitions/n0',
        definitions: Object.fromEntries(
          names.map((name) => [name, { anyOf: [...all, list] }]),
        ),
      },
    ] satisfies JSONSchema7[]) {
      expect(await generateText('[1]', undefined, schema)).toBeDefined();
    }
  });

  it('does not build a huge array from one large index', async () => {
    const text = await generateText('{"1000000000":"only"}', undefined, {
      type: 'array',
    });
    expect(text).toBe('[{"1000000000":"only"}]');
  });

  it('preserves both fields when numeric keys map to the same index', async () => {
    const reply = '{"0":"first","00":"second"}';
    const text = await generateText(reply, undefined, { type: 'array' });
    expect(JSON.parse(text!)).toEqual([{ '0': 'first', '00': 'second' }]);
  });

  it('does not return an object fallback for a boolean-or-null schema', async () => {
    vi.clearAllMocks();
    const text = await generateText('', undefined, {
      anyOf: [{ type: 'boolean' }, { type: 'null' }],
    });
    expect(text).toBeUndefined();
  });

  it.each([
    ['Here is the array:\n[red, blue]', ['red', 'blue']],
    ['Here is the array: [red, blue]', ['red', 'blue']],
    ['Here you go:\n[1, 2,]', [1, 2]],
    ["Sure, here's the array:\n```json\n[red, 'blue']\n```", ['red', 'blue']],
    ['Here is the JSON: {name: John,}', { name: 'John' }],
    ['tags: [1, 2]}', { tags: [1, 2] }],
    ['profile: {name: John}', { profile: { name: 'John' } }],
    ['a: x, items: [red]', { a: 'x', items: ['red'] }],
    ['Result: [red, blue]', ['red', 'blue']],
    ['Result:\n{name: John,}', { name: 'John' }],
  ])('repairs the JSON after the lead-in of %j', async (reply, expected) => {
    const { data } = await parseJSONWithRepair(reply, cascadeRepairText);
    expect(data).toEqual(expected);
  });

  it('keeps sibling fields when repairing a single object returned for an array', async () => {
    const reply = '{"name":"John","data":[1,2]}';
    const text = await generateText(reply, undefined, {
      type: 'array',
      items: { type: 'object', required: ['name'] },
    });
    expect(JSON.parse(text!)).toEqual([{ name: 'John', data: [1, 2] }]);
  });

  it('unwraps a numeric array without changing the shape during serialization', async () => {
    const text = await generateText('{"items":[9007199254740993]}', undefined, {
      type: 'array',
      items: { type: 'integer' },
    });
    expect(text).toBe('[9007199254740993]');
  });

  it('keeps a complete array item whose required fields are declared in allOf', async () => {
    const reply = '{"name":"John","items":[]}';
    const text = await generateText(reply, undefined, {
      type: 'array',
      items: {
        allOf: [{ type: 'object' }, { required: ['name'] }],
      },
    });
    expect(JSON.parse(text!)).toEqual([{ name: 'John', items: [] }]);
  });

  it('unwraps a singleton object when its elements field is a string', async () => {
    const text = await generateText('[{"elements":"Hydrogen"}]', undefined, {
      type: 'object',
      properties: { elements: { type: 'string' } },
      required: ['elements'],
    });
    expect(JSON.parse(text!)).toEqual({ elements: 'Hydrogen' });
  });

  it('keeps distinct array item types when repairing an anyOf schema', async () => {
    const text = await generateText('{"items":[1,2]}', undefined, {
      anyOf: [
        { type: 'array', items: { type: 'number' } },
        { type: 'array', items: { type: 'string' } },
      ],
    });
    expect(JSON.parse(text!)).toEqual([1, 2]);
  });

  it('tries the numeric array alternative even when the string alternative comes first', async () => {
    const text = await generateText('{"items":[1,2]}', undefined, {
      anyOf: [
        { type: 'array', items: { type: 'string' } },
        { type: 'array', items: { type: 'number' } },
      ],
    });
    expect(text).toBe('[1,2]');
  });

  it('keeps the whole object when unwrapping would violate the tuple schema', async () => {
    const text = await generateText('{"items":[1],"name":"A"}', undefined, {
      type: 'array',
      items: [{ type: 'object' }],
      additionalItems: false,
    });
    expect(JSON.parse(text!)).toEqual([{ items: [1], name: 'A' }]);
  });

  it('keeps the whole object when unwrapping would violate an allOf item schema', async () => {
    const reply = '{"items":[1],"name":"A"}';
    const text = await generateText(reply, undefined, {
      type: 'array',
      allOf: [{ items: { type: 'object' } }, { items: {} }],
    });
    expect(JSON.parse(text!)).toEqual([JSON.parse(reply)]);
  });

  it('checks a repeated required-field reference in each schema branch', async () => {
    const text = await generateText(
      '{"name":"A","items":[{"name":"B","id":1}]}',
      undefined,
      {
        type: 'array',
        definitions: {
          named: { required: ['name'] },
          identified: { required: ['id'] },
        },
        items: {
          type: 'object',
          allOf: [
            {
              anyOf: [
                { $ref: '#/definitions/named' },
                { $ref: '#/definitions/identified' },
              ],
            },
            { $ref: '#/definitions/identified' },
          ],
        },
      },
    );
    expect(JSON.parse(text!)).toEqual([{ name: 'B', id: 1 }]);
  });

  it('checks required item fields against own properties', async () => {
    const text = await generateText(
      '{"items":[{"constructor":"A"}]}',
      undefined,
      {
        type: 'array',
        items: { type: 'object', required: ['constructor'] },
      },
    );
    expect(JSON.parse(text!)).toEqual([{ constructor: 'A' }]);
  });

  it('unwraps a tuple whose items each fit their own schema', async () => {
    const text = await generateText('{"items":["A",1]}', undefined, {
      type: 'array',
      items: [{ type: 'string' }, { type: 'number' }],
    });
    expect(text).toBe('["A",1]');
  });

  it.each([false, { type: 'string' }] as const)(
    'keeps the whole object when a wrapped tuple violates additionalItems: %j',
    async (additionalItems) => {
      const text = await generateText(
        '{"items":[{"name":"A"},2],"name":"B"}',
        undefined,
        { type: 'array', items: [{ type: 'object' }], additionalItems },
      );
      expect(JSON.parse(text!)).toEqual([
        { items: [{ name: 'A' }, 2], name: 'B' },
      ]);
    },
  );

  it.each<[string, JSONSchema7, unknown]>([
    [
      '{"items":[1]}',
      {
        allOf: [
          { type: 'array', items: { type: ['object', 'string'] } },
          { type: 'array', items: { type: ['object', 'number'] } },
        ],
      },
      [{ items: [1] }],
    ],
    [
      '{"items":[{"a":1}],"count":1}',
      { allOf: [{ type: 'array', items: { type: 'object' } }, { items: {} }] },
      [{ a: 1 }],
    ],
    [
      '{"name":"A","items":[{}]}',
      {
        allOf: [
          { type: 'array', items: { required: ['name'] } },
          { type: 'array', items: {} },
        ],
      },
      [{ name: 'A', items: [{}] }],
    ],
    [
      '{"0":1}',
      { allOf: [{ type: 'array', items: { type: 'object' } }, { items: {} }] },
      [{ '0': 1 }],
    ],
    [
      '[{"elements":"Hydrogen"}]',
      {
        allOf: [
          { type: 'object', properties: { elements: { type: 'string' } } },
          { type: 'object', properties: { elements: {} } },
        ],
      },
      { elements: 'Hydrogen' },
    ],
  ])('fits %s to every branch of allOf', async (reply, schema, expected) => {
    const text = await generateText(reply, undefined, schema);
    expect(JSON.parse(text!)).toEqual(expected);
  });

  it('keeps the object when unwrapping would admit a rounded fraction as an integer item', async () => {
    vi.mocked(mockChat).mockReset();
    const reply = '{"items":[9007199254740993.5]}';
    const text = await generateText(reply, undefined, {
      type: 'array',
      items: { type: ['integer', 'object'] },
    });
    expect(text).toBe(`[${reply}]`);
  });

  it('unwraps an array when a non-object item branch declares required keys', async () => {
    const text = await generateText('{"items":[42]}', undefined, {
      type: 'array',
      items: {
        anyOf: [
          { type: 'number', required: ['items'] },
          { type: 'object', required: ['name'] },
        ],
      },
    });
    expect(text).toBe('[42]');
  });

  it('keeps a singleton object when wrapping it would violate the elements item type', async () => {
    const reply = '{"elements":[42]}';
    const text = await generateText(`[${reply}]`, undefined, {
      type: 'object',
      properties: { elements: { type: 'array', items: { type: 'number' } } },
      required: ['elements'],
    });
    expect(text).toBe(reply);
  });

  it('unwraps an array when the outer object has a required field of the wrong type', async () => {
    vi.mocked(mockChat).mockReset();
    const text = await generateText('{"data":[{"data":"John"}]}', undefined, {
      type: 'array',
      items: {
        type: 'object',
        required: ['data'],
        properties: { data: { type: 'string' } },
      },
    });
    expect(JSON.parse(text!)).toEqual([{ data: 'John' }]);
  });

  it('does not take a lead-in for a key', async () => {
    const text = await generateText('Result: [1, 2]', undefined, {
      type: 'object',
      properties: { elements: { type: 'array' } },
    });
    expect(JSON.parse(text!)).toEqual({ elements: [1, 2] });
  });

  it.each<[string, JSONSchema7]>([
    ['["name": "John"]', { type: 'array', items: { type: 'object' } }],
    [
      '{"a": 1}{"b": 2}',
      { properties: { a: { type: 'number' } }, type: 'object' },
    ],
  ])('returns %j as written when it does not fit', async (reply, schema) => {
    expect(await generateText(reply, undefined, schema)).toBe(reply);
  });

  it.each(['anyOf', 'oneOf'] as const)(
    'puts the braces back around a key from any part of %s',
    async (kind) => {
      const object = (key: string): JSONSchema7 => ({
        type: 'object',
        properties: { [key]: { type: 'array' } },
      });
      for (const options of [
        [object('scores'), object('tags')],
        [object('scores'), { type: 'array' } as const],
      ]) {
        const schema = { [kind]: options };
        const text = await generateText('scores: [1, 2]', undefined, schema);
        expect(JSON.parse(text!)).toEqual({ scores: [1, 2] });
      }
    },
  );

  it('keeps every key when JSON without a schema lost its braces', async () => {
    const { data } = await parseJSONWithRepair(
      'scores: [1, 2], name: "A"',
      cascadeRepairText,
    );
    expect(data).toEqual({ scores: [1, 2], name: 'A' });
  });

  it.each<[string, unknown]>([
    ['"first name": "John", "age": 30', { 'first name': 'John', age: 30 }],
    ['"foo.bar": 1', { 'foo.bar': 1 }],
    ['profile: {"name":"John"}', { profile: { name: 'John' } }],
    ['items: [1, 2]', { items: [1, 2] }],
    ['Result: [1, 2]', [1, 2]],
  ])(
    'tells the key from a lead-in in %j without a schema',
    async (reply, value) => {
      const { data } = await parseJSONWithRepair(reply, cascadeRepairText);
      expect(data).toEqual(value);
    },
  );

  it('takes the fields the schema asks for out of an unknown key', async () => {
    const text = await generateText('profile: {"name":"John","age":30}');
    expect(JSON.parse(text!)).toEqual({ name: 'John', age: 30 });
  });

  it.each<[string, JSONSchema7]>([
    ['["name": "John"]', { type: 'array' }],
    ['[name: "John", age: 30]', { type: 'array' }],
    [
      '{"people": ["name": "John"]}',
      { type: 'object', properties: { people: { type: 'array' } } },
    ],
  ])('does not read the key in %s as a string', async (reply, schema) => {
    expect(await generateText(reply, undefined, schema)).toBe(reply);
  });

  it.each(['{"a": 1}\nHope this helps', 'Sure!\n{"a": 1}'])(
    'wraps only the object in %j when an array is expected',
    async (reply) => {
      const text = await generateText(reply, undefined, { type: 'array' });
      expect(JSON.parse(text!)).toEqual([{ a: 1 }]);
    },
  );

  it('keeps a string that looks like damaged JSON without a schema', async () => {
    const { data } = await parseJSONWithRepair('"[1,]"', cascadeRepairText);
    expect(data).toBe('[1,]');
  });

  it.each(['[9007199254740993.5,]', '[1e-999,]'])(
    'does not accept the fraction in %s as an integer',
    async (reply) => {
      const schema: JSONSchema7 = { type: 'array', items: { type: 'integer' } };
      expect(await generateText(reply, undefined, schema)).toBe(reply);
    },
  );

  const person: JSONSchema7 = { type: 'object', required: ['name'] };

  it.each<[string, JSONSchema7, string]>([
    ['{"count":1,"items":[{"name":"A"}]}', person, '[{"name":"A"}]'],
    ['{"name":"A","items":[]}', person, '[{"name":"A","items":[]}]'],
    ['{"data":["a"]}', {}, '["a"]'],
    ['{"data":[1]}', person, '[{"data":[1]}]'],
    [
      '{"name":"A","data":[{}]}',
      { $ref: '#/definitions/p' },
      '[{"name":"A","data":[{}]}]',
    ],
  ])('turns %s into an array of %j', async (reply, items, expected) => {
    const text = await generateText(reply, undefined, {
      type: 'array',
      items,
      definitions: { p: person },
    });
    expect(text).toBe(expected);
  });

  it.each<[string, JSONSchema7]>([
    ['[{"name":"A","items":[]}]', { anyOf: [{ type: 'null' }, person] }],
    ['[]', { anyOf: [{ required: ['a'] }, { required: ['b'] }] }],
  ])(
    'unwraps to %s only when no kind of item fits',
    async (expected, items) => {
      const text = await generateText('{"name":"A","items":[]}', undefined, {
        type: 'array',
        items,
      });
      expect(text).toBe(expected);
    },
  );
});
