import { describe, it, expect } from 'vitest';
import {
  enhancedRepairText,
  cascadeRepairText,
  getRepairFunction,
  parseJSONWithRepair,
} from './json-text-repair';
import { attemptSchemaRecovery } from './object-generation-reliability';

describe('Enhanced JSON Repair', () => {
  describe('enhancedRepairText', () => {
    it('should extract JSON from markdown code blocks', async () => {
      const input = '```json\n{"name": "John"}\n```';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(result).toBe('{"name": "John"}');
    });

    it('should remove comments', async () => {
      const input = '{\n  // this is a comment\n  "name": "John"\n}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(result).not.toContain('//');
      expect(JSON.parse(result!)).toEqual({ name: 'John' });
    });

    it('should fix smart quotes', async () => {
      // Use actual Unicode curly quotes (U+201C and U+201D)
      const input = '{\u201Cname\u201D: \u201CJohn\u201D}'; // curly quotes
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({ name: 'John' });
    });

    it('should handle multiple smart-quoted fields', async () => {
      const input =
        '{\u201Cfirst\u201D: \u201Cone\u201D, \u201Csecond\u201D: \u201Ctwo\u201D}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({ first: 'one', second: 'two' });
    });

    it('should close smart-quoted values before unquoted keys', async () => {
      const input = '{\u201Cfirst\u201D: \u201Cone\u201D, second: 2}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({ first: 'one', second: 2 });
    });

    it('should close smart-quoted values before numeric keys', async () => {
      const input = '{\u201Cfirst\u201D: \u201Cone\u201D, 2: "two"}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({ first: 'one', 2: 'two' });
    });

    it('should close smart-quoted keys before Python constants', async () => {
      const input = '{\u201Cflag\u201D: True}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({ flag: true });
    });

    it('should preserve numeric text inside smart-quoted string values', async () => {
      const input = '{\u201Cnote\u201D: \u201CValue 123.45\u201D}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({ note: 'Value 123.45' });
    });

    it('should preserve smart quotes inside string values', async () => {
      const input = '{"quote": "He said \u201CHi\u201D"}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({
        quote: 'He said \u201CHi\u201D',
      });
    });

    it('should preserve Python-looking words inside smart-quoted strings', async () => {
      const input = '{\u201Cstatus\u201D: \u201CTrue\u201D}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({ status: 'True' });
    });

    it('should preserve // inside smart-quoted string values', async () => {
      const input = '{\u201Curl\u201D: \u201Chttps://example.com/a//b\u201D}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({
        url: 'https://example.com/a//b',
      });
    });

    it('should preserve inner smart quotes when smart quotes delimit strings', async () => {
      const input = '{\u201Cquote\u201D: \u201CHe said \u201CHi\u201D\u201D}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({
        quote: 'He said \u201CHi\u201D',
      });
    });

    it('should keep inner smart quotes when followed by punctuation inside string', async () => {
      const input =
        '{\u201Cquote\u201D: \u201CHe said \u201CHi,\u201D and left\u201D}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({
        quote: 'He said \u201CHi,\u201D and left',
      });
    });

    it('should keep inner smart quotes before a colon inside a string', async () => {
      const input =
        '{\u201Cquote\u201D: \u201CHe said \u201Ckey:\u201D and left\u201D}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({
        quote: 'He said \u201Ckey:\u201D and left',
      });
    });

    it('should repair a smart-quoted top-level string', async () => {
      const input = '\u201CHello\u201D';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toBe('Hello');
    });

    it('should fix unquoted keys', async () => {
      const input = '{name: "John", age: 30}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({ name: 'John', age: 30 });
    });

    it('should remove trailing commas', async () => {
      const input = '{"name": "John", "age": 30,}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({ name: 'John', age: 30 });
    });

    it('should fix incomplete objects', async () => {
      const input = '{"name": "John", "age": 30';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({ name: 'John', age: 30 });
    });

    it('should fix incomplete arrays', async () => {
      const input = '[1, 2, 3';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual([1, 2, 3]);
    });

    it('should handle ellipsis patterns', async () => {
      const input = '{"items": [1, 2, ..., 5]}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      const parsed = JSON.parse(result!);
      expect(Array.isArray(parsed.items)).toBe(true);
    });

    it('should fix single quotes', async () => {
      const input = "{'name': 'John', 'age': 30}";
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({ name: 'John', age: 30 });
    });

    it('should handle complex nested objects', async () => {
      const input = `{
        name: 'John',
        address: {
          city: 'New York',
          zip: 10001,
        }
      }`;
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({
        name: 'John',
        address: {
          city: 'New York',
          zip: 10_001,
        },
      });
    });

    it('should fix Python constants', async () => {
      const input =
        '{name: "John", active: True, value: None, disabled: False}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({
        name: 'John',
        active: true,
        value: null,
        disabled: false,
      });
    });

    it('should remove JSONP wrapper', async () => {
      const input = 'callback({"name": "John"})';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(JSON.parse(result!)).toEqual({ name: 'John' });
    });

    it('should handle JSON wrapped in quotes', async () => {
      // Case 1: JSON wrapped in double quotes with escaped quotes
      const input1 = String.raw`"{\"name\": \"John\", \"age\": 30}"`;
      const result1 = await enhancedRepairText({
        text: input1,
        error: new Error('test'),
      });
      expect(JSON.parse(result1!)).toEqual({ name: 'John', age: 30 });

      // Case 2: JSON wrapped in single quotes
      const input2 = '\'{"name": "John", "age": 30}\'';
      const result2 = await enhancedRepairText({
        text: input2,
        error: new Error('test'),
      });
      expect(JSON.parse(result2!)).toEqual({ name: 'John', age: 30 });
    });

    it('should preserve Python constants inside string values', async () => {
      // Python constants inside strings should NOT be replaced
      const input = '{"status": "True", "value": "None", "flag": "False"}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      const parsed = JSON.parse(result!);
      expect(parsed.status).toBe('True');
      expect(parsed.value).toBe('None');
      expect(parsed.flag).toBe('False');
    });

    it('should preserve block comments inside string values', async () => {
      // Block comments inside strings should NOT be removed
      const input =
        '{"note": "/* keep this comment */", "text": "some /* text */ here"}';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      const parsed = JSON.parse(result!);
      expect(parsed.note).toBe('/* keep this comment */');
      expect(parsed.text).toBe('some /* text */ here');
    });

    it('should return null for completely invalid JSON', async () => {
      const input = 'this is not json at all';
      const result = await enhancedRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(result).toBeNull();
    });
  });

  describe('getRepairFunction', () => {
    it('should return custom repair function if provided', () => {
      const customRepair = async () => null;
      const result = getRepairFunction({ repairText: customRepair });
      expect(result).toBe(customRepair);
    });

    it('should return undefined if text repair is disabled', () => {
      const result = getRepairFunction({ enableTextRepair: false });
      expect(result).toBeUndefined();
    });

    it('should return cascade repair by default', () => {
      const result = getRepairFunction({});
      expect(result).toBe(cascadeRepairText);
    });
  });

  describe('parseJSONWithRepair', () => {
    it('should parse normal JSON', async () => {
      const result = await parseJSONWithRepair('{"name": "John"}');
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ name: 'John' });
      expect(result.repaired).toBeUndefined();
    });

    it('should handle JSON wrapped in quotes', async () => {
      // Case where model returns: "{\"key\": \"value\"}"
      const input = String.raw`"{\"name\": \"John\", \"age\": 30}"`;
      const result = await parseJSONWithRepair(input, getRepairFunction());
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ name: 'John', age: 30 });
      expect(result.repaired).toBe(true);
    });

    it('should handle JSON array wrapped in quotes', async () => {
      const input = String.raw`"{\"items\": [1, 2, 3]}"`;
      const result = await parseJSONWithRepair(input, getRepairFunction());
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ items: [1, 2, 3] });
      expect(result.repaired).toBe(true);
    });

    it('should not re-parse valid JSON strings that are meant to be strings', async () => {
      // A string value that happens to look like JSON should remain a string
      const input = '"hello world"';
      const result = await parseJSONWithRepair(input);
      expect(result.success).toBe(true);
      expect(result.data).toBe('hello world');
    });

    it('should use repair function when JSON parsing fails', async () => {
      const input = '{"name": "John",}'; // trailing comma
      const repairFunction = getRepairFunction({});
      const result = await parseJSONWithRepair(input, repairFunction);
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ name: 'John' });
      expect(result.repaired).toBe(true);
    });
  });

  describe('attemptSchemaRecovery', () => {
    it('should handle non-object schemas (string, number, array)', async () => {
      const { attemptSchemaRecovery } =
        await import('./object-generation-reliability');

      // Test string schema
      const stringResult = await attemptSchemaRecovery('"hello"', {
        type: 'string',
      });
      expect(stringResult.success).toBe(true);
      expect(stringResult.object).toBe('hello');

      // Test number schema
      const numberResult = await attemptSchemaRecovery('42', {
        type: 'number',
      });
      expect(numberResult.success).toBe(true);
      expect(numberResult.object).toBe(42);

      // Test array schema
      const arrayResult = await attemptSchemaRecovery('[1, 2, 3]', {
        type: 'array',
      });
      expect(arrayResult.success).toBe(true);
      expect(Array.isArray(arrayResult.object)).toBe(true);
      expect(arrayResult.object).toEqual([1, 2, 3]);
    });

    it('should reject values that do not match union schema types', async () => {
      const { attemptSchemaRecovery } =
        await import('./object-generation-reliability');

      const result = await attemptSchemaRecovery('true', {
        type: ['string', 'number'],
      });
      expect(result.success).toBe(false);
    });

    it('should fail malformed non-JSON text for object schemas even when recovery is enabled', async () => {
      const { attemptSchemaRecovery } =
        await import('./object-generation-reliability');

      const result = await attemptSchemaRecovery(
        'completely invalid not json at all',
        {
          type: 'object',
          properties: {
            name: { type: 'string' },
          },
        },
        {
          attemptRecovery: true,
        },
      );

      expect(result.success).toBe(false);
    });

    it('should not spread primitive strings into fallback objects', async () => {
      const { attemptSchemaRecovery } =
        await import('./object-generation-reliability');

      const result = await attemptSchemaRecovery(
        'completely invalid not json at all',
        {
          type: 'object',
          properties: {
            name: { type: 'string' },
          },
        },
        {
          attemptRecovery: true,
          useFallbacks: true,
        },
      );

      expect(result.success).toBe(true);
      expect(result.object).toEqual({ name: '' });
    });

    describe('schema type coercion', () => {
      it('should wrap raw array in {elements: [...]} when schema expects that pattern', async () => {
        const { attemptSchemaRecovery } =
          await import('./object-generation-reliability');

        // This is the AI SDK's array output pattern
        const schema = {
          type: 'object',
          properties: {
            elements: {
              type: 'array',
              items: { type: 'object' },
            },
          },
          required: ['elements'],
        };

        // Model returns raw array instead of wrapped
        const input = '[{"status": "passed"}, {"status": "failed"}]';
        const result = await attemptSchemaRecovery(input, schema);

        expect(result.success).toBe(true);
        expect(result.repaired).toBe(true);
        expect(result.object).toEqual({
          elements: [{ status: 'passed' }, { status: 'failed' }],
        });
      });

      it('should handle markdown-wrapped array with elements schema', async () => {
        const { attemptSchemaRecovery } =
          await import('./object-generation-reliability');

        const schema = {
          type: 'object',
          properties: {
            elements: { type: 'array', items: { type: 'object' } },
          },
        };

        // Simulating the exact raw data format from the issue
        const input =
          '```json\n[\n  {"status": "passed", "message": "Test Message"}\n]\n```';
        const result = await attemptSchemaRecovery(input, schema);

        expect(result.success).toBe(true);
        expect(result.repaired).toBe(true);
        expect(result.object).toEqual({
          elements: [{ status: 'passed', message: 'Test Message' }],
        });
      });

      it('should extract first element when schema expects object but got single-element array', async () => {
        const { attemptSchemaRecovery } =
          await import('./object-generation-reliability');

        const schema = {
          type: 'object',
          properties: {
            name: { type: 'string' },
            age: { type: 'number' },
          },
        };

        // Model returns array with single object instead of object
        const input = '[{"name": "John", "age": 30}]';
        const result = await attemptSchemaRecovery(input, schema);

        expect(result.success).toBe(true);
        expect(result.repaired).toBe(true);
        expect(result.object).toEqual({ name: 'John', age: 30 });
      });

      it('should NOT extract from multi-element array when schema expects object', async () => {
        const { attemptSchemaRecovery } =
          await import('./object-generation-reliability');

        const schema = {
          type: 'object',
          properties: {
            name: { type: 'string' },
          },
        };

        // Model returns array with multiple objects - cannot safely extract
        const input = '[{"name": "John"}, {"name": "Jane"}]';
        const result = await attemptSchemaRecovery(input, schema);

        // Should fail because we can't safely convert multi-element array to single object
        expect(result.success).toBe(false);
      });

      it('should extract elements property when schema expects array but got wrapper object', async () => {
        const { attemptSchemaRecovery } =
          await import('./object-generation-reliability');

        const schema = {
          type: 'array',
          items: { type: 'object' },
        };

        // Model returns {elements: [...]} when raw array was expected
        const input = '{"elements": [{"id": 1}, {"id": 2}]}';
        const result = await attemptSchemaRecovery(input, schema);

        expect(result.success).toBe(true);
        expect(result.repaired).toBe(true);
        expect(result.object).toEqual([{ id: 1 }, { id: 2 }]);
      });

      it('should extract data property when schema expects array but got data wrapper', async () => {
        const { attemptSchemaRecovery } =
          await import('./object-generation-reliability');

        const schema = {
          type: 'array',
          items: { type: 'string' },
        };

        // Some models wrap arrays in {data: [...]}
        const input = '{"data": ["a", "b", "c"]}';
        const result = await attemptSchemaRecovery(input, schema);

        expect(result.success).toBe(true);
        expect(result.repaired).toBe(true);
        expect(result.object).toEqual(['a', 'b', 'c']);
      });

      it('should extract items property when schema expects array but got items wrapper', async () => {
        const { attemptSchemaRecovery } =
          await import('./object-generation-reliability');

        const schema = {
          type: 'array',
          items: { type: 'number' },
        };

        // Some models wrap arrays in {items: [...]}
        const input = '{"items": [1, 2, 3]}';
        const result = await attemptSchemaRecovery(input, schema);

        expect(result.success).toBe(true);
        expect(result.repaired).toBe(true);
        expect(result.object).toEqual([1, 2, 3]);
      });

      it('should convert numeric-keyed object to array when schema expects array', async () => {
        const { attemptSchemaRecovery } =
          await import('./object-generation-reliability');

        const schema = {
          type: 'array',
          items: { type: 'string' },
        };

        // Some models return {"0": "a", "1": "b"} instead of ["a", "b"]
        const input = '{"0": "first", "1": "second", "2": "third"}';
        const result = await attemptSchemaRecovery(input, schema);

        expect(result.success).toBe(true);
        expect(result.repaired).toBe(true);
        expect(result.object).toEqual(['first', 'second', 'third']);
      });

      it('should wrap single object in array when schema expects array', async () => {
        const { attemptSchemaRecovery } =
          await import('./object-generation-reliability');

        const schema = {
          type: 'array',
          items: {
            type: 'object',
            properties: { name: { type: 'string' } },
          },
        };

        // Model returns single object instead of array of one
        const input = '{"name": "John"}';
        const result = await attemptSchemaRecovery(input, schema);

        expect(result.success).toBe(true);
        expect(result.repaired).toBe(true);
        expect(result.object).toEqual([{ name: 'John' }]);
      });
    });
  });

  describe('cascadeRepairText', () => {
    it('uses jsonrepair for standard trailing commas', async () => {
      const input = '{"name": "John", "age": 30,}';
      const result = await cascadeRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(result).toBeDefined();
      expect(JSON.parse(result!)).toEqual({ name: 'John', age: 30 });
    });

    it('uses jsonrepair for unquoted keys', async () => {
      const input = '{name: "John", age: 30}';
      const result = await cascadeRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(result).toBeDefined();
      expect(JSON.parse(result!)).toEqual({ name: 'John', age: 30 });
    });

    it('falls back to enhancedRepairText for Python constants', async () => {
      const input = '{name: "John", active: True, value: None}';
      const result = await cascadeRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(result).toBeDefined();
      expect(JSON.parse(result!)).toEqual({
        name: 'John',
        active: true,
        value: null,
      });
    });

    it('falls back for URLs with // in strings', async () => {
      const input = "{'url': 'https://example.com', 'name': 'foo'}";
      const result = await cascadeRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(result).toBeDefined();
      const parsed = JSON.parse(result!);
      expect(parsed.url).toBe('https://example.com');
    });

    it('can repair text to valid JSON primitives', async () => {
      const input = 'completely invalid not json at all';
      const result = await cascadeRepairText({
        text: input,
        error: new Error('test'),
      });
      expect(result).toBeDefined();
      const parsed = JSON.parse(result!);
      expect(typeof parsed).toBe('string');
      expect(parsed).toBe('completely invalid not json at all');
    });
  });
});

it('rejects a fraction that rounds to an integer even with recovery enabled', async () => {
  const result = await attemptSchemaRecovery(
    '9007199254740993.5',
    { type: 'integer' },
    { attemptRecovery: true },
  );

  expect(result.success).toBe(false);
});
