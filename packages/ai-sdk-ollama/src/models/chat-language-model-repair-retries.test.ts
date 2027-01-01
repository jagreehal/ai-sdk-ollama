import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatResponse } from 'ollama';
import type { JSONSchema7 } from '@ai-sdk/provider';
import {
  createModel,
  generateText,
  mockChat,
} from './chat-language-model.test-helpers';

describe('retried JSON replies', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([undefined, { anyOf: [{ type: 'object' }, { type: 'null' }] }])(
    'retries a repaired reply of the wrong type for %j',
    async (schema) => {
      const reply = (content: string) =>
        ({
          model: 'llama3.2',
          created_at: new Date('2026-12-31T00:00:00Z'),
          message: { role: 'assistant', content },
          done: true,
          done_reason: 'stop',
        }) as unknown as ChatResponse as never;
      vi.mocked(mockChat).mockResolvedValueOnce(reply('[1, 2,]'));
      const text = await generateText(
        '{"name": "John", "age": 30,}',
        undefined,
        schema,
      );
      expect(JSON.parse(text!)).toEqual({ name: 'John', age: 30 });
      expect(mockChat).toHaveBeenCalledTimes(2);
    },
  );

  it('honors the attempt limit when the model keeps refusing', async () => {
    const reply = 'I cannot help with that.';
    const text = await generateText(reply, {
      objectGenerationOptions: { maxRetries: 2 },
    });
    expect(text).toBe(reply);
    expect(mockChat).toHaveBeenCalledTimes(2);
  });

  it.each(['', '{"name": }}{'])(
    'preserves a refusal when the final retry returns %j',
    async (last) => {
      const refusal = 'I cannot help with that.';
      vi.mocked(mockChat).mockResolvedValueOnce({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content: refusal },
        done: true,
        done_reason: 'stop',
      } as unknown as ChatResponse as never);
      const text = await generateText(last, {
        objectGenerationOptions: { maxRetries: 2 },
      });
      expect(text).toBe(refusal);
      expect(mockChat).toHaveBeenCalledTimes(2);
    },
  );

  it('reports the request error without asking again', async () => {
    vi.mocked(mockChat).mockRejectedValue(new Error('connection refused'));
    await expect(
      createModel({ objectGenerationOptions: { maxRetries: 2 } }).doGenerate({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
        responseFormat: { type: 'json', schema: { type: 'object' } },
      }),
    ).rejects.toThrow('connection refused');
    expect(mockChat).toHaveBeenCalledTimes(2);
  });

  it.each(['[1, 2]', ''])(
    'reports a failed last attempt after an earlier reply of %j',
    async (content) => {
      vi.mocked(mockChat)
        .mockResolvedValueOnce({
          model: 'llama3.2',
          created_at: new Date('2026-12-31T00:00:00Z'),
          message: { role: 'assistant', content },
          done: true,
          done_reason: 'stop',
        } as unknown as ChatResponse as never)
        .mockRejectedValueOnce(new Error('connection refused'));
      await expect(
        createModel({ objectGenerationOptions: { maxRetries: 2 } }).doGenerate({
          prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
          responseFormat: { type: 'json', schema: { type: 'object' } },
        }),
      ).rejects.toThrow('connection refused');
      expect(mockChat).toHaveBeenCalledTimes(2);
    },
  );

  it('retries the wrong type under a percent-encoded local JSON pointer', async () => {
    const schema: JSONSchema7 = {
      $ref: '#%2Fdefinitions%2Fprofile',
      definitions: { profile: { type: 'object' } },
    };
    expect(await generateText('[1]', undefined, schema)).toBe('[1]');
    expect(mockChat).toHaveBeenCalledTimes(3);
  });

  it('retries a fractional number that rounds to an integer in JavaScript', async () => {
    const response = (content: string) =>
      ({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content },
        done: true,
        done_reason: 'stop',
      }) as unknown as ChatResponse as never;
    vi.mocked(mockChat).mockResolvedValueOnce(response('9007199254740993.5'));
    expect(await generateText('7', undefined, { type: 'integer' })).toBe('7');
    expect(mockChat).toHaveBeenCalledTimes(2);
  });

  it('rejects if the call is aborted during asynchronous JSON repair', async () => {
    const controller = new AbortController();
    const reason = new Error('generation canceled');
    vi.mocked(mockChat).mockResolvedValue({
      model: 'llama3.2',
      created_at: new Date('2026-12-31T00:00:00Z'),
      message: { role: 'assistant', content: '{"name":"John",}' },
      done: true,
      done_reason: 'stop',
    } as unknown as ChatResponse as never);
    await expect(
      createModel({
        objectGenerationOptions: {
          repairText: async () => {
            await Promise.resolve();
            controller.abort(reason);
            return '{"name":"John"}';
          },
        },
      }).doGenerate({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
        responseFormat: { type: 'json' },
        abortSignal: controller.signal,
      }),
    ).rejects.toThrow('generation canceled');
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it.each(['9007199254740993.5e0', '1e-999'])(
    'retries the non-integer JSON number %s even when JavaScript rounds it',
    async (reply) => {
      vi.mocked(mockChat).mockResolvedValueOnce({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content: reply },
        done: true,
        done_reason: 'stop',
      } as unknown as ChatResponse as never);
      expect(await generateText('7', undefined, { type: 'integer' })).toBe('7');
      expect(mockChat).toHaveBeenCalledTimes(2);
    },
  );

  it('preserves a whole number larger than the JavaScript number range', async () => {
    const text = await generateText(
      '```json\n1e999\n```',
      { objectGenerationOptions: { maxRetries: 1 } },
      { type: 'integer' },
    );
    expect(text).toBe('1e999');
  });

  describe('attempts left after a failed request', () => {
    const respond = (content: string) =>
      ({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content },
        done: true,
        done_reason: 'stop',
      }) as unknown as ChatResponse as never;

    it.each(['"Infinity"', '["Infinity"]'])(
      'retries %s instead of accepting it as an integer',
      async (reply) => {
        vi.mocked(mockChat).mockResolvedValueOnce(respond(reply));
        expect(await generateText('7', undefined, { type: 'integer' })).toBe(
          '7',
        );
        expect(mockChat).toHaveBeenCalledTimes(2);
      },
    );

    it.each([false, true])(
      'asks once when maxRetries is 0, with reliable tool calling: %s',
      async (reliableToolCalling) => {
        vi.mocked(mockChat).mockResolvedValue(respond('{"name":"John",}'));
        const { content } = await createModel({
          reliableToolCalling,
          objectGenerationOptions: { maxRetries: 0 },
        }).doGenerate({
          prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
          responseFormat: { type: 'json', schema: { type: 'object' } },
          tools: [
            {
              type: 'function',
              name: 'lookup',
              inputSchema: { type: 'object' },
            },
          ],
        });
        expect(content).toEqual([{ type: 'text', text: '{"name":"John"}' }]);
        expect(mockChat).toHaveBeenCalledTimes(1);
      },
    );

    it.each([false, true])(
      'keeps the attempt limit after a request failure with an earlier empty reply: %s',
      async (earlierEmptyReply) => {
        if (earlierEmptyReply) {
          vi.mocked(mockChat).mockResolvedValueOnce(respond(''));
        }
        vi.mocked(mockChat)
          .mockRejectedValueOnce(new Error('connection refused'))
          .mockResolvedValue(respond('{"name":"John"}'));
        const maxRetries = earlierEmptyReply ? 2 : 1;
        await createModel({
          reliableToolCalling: true,
          objectGenerationOptions: { maxRetries },
        })
          .doGenerate({
            prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
            responseFormat: { type: 'json', schema: { type: 'object' } },
            tools: [
              {
                type: 'function',
                name: 'lookup',
                inputSchema: { type: 'object' },
              },
            ],
          })
          .catch(() => undefined);
        expect(mockChat).toHaveBeenCalledTimes(maxRetries);
      },
    );
  });

  it.each([{ enableTextRepair: false }, { repairText: async () => null }])(
    'does not replace readable data with default values under %j',
    async (options) => {
      const reply = '{"name":"John",}';
      const text = await generateText(reply, {
        objectGenerationOptions: { maxRetries: 1, ...options },
      });
      expect(text).toBe(reply);
    },
  );

  it('uses the default JSON attempt budget when maxRetries is undefined', async () => {
    const text = await generateText('{"name":"John","age":30,}', {
      objectGenerationOptions: { maxRetries: undefined },
    });
    expect(text).toBe('{"name":"John","age":30}');
  });

  it('retries a numbered object when a gap would become an invalid null item', async () => {
    const respond = (content: string) =>
      ({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content },
        done: true,
        done_reason: 'stop',
      }) as unknown as ChatResponse as never;
    vi.mocked(mockChat)
      .mockReset()
      .mockResolvedValueOnce(respond('{"1":42}'))
      .mockResolvedValueOnce(respond('[42]'));
    const text = await generateText(
      '[42]',
      { objectGenerationOptions: { maxRetries: 2 } },
      { type: 'array', items: { type: 'number' } },
    );
    expect(text).toBe('[42]');
  });

  it('reports retry_count after the model keeps returning the wrong type', async () => {
    vi.mocked(mockChat).mockResolvedValue({
      model: 'llama3.2',
      created_at: new Date('2026-12-31T00:00:00Z'),
      message: { role: 'assistant', content: '[1, 2]' },
      done: true,
      done_reason: 'stop',
    } as unknown as ChatResponse as never);
    const result = await createModel().doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: { type: 'json', schema: { type: 'object' } },
    });
    expect(mockChat).toHaveBeenCalledTimes(3);
    expect(result.providerMetadata?.ollama?.retry_count).toBe(3);
  });
});
