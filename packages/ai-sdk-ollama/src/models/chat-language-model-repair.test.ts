import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatResponse } from 'ollama';
import type { JSONSchema7 } from '@ai-sdk/provider';
import {
  cascadeRepairText,
  parseJSONWithRepair,
} from '../utils/json-text-repair';
import {
  createModel,
  generateText,
  mockChat,
} from './chat-language-model.test-helpers';

describe('repaired JSON replies', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['trailing comma', '{"name": "John", "age": 30,}'],
    ['single quotes', "{'name': 'John', 'age': 30}"],
    ['code block', '```json\n{"name": "John", "age": 30}\n```'],
    ['missing brace', '{"name": "John", "age": 30'],
  ])('returns the repaired JSON for a %s', async (_name, reply) => {
    expect(JSON.parse((await generateText(reply))!)).toEqual({
      name: 'John',
      age: 30,
    });
  });

  it('returns the result of a custom repairText', async () => {
    const text = await generateText('John is 30', {
      objectGenerationOptions: {
        repairText: async () => '{"name":"John","age":30}',
      },
    });
    expect(text).toBe('{"name":"John","age":30}');
  });

  it('leaves double-encoded JSON alone when text repair is disabled', async () => {
    const reply = JSON.stringify('{"name":"John","age":30}');
    const text = await generateText(reply, {
      objectGenerationOptions: { enableTextRepair: false },
    });
    expect(text).toBe(reply);
  });

  it('preserves negative zero when repairing a numeric reply', async () => {
    const text = await generateText('```json\n-0\n```', undefined, {
      type: 'number',
    });
    expect(JSON.parse(text!)).toBe(-0);
  });

  it('preserves the digits of an integer in repaired JSON text', async () => {
    const text = await generateText(
      '```json\n9007199254740993\n```',
      undefined,
      {
        type: 'integer',
      },
    );
    expect(text).toBe('9007199254740993');
  });

  it.each(['{ "name": "John", "age": 30 }', 'I cannot help with that.'])(
    'leaves %s as the model wrote it',
    async (reply) => {
      expect(await generateText(reply)).toBe(reply);
    },
  );

  it('repairs a missing opening bracket before a nested array and an unquoted item', async () => {
    const text = await generateText('[1], red]', undefined, { type: 'array' });
    expect(JSON.parse(text!)).toEqual([[1], 'red']);
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['0', '0', 'integer', 1],
    ['```json\n0\n```', '0', 'integer', 1],
    ['```json\n7\n```', '7', ['integer', 'null'], 1],
    ['1.5', '1.5', 'integer', 3],
  ] as const)(
    'reads %j as %s for type %j in %i call(s)',
    async (reply, expected, type, calls) => {
      const text = await generateText(reply, undefined, {
        type: type as JSONSchema7['type'],
      });
      expect(text).toBe(expected);
      expect(mockChat).toHaveBeenCalledTimes(calls);
    },
  );

  it('does not turn an out-of-range number into null', async () => {
    const text = await generateText('{"name": "John", "age": 1e999,}');
    expect(JSON.parse(text!)).toEqual({ name: 'John', age: Infinity });
  });

  it.each([
    String.raw`{"#0:1": "#1:2", "k": "\u00232:3", "n": 4}`,
    String.raw`{"\u00001": "\u00002", "n": 4}`,
  ])(
    'does not mistake strings or property names for numbers in %s',
    async (reply) => {
      const text = await generateText(reply, undefined, { type: 'array' });
      expect(JSON.parse(text!)).toEqual([JSON.parse(reply)]);
    },
  );

  it.each(['string', ['string', 'null']] as const)(
    'accepts a string that contains JSON for type %j',
    async (type) => {
      const reply = JSON.stringify('{"name":"John"}');
      const text = await generateText(reply, undefined, {
        type: type as JSONSchema7['type'],
      });
      expect(text).toBe(reply);
      expect(mockChat).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['```json\n[1, 2,]\n```', [1, 2]],
    ['// numbers\n[1, 2,]', [1, 2]],
    ['callback([1, 2])', [1, 2]],
    ['1, 2]', [1, 2]],
    ['{"a": 1}\n{"a": 2}', [{ a: 1 }, { a: 2 }]],
  ])('still repairs the array in %j', async (reply, expected) => {
    const text = await generateText(reply, undefined, { type: 'array' });
    expect(JSON.parse(text!)).toEqual(expected);
  });

  describe('replies without a schema', () => {
    const generateJSON = async (
      message: Partial<ChatResponse['message']>,
      settings?: Parameters<typeof createModel>[0],
    ) => {
      vi.mocked(mockChat).mockResolvedValue({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content: '', ...message },
        done: true,
        done_reason: 'stop',
      } as unknown as ChatResponse as never);
      return createModel(settings).doGenerate({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
        responseFormat: { type: 'json' },
      });
    };

    it('repairs the reply and keeps the reasoning', async () => {
      const { content } = await generateJSON({
        content: '```json\n{"a": 1,}\n```',
        thinking: 'Hmm',
      });
      expect(content).toEqual([
        { type: 'reasoning', text: 'Hmm' },
        { type: 'text', text: '{"a": 1}' },
      ]);
    });

    it('does not invent a value for an empty reply', async () => {
      expect((await generateJSON({})).content).toEqual([]);
    });

    it('repairs a fenced JSON string with a Unicode escape', async () => {
      const { content } = await generateJSON({
        content: '```json\n"\\u0061"\n```',
      });
      expect(content[0]?.type).toBe('text');
      if (content[0]?.type === 'text') {
        expect(JSON.parse(content[0].text)).toBe('a');
      }
    });

    it('leaves the reply alone when text repair is disabled', async () => {
      const { content } = await generateJSON(
        { content: '{"a": 1,}' },
        { objectGenerationOptions: { enableTextRepair: false } },
      );
      expect(content).toEqual([{ type: 'text', text: '{"a": 1,}' }]);
    });
  });

  it.each([
    ['red, blue]', ['red', 'blue']],
    ['[red, blue', ['red', 'blue']],
    ['```json\n-1, "a", null]\n```', [-1, 'a', null]],
    [String.raw`'it\'s', 'a\nb', 2`, ["it's", 'a\nb', 2]],
    ['Here is the list: [1, 2]', [1, 2]],
  ])('repairs the damaged array %j', async (reply, expected) => {
    const text = await generateText(reply, undefined, { type: 'array' });
    expect(JSON.parse(text!)).toEqual(expected);
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it.each([
    '"No", she said, "never"',
    '42, sorry I cannot',
    'Sorry, see [1]',
    '[1, 2]\nHope this helps',
  ])('does not make an array out of %j', async (reply) => {
    expect(await generateText(reply, undefined, { type: 'array' })).toBe(reply);
    expect(mockChat).toHaveBeenCalledTimes(3);
  });

  it.each([
    '"name": "John", "age": 30}',
    "'name': 'John', 'age': 30}",
    'name: "John", age: 30}',
    '"name": "John", "age": 30} // profile',
    '```json\n"name": "John", "age": 30\n}\n```',
  ])('puts back the missing opening brace in %j', async (reply) => {
    expect(JSON.parse((await generateText(reply))!)).toEqual({
      name: 'John',
      age: 30,
    });
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it.each([
    '"name": "John", "age": 30} /* the "profile" { */',
    '// it\'s a {profile\n"name": "John", "age": 30}',
    '"name": "John", // first {\n"age": 30}',
    '"name": "John", "age":// comment {\n30}',
    '```json\n"name": "John", "age": 30} // profile\n```',
    '{"name": "John", "age": 30,} // }',
    '"name": "John", "age": 30} # profile {',
    '"name": "John", "age"://comment {\n30}',
    'name: "John", age:// comment {\n30}',
    'name: "John", age://comment {\n30}',
    '"name": "John", "age": 30} #profile {',
    '"name": "John", # first {\n"age": 30}',
    '{"name": "John", "age":# comment }\n30}',
    '{"name": "John" # first\n, "age": 30 # last }\n}',
    '# profile {\n{"name": "John", "age": 30}',
    'name: "John", age://comment {\n30}',
    '"name":/* { */"John", "age":// comment {\n30}',
  ])('ignores comments when looking for brackets in %j', async (reply) => {
    expect(JSON.parse((await generateText(reply))!)).toEqual({
      name: 'John',
      age: 30,
    });
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['1, 2] // list', [1, 2]],
    ['1, 2] # list', [1, 2]],
    ['#fff, 2]', ['#fff', 2]],
    ['[1, # one\n2]', [1, 2]],
    ['[1, # starts with a " quote\n2]', [1, 2]],
    ['[`red] # blue`, 2,]', ['red] # blue', 2]],
    ['[´red] # blue´, 2,]', ['red] # blue', 2]],
    ['[1, 2]]', [1, 2]],
    ['[1], [2]]', [[1], [2]]],
    ['```json\n{"a": 1}]\n```', [{ a: 1 }]],
    ['{"a": 1}, {"a": 2}]', [{ a: 1 }, { a: 2 }]],
    ['[“red] # blue", 2,]', ['red] # blue', 2]],
    ['[‘red’ # one ]\n, 2]', ['red', 2]],
    ['```json\n[1, # one\n2]\n```', [1, 2]],
    ['[true, null # two ]\n]', [true, null]],
    ['[C # 1, "# a", 2]', ['C # 1', '# a', 2]],
    ['[‘red] # blue’, 2,]', ['red] # blue', 2]],
    ['red, blue] /* "list" [ */', ['red', 'blue']],
    ['[1, 2,] // ]', [1, 2]],
    ['http://a.b, red]', ['http://a.b', 'red']],
  ])(
    'ignores comments when looking for brackets in %j',
    async (reply, expected) => {
      const text = await generateText(reply, undefined, { type: 'array' });
      expect(JSON.parse(text!)).toEqual(expected);
      expect(mockChat).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [String.raw`"name": "a \" {", "age": 30}`, { name: 'a " {', age: 30 }],
    ['“name”: “John {”, “age”: 30}', { name: 'John {', age: 30 }],
    ['{"name": "John }", "age": 30,}', { name: 'John }', age: 30 }],
    ['"age": 30, "name": "John {"}', { name: 'John {', age: 30 }],
    ['"age": 30, "name": "John {"} // c', { name: 'John {', age: 30 }],
    ['{,"name": "John {", "age": 30}', { name: 'John {', age: 30 }],
  ])('ignores brackets inside the strings of %j', async (reply, expected) => {
    expect(JSON.parse((await generateText(reply))!)).toEqual(expected);
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['"a [", 1]', ['a [', 1]],
    ['1, "a ["]', [1, 'a [']],
    ['["a]", 1,]', ['a]', 1]],
    ['"http://a.b", red]', ['http://a.b', 'red']],
  ])('ignores brackets inside the strings of %j', async (reply, expected) => {
    const text = await generateText(reply, undefined, { type: 'array' });
    expect(JSON.parse(text!)).toEqual(expected);
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it('ignores braces inside strings when restoring a missing opening brace', async () => {
    const text = await generateText('"name": "John {", "age": 30}');
    expect(JSON.parse(text!)).toEqual({ name: 'John {', age: 30 });
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it('does not turn trailing prose after a nested array into an item', async () => {
    const reply = '[[1], [2]]\nHope this helps';
    expect(await generateText(reply, undefined, { type: 'array' })).toBe(reply);
    expect(mockChat).toHaveBeenCalledTimes(3);
  });

  it('removes a hash comment with an unmatched quote before a comma', async () => {
    const reply = '{"name":"John" # measured in ", approximate\n,"age":30}';
    const { data } = await parseJSONWithRepair(reply, cascadeRepairText);
    expect(data).toEqual({ name: 'John', age: 30 });
  });

  it('removes a hash comment ending in a quotation mark', async () => {
    const reply = '{"name":"John" # measured in "\n,"age":30}';
    const { data } = await parseJSONWithRepair(reply, cascadeRepairText);
    expect(data).toEqual({ name: 'John', age: 30 });
  });

  it.each([['["5" # wide", 2,]', ['5" # wide', 2]]])(
    'keeps the string with a stray quote in %j',
    async (reply, expected) => {
      const { data } = await parseJSONWithRepair(reply, cascadeRepairText);
      expect(data).toEqual(expected);
    },
  );

  it('keeps a nonempty refusal when automatic text repair is disabled', async () => {
    const reply = 'I cannot provide a profile.';
    expect(
      await generateText(reply, {
        objectGenerationOptions: { enableTextRepair: false },
      }),
    ).toBe(reply);
  });

  it('keeps a refusal that a custom repair cannot read', async () => {
    const reply = 'I cannot provide a profile.';
    expect(
      await generateText(reply, {
        objectGenerationOptions: { repairText: async () => null },
      }),
    ).toBe(reply);
  });

  it('drops an extra closing square bracket after a fenced object', async () => {
    const reply = '```json\n{"name":"John"}]\n```';
    const { data } = await parseJSONWithRepair(reply, cascadeRepairText, {});
    expect(data).toEqual({ name: 'John' });
  });

  it('does not drop fields after a CR-terminated hash comment', async () => {
    const reply = '{"name":"John" # profile\r,"age":30}';
    expect(JSON.parse((await generateText(reply))!)).toEqual({
      name: 'John',
      age: 30,
    });
  });

  it('does not turn a hash comment after a block comment into an array item', async () => {
    const reply = '[1, /* first comment */ # second comment\n2]';
    expect(
      JSON.parse((await generateText(reply, undefined, { type: 'array' }))!),
    ).toEqual([1, 2]);
  });

  it('does not turn a quoted sign-off with attribution into an array item', async () => {
    const reply = '[1, 2]\n"Hope this helps," the assistant added.';
    const text = await generateText(reply, undefined, { type: 'array' });
    expect([reply, '[1, 2]']).toContain(text);
  });

  it.each([
    '{"a": "wait...", "b": "x,]", "c": "{k: 1}", "d": "a\u00A0b"} {',
    "{'a': 'wait...', 'b': 'x,]', 'c': '{k: 1}', 'd': 'a\u00A0b'} {",
  ])('leaves strings alone when jsonrepair gives up on %j', async (reply) => {
    const { data } = await parseJSONWithRepair(reply, cascadeRepairText);
    expect(data).toEqual({
      a: 'wait...',
      b: 'x,]',
      c: '{k: 1}',
      d: 'a\u00A0b',
    });
  });

  it('preserves a refusal when it contains an unmatched quote', async () => {
    const reply = 'I cannot provide a profile for "John.';
    expect(await generateText(reply)).toBe(reply);
  });

  it('removes a hash comment ending in a quote attached to a word', async () => {
    const { data } = await parseJSONWithRepair(
      '["John" # use the original label"\n, 30]',
      cascadeRepairText,
    );
    expect(data).toEqual(['John', 30]);
  });

  it('keeps apostrophes when the repair falls back to extracting the object', async () => {
    const reply = '{"name":"O\'Brien", "age":30} {';
    expect(JSON.parse((await generateText(reply))!)).toEqual({
      name: "O'Brien",
      age: 30,
    });
  });

  it('puts back the missing opening brace before a Unicode key', async () => {
    const reply = 'café: "open", age: 30}';
    expect(JSON.parse((await generateText(reply))!)).toEqual({
      café: 'open',
      age: 30,
    });
  });

  it.each([
    ['[1 #2, 3]', [1, '#2', 3]],
    ['["a", 1#2, 3]', ['a', '1#2', 3]],
    ['[1, 2] #two', [1, 2]],
  ])(
    'does not lose the values after the hash in %j',
    async (reply, expected) => {
      const { data } = await parseJSONWithRepair(reply, cascadeRepairText);
      expect(data).toEqual(expected);
    },
  );

  it.each(['10.50e1', '1e3', '-7.000', '0.0'])(
    'accepts the whole number %s',
    async (reply) => {
      expect(await generateText(reply, undefined, { type: 'integer' })).toBe(
        reply,
      );
      expect(mockChat).toHaveBeenCalledTimes(1);
    },
  );

  it('removes a hash comment after a number without a space', async () => {
    const { data } = await parseJSONWithRepair(
      '[1 #comment\n, #fff]',
      cascadeRepairText,
    );
    expect(data).toEqual([1, '#fff']);
  });

  it('removes a hash comment without a space after the hash', async () => {
    const { data } = await parseJSONWithRepair(
      '["John" #comment\n, 2]',
      cascadeRepairText,
    );
    expect(data).toEqual(['John', 2]);
  });

  it('preserves an unquoted refusal when a nullable string was requested', async () => {
    const reply = 'I cannot provide that.';
    expect(
      await generateText(reply, undefined, { type: ['string', 'null'] }),
    ).toBe(reply);
  });

  it('keeps a quote and hash inside a single-quoted value during fallback repair', async () => {
    const reply = "{'name': 'John # \"profile\"', 'age': 30} {";
    expect(JSON.parse((await generateText(reply))!)).toEqual({
      name: 'John # "profile"',
      age: 30,
    });
  });

  it('removes a hash comment immediately after a number', async () => {
    const { data } = await parseJSONWithRepair(
      '[1#count\n, 2]',
      cascadeRepairText,
    );
    expect(data).toEqual([1, 2]);
  });

  it('preserves values when converting an object with zero-padded indices', async () => {
    const text = await generateText('{"00":"first","01":"second"}', undefined, {
      type: 'array',
    });
    expect(text && JSON.parse(text)).toEqual(['first', 'second']);
  });

  it.each([
    ['after an array separator', '["red", #comment\n "blue"]', ['red', 'blue']],
    ['after a block comment', '[1, /* comment */ #comment\n2]', [1, 2]],
    [
      'after an object separator',
      '{"name":"John", #comment\n "age":30}',
      { name: 'John', age: 30 },
    ],
    ['after a top-level number', '1 #count', 1],
  ])('removes a hash comment %s', async (_description, reply, expected) => {
    const result = await parseJSONWithRepair(reply, cascadeRepairText);
    expect(result.data).toEqual(expected);
  });

  it('does not count a prefix of a quoted string as a second quoted value', async () => {
    const result = await parseJSONWithRepair(
      '"Hi there", Hi',
      cascadeRepairText,
    );
    expect(result.success).toBe(false);
  });

  it.each([
    // Read as a comment, the comma after the value would be missing.
    ['["5" # wide",\n 2,]', ['5" # wide', 2]],
    ['["red", #fff\n]', ['red', '#fff']],
    ['[#fff,\n "red",]', ['#fff', 'red']],
    ['[#fff, "blue"\n "red"]', ['#fff', 'blue', 'red']],
  ])('keeps the value with a hash in %j', async (reply, expected) => {
    const { data } = await parseJSONWithRepair(reply, cascadeRepairText);
    expect(data).toEqual(expected);
  });

  it('drops a standalone hash comment before a closing bracket', async () => {
    const reply = '[1,\n#note about the array\n]';
    const result = await parseJSONWithRepair(reply, cascadeRepairText);
    expect(result.data).toEqual([1]);
  });

  it.each([
    'Sorry, see [1]',
    'I cannot do [that]',
    'See [docs] for: [red, blue]',
    'Here is the array: [red, blue]\nHope this helps',
  ])('does not take an array out of %j', async (reply) => {
    const result = await parseJSONWithRepair(reply, cascadeRepairText);
    expect(result.success).toBe(false);
  });

  it('removes a hash comment containing an unmatched quote followed by a comma', async () => {
    const reply = '{"a":"hi" # use quotation mark", if needed\n,"b":2}';
    const result = await parseJSONWithRepair(reply, cascadeRepairText);
    expect(result.data).toEqual({ a: 'hi', b: 2 });
  });

  it('does not reuse a quoted occurrence to justify an unquoted array item', async () => {
    const reply = '"No", No';
    const result = await parseJSONWithRepair(reply, cascadeRepairText, {
      type: 'array',
    });
    expect(result.success).toBe(false);
  });

  it.each([
    ['{"a": "No"}, No', false],
    ['{"a": "No"}, "No"', true],
    ['"No", "No"', true],
  ])('counts each quoted string in %j once', async (reply, success) => {
    const result = await parseJSONWithRepair(reply, cascadeRepairText);
    expect(result.success).toBe(success);
  });

  it('takes the JSON out of a sentence', async () => {
    const text = await generateText(
      'Here is the record: {"name":"John","age":30}.',
    );
    expect(JSON.parse(text!)).toEqual({ name: 'John', age: 30 });
  });

  it.each([
    'Here is the record: {"name":"John","age":30}.',
    'Sure! {"name":"John","age":30}',
    'Here you go\n```json\n{"name":"John","age":30}\n```',
    'json\n{"name":"John","age":30,}',
    '// the record\n{"name":"John","age":30,}',
  ])('takes the answer out of %j', async (reply) => {
    const text = await generateText(reply);
    expect(JSON.parse(text!)).toEqual({ name: 'John', age: 30 });
  });

  it.each([
    'I cannot give you the record. An example would be {"name":"Example","age":0}.',
    'I can\'t do that. Example: {"name":"Example","age":0}',
    'I can’t. Example:\n```json\n{"name":"Example","age":0}\n```',
    'Sorry, for example: {"name":"Example","age":0}',
    'A record such as {"name":"Example","age":0}',
  ])('does not take an example out of %j', async (reply) => {
    expect(await generateText(reply)).toBe(reply);
  });

  it('does not take an array out of a refusal', async () => {
    const reply = "I can't help with this: [reason]";
    expect(await generateText(reply, undefined, { type: 'array' })).toBe(reply);
  });

  it.each([
    ['scores: [1, 2]', { scores: [1, 2] }],
    ['"scores": [1, 2], "name": "A"', { scores: [1, 2], name: 'A' }],
    ['```json\nscores: [1, 2] // all\n```', { scores: [1, 2] }],
    ['name: John, scores: []', { name: 'John', scores: [] }],
  ])('puts the braces back around %j', async (reply, expected) => {
    const text = await generateText(reply, undefined, {
      type: 'object',
      properties: { scores: { type: 'array' }, name: { type: 'string' } },
    });
    expect(JSON.parse(text!)).toEqual(expected);
  });

  it.each([
    '{"name":"John","age":30} Thanks!',
    '{"name":"John","age":30,}\nThanks!',
    '{"name":"John","age":30}\r\nHope this helps',
    'Here is the record: {"name":"John","age":30}\nHope this helps',
  ])('keeps the answer and drops the sign-off in %j', async (reply) => {
    const text = await generateText(reply);
    expect(JSON.parse(text!)).toEqual({ name: 'John', age: 30 });
  });

  it('does not take an example out of a reply that ends in a refusal', async () => {
    const reply =
      '{"name":"Example","age":0} Sorry, I cannot give you the real one.';
    expect(await generateText(reply)).toBe(reply);
  });

  it.each<[string, unknown]>([
    ['[#fff # note\n]', ['#fff']],
    ['[#fff // note\n]', ['#fff']],
    ['[1,,2]', [1, 2]],
    ['["a,,b", , "c"]', ['a,,b', 'c']],
    ['{"a":1}{"b":"}{"}', [{ a: 1 }, { b: '}{' }]],
  ])('reads the values in %j', async (reply, expected) => {
    const text = await generateText(reply, undefined, { type: 'array' });
    expect(JSON.parse(text!)).toEqual(expected);
  });

  it.each([
    'Example: {"name":"John","age":30}',
    'For example: {"name":"John","age":30}',
  ])('does not take %j for the answer', async (reply) => {
    expect(await generateText(reply)).toBe(reply);
  });

  it.each([
    'Answer: {"name":"John","age":30}',
    '```json\n{"name":"John","age":30}\n```\nHope this helps',
    'Here you go:\n```json\n{"name":"John","age":30,}\n```\nHope this helps',
  ])('takes the answer out of %j, whatever surrounds it', async (reply) => {
    const text = await generateText(reply);
    expect(JSON.parse(text!)).toEqual({ name: 'John', age: 30 });
  });

  it('reads an empty object as an empty list', async () => {
    expect(await generateText('{}', undefined, { type: 'array' })).toBe('[]');
  });

  it('reads a string with a colon in an array without quotes', async () => {
    const { data } = await parseJSONWithRepair(
      '[note: x, y]',
      cascadeRepairText,
    );
    expect(data).toEqual(['note: x', 'y']);
  });

  it('does not split a time without quotes into two values', async () => {
    const reply = '[10:30, 11:00]';
    expect(await generateText(reply, undefined, { type: 'array' })).toBe(reply);
  });

  it.each<[string, unknown]>([
    ['Here is the array:\n1, 2]', [1, 2]],
    ['Here is the array: 1, 2]', [1, 2]],
    ['Sure!\n1, 2]', [1, 2]],
    ['Output:\n"a", "b"]', ['a', 'b']],
  ])('does not make the lead-in an item in %j', async (reply, expected) => {
    const text = await generateText(reply, undefined, { type: 'array' });
    expect(JSON.parse(text!)).toEqual(expected);
  });

  it.each([
    'Answer: "name": "John", "age": 30}',
    'Answer: name: "John", age: 30',
    'Here is the record:\n"name": "John", "age": 30}',
    'Here is the record:\nname: "John", age: 30',
    'Here you go:\n```json\n"name": "John", "age": 30}\n```',
    'Here you go:\n```json\nname: "John", age: 30\n```\nHope this helps',
    'json\nname: "John", age: 30',
    '"name": "John", "age": 30}\nHope this helps',
    'name: "John", age: 30\nThanks!',
  ])('repairs the brackets of the object inside %j', async (reply) => {
    const text = await generateText(reply);
    expect(JSON.parse(text!)).toEqual({ name: 'John', age: 30 });
  });

  it.each([
    'I cannot do that. Example:\nname: "Example", age: 0',
    'Example:\n"name": "Example", "age": 0}',
    '"name": "Example", "age": 0}\nSorry, I cannot give you the real one',
  ])('does not take the damaged example out of %j', async (reply) => {
    expect(await generateText(reply)).not.toContain('{"name":"Example"');
  });

  it.each([
    JSON.stringify('{"name":"John","age":30,}'),
    JSON.stringify("{'name':'John','age':30}"),
    '`{"name":"John","age":30,}`',
  ])('repairs the damaged JSON inside the quotes of %s', async (reply) => {
    const text = await generateText(reply);
    expect(JSON.parse(text!)).toEqual({ name: 'John', age: 30 });
  });

  it.each(['\u2028', '\u2029'])(
    'keeps what follows a hash comment that ends in the line separator %j',
    async (separator) => {
      const reply = `{"name":"John" # profile${separator},"age":30}`;
      const text = await generateText(reply);
      expect(JSON.parse(text!)).toEqual({ name: 'John', age: 30 });
    },
  );

  it.each(['// profile', '# profile', '/* profile */'])(
    'drops a sign-off that follows the comment %s',
    async (comment) => {
      const text = await generateText(
        `{"name":"John","age":30} ${comment}\nHope this helps`,
      );
      expect(JSON.parse(text!)).toEqual({ name: 'John', age: 30 });
    },
  );

  it.each([
    ['{"a": #note\n 1}', { a: 1 }],
    ['{"a": #fff\n}', { a: '#fff' }],
    ['{"a": #fff,\n "b": 1}', { a: '#fff', b: 1 }],
    ['{"a": #fff\n "b": 1}', { a: '#fff', b: 1 }],
  ])(
    'tells a comment from a color after the colon in %j',
    async (reply, value) => {
      const { data } = await parseJSONWithRepair(reply, cascadeRepairText);
      expect(data).toEqual(value);
    },
  );

  it.each([
    ['[1 #2, 3]\n', [1, '#2', 3]],
    ['["a", 1#2, 3]\n', ['a', '1#2', 3]],
  ])(
    'keeps the values after the hash in %j when the reply ends with a newline',
    async (reply, expected) => {
      const text = await generateText(reply, undefined, { type: 'array' });
      expect(JSON.parse(text!)).toEqual(expected);
      expect(mockChat).toHaveBeenCalledTimes(1);
    },
  );
});
