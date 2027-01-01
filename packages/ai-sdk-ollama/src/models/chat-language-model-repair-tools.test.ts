import { generateText as generate, isStepCount, Output, tool } from 'ai';
import { z } from 'zod';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatResponse } from 'ollama';
import { createModel, mockChat } from './chat-language-model.test-helpers';

describe('JSON replies with tools', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns a tool call instead of retrying it as an empty reply', async () => {
    vi.mocked(mockChat).mockResolvedValue({
      model: 'llama3.2',
      created_at: new Date('2026-12-31T00:00:00Z'),
      message: {
        role: 'assistant',
        content: '',
        tool_calls: [
          { function: { name: 'weather', arguments: { city: 'Paris' } } },
        ],
      },
      done: true,
      done_reason: 'stop',
    } as unknown as ChatResponse as never);
    const { content, finishReason } = await createModel().doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: { type: 'json', schema: { type: 'object' } },
    });
    expect(content).toMatchObject([
      { type: 'tool-call', toolName: 'weather', input: '{"city":"Paris"}' },
    ]);
    expect(finishReason.unified).toBe('tool-calls');
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it('repairs the JSON written after a reliable tool call', async () => {
    const respond = (message: object) =>
      vi.mocked(mockChat).mockResolvedValueOnce({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', ...message },
        done: true,
        done_reason: 'stop',
      } as unknown as ChatResponse as never);
    respond({
      content: '',
      tool_calls: [{ function: { name: 'lookup', arguments: {} } }],
    });
    respond({ content: '{"name":"John",}' });
    const { content } = await createModel({
      reliableToolCalling: true,
    }).doGenerate({
      prompt: [
        { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: '1',
              toolName: 'lookup',
              output: { type: 'text', value: 'John' },
            },
          ],
        },
      ],
      responseFormat: { type: 'json' },
      tools: [
        { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
      ],
    });
    expect(content).toContainEqual({ type: 'text', text: '{"name":"John"}' });
  });

  it('repairs a final JSON reply when reliable tool calling is enabled', async () => {
    vi.mocked(mockChat).mockResolvedValue({
      model: 'llama3.2',
      created_at: new Date('2026-12-31T00:00:00Z'),
      message: { role: 'assistant', content: '{"name":"John",}' },
      done: true,
      done_reason: 'stop',
    } as unknown as ChatResponse as never);
    const { content } = await createModel({
      reliableToolCalling: true,
    }).doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: { type: 'json' },
      tools: [
        { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
      ],
    });
    expect(content).toEqual([{ type: 'text', text: '{"name":"John"}' }]);
  });

  it('retries a final reply of the wrong type with reliable tool calling', async () => {
    vi.mocked(mockChat)
      .mockResolvedValueOnce({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content: '[1, 2,]' },
        done: true,
        done_reason: 'stop',
      } as unknown as ChatResponse as never)
      .mockResolvedValue({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content: '{"name":"John",}' },
        done: true,
        done_reason: 'stop',
      } as unknown as ChatResponse as never);
    const { content } = await createModel({
      reliableToolCalling: true,
    }).doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: { type: 'json', schema: { type: 'object' } },
      tools: [
        { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
      ],
    });
    expect(content).toEqual([{ type: 'text', text: '{"name":"John"}' }]);
  });

  it('honors object generation maxRetries when reliable tool calling is enabled', async () => {
    const reply = '[1, 2]';
    vi.mocked(mockChat).mockResolvedValue({
      model: 'llama3.2',
      created_at: new Date('2026-12-31T00:00:00Z'),
      message: { role: 'assistant', content: reply },
      done: true,
      done_reason: 'stop',
    } as unknown as ChatResponse as never);
    await createModel({
      reliableToolCalling: true,
      objectGenerationOptions: { maxRetries: 1 },
    }).doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: { type: 'json', schema: { type: 'object' } },
      tools: [
        { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
      ],
    });
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it('preserves a refusal if a reliable tool-calling retry returns no text', async () => {
    const respond = (content: string) =>
      ({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content },
        done: true,
        done_reason: 'stop',
      }) as unknown as ChatResponse as never;
    const refusal = 'I cannot provide that.';
    vi.mocked(mockChat)
      .mockResolvedValueOnce(respond(refusal))
      .mockResolvedValue(respond(''));
    const { content } = await createModel({
      reliableToolCalling: true,
    }).doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: { type: 'json', schema: { type: 'object' } },
      tools: [
        { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
      ],
    });
    expect(content).toContainEqual({ type: 'text', text: refusal });
  });

  it('keeps the JSON attempt limit after a reliable tool-calling request fails', async () => {
    const respond = (content: string) =>
      ({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content },
        done: true,
        done_reason: 'stop',
      }) as unknown as ChatResponse as never;
    vi.mocked(mockChat)
      .mockResolvedValueOnce(respond('[1]'))
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValue(respond('{"name":"John"}'));
    await createModel({
      reliableToolCalling: true,
      objectGenerationOptions: { maxRetries: 2 },
    })
      .doGenerate({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
        responseFormat: { type: 'json', schema: { type: 'object' } },
        tools: [
          { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
        ],
      })
      .catch(() => undefined);
    expect(mockChat).toHaveBeenCalledTimes(2);
  });

  it('counts empty JSON replies against the object attempt limit with tools', async () => {
    vi.mocked(mockChat).mockResolvedValue({
      model: 'llama3.2',
      created_at: new Date('2026-12-31T00:00:00Z'),
      message: { role: 'assistant', content: '' },
      done: true,
      done_reason: 'stop',
    } as unknown as ChatResponse as never);
    await createModel({
      reliableToolCalling: true,
      objectGenerationOptions: { maxRetries: 1 },
    }).doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: { type: 'json', schema: { type: 'object' } },
      tools: [
        { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
      ],
    });
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  describe('attempts for an answer from tool results', () => {
    function response(
      content: string,
      toolCalls?: ChatResponse['message']['tool_calls'],
    ) {
      return {
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content, tool_calls: toolCalls },
        done: true,
        done_reason: 'stop',
      } as unknown as ChatResponse as never;
    }

    const prompt = [
      {
        role: 'user' as const,
        content: [{ type: 'text' as const, text: 'Hi' }],
      },
    ];

    it('still writes the answer from tool results when maxRetries is 1', async () => {
      vi.mocked(mockChat)
        .mockResolvedValueOnce(
          response('', [{ function: { name: 'lookup', arguments: {} } }]),
        )
        .mockResolvedValue(response('{"name":"John"}'));
      // The second request is not a retry: without it there is no answer.
      const { content } = await createModel({
        reliableToolCalling: true,
        objectGenerationOptions: { maxRetries: 1 },
      }).doGenerate({
        prompt: [
          ...prompt,
          {
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                toolCallId: 'lookup-1',
                toolName: 'lookup',
                output: { type: 'text', value: 'John' },
              },
            ],
          },
        ],
        responseFormat: { type: 'json' },
        tools: [
          { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
        ],
      });
      expect(content).toContainEqual({ type: 'text', text: '{"name":"John"}' });
      expect(mockChat).toHaveBeenCalledTimes(2);
    });

    it('uses the remaining JSON attempts after the tool attempt limit', async () => {
      vi.mocked(mockChat)
        .mockResolvedValueOnce(response('[1, 2]'))
        .mockResolvedValue(response('{"name":"John"}'));
      const { content } = await createModel({
        reliableToolCalling: true,
        toolCallingOptions: { maxRetries: 1 },
        objectGenerationOptions: { maxRetries: 2 },
      }).doGenerate({
        prompt: [...prompt],
        responseFormat: { type: 'json', schema: { type: 'object' } },
        tools: [
          { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
        ],
      });
      expect(content).toContainEqual({ type: 'text', text: '{"name":"John"}' });
    });
  });

  it('uses the remaining JSON attempts after a wrong-type reply and an empty retry', async () => {
    vi.clearAllMocks();
    const respond = (content: string) =>
      ({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content },
        done: true,
        done_reason: 'stop',
      }) as unknown as ChatResponse as never;
    vi.mocked(mockChat)
      .mockResolvedValueOnce(respond('[1, 2]'))
      .mockResolvedValueOnce(respond(''))
      .mockResolvedValueOnce(respond('{"name":"John"}'));
    const { content } = await createModel({
      reliableToolCalling: true,
      toolCallingOptions: { maxRetries: 1 },
      objectGenerationOptions: { maxRetries: 3 },
    }).doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: { type: 'json', schema: { type: 'object' } },
      tools: [
        { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
      ],
    });
    expect(content).toContainEqual({ type: 'text', text: '{"name":"John"}' });
    expect(mockChat).toHaveBeenCalledTimes(3);
  });

  it('keeps the reasoning from a forced structured answer', async () => {
    vi.clearAllMocks();
    const respond = (message: ChatResponse['message']) =>
      ({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message,
        done: true,
        done_reason: 'stop',
      }) as unknown as ChatResponse as never;
    vi.mocked(mockChat)
      .mockResolvedValueOnce(respond({ role: 'assistant', content: '' }))
      .mockResolvedValueOnce(
        respond({
          role: 'assistant',
          content: '{"name":"John",}',
          thinking: 'The lookup returned John.',
        }),
      );
    const { content } = await createModel({
      reliableToolCalling: true,
    }).doGenerate({
      prompt: [
        { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'lookup-1',
              toolName: 'lookup',
              output: { type: 'text', value: 'John' },
            },
          ],
        },
      ],
      responseFormat: { type: 'json', schema: { type: 'object' } },
      tools: [
        { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
      ],
    });
    expect(content).toContainEqual({ type: 'text', text: '{"name":"John"}' });
    expect(content).toContainEqual({
      type: 'reasoning',
      text: 'The lookup returned John.',
    });
  });

  it('uses the remaining JSON attempts after an empty first reply with tools', async () => {
    vi.clearAllMocks();
    const respond = (content: string) =>
      ({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content },
        done: true,
        done_reason: 'stop',
      }) as unknown as ChatResponse as never;
    vi.mocked(mockChat)
      .mockResolvedValueOnce(respond(''))
      .mockResolvedValue(respond('{"name":"John"}'));
    const { content } = await createModel({
      reliableToolCalling: true,
      toolCallingOptions: { maxRetries: 1 },
      objectGenerationOptions: { maxRetries: 2 },
    }).doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: { type: 'json', schema: { type: 'object' } },
      tools: [
        { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
      ],
    });
    expect(mockChat).toHaveBeenCalledTimes(2);
    expect(content).toContainEqual({ type: 'text', text: '{"name":"John"}' });
  });

  it('keeps an earlier refusal after a damaged JSON retry with reliable tool calling', async () => {
    vi.clearAllMocks();
    const response = (content: string) =>
      ({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content },
        done: true,
        done_reason: 'stop',
      }) as unknown as ChatResponse as never;
    const refusal = 'I cannot provide that.';
    vi.mocked(mockChat)
      .mockResolvedValueOnce(response(refusal))
      .mockResolvedValueOnce(response('{"name": }}{'));
    const { content } = await createModel({
      reliableToolCalling: true,
      objectGenerationOptions: { maxRetries: 2 },
    }).doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: { type: 'json', schema: { type: 'object' } },
      tools: [
        { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
      ],
    });
    expect(content).toContainEqual({ type: 'text', text: refusal });
  });

  it('repairs the JSON reply when the tool call has no function name', async () => {
    vi.clearAllMocks();
    vi.mocked(mockChat).mockResolvedValue({
      model: 'llama3.2',
      created_at: new Date('2026-12-31T00:00:00Z'),
      message: {
        role: 'assistant',
        content: '{"name":"John",}',
        tool_calls: [{ function: { name: '', arguments: {} } }],
      },
      done: true,
      done_reason: 'stop',
    } as unknown as ChatResponse as never);
    const { content } = await createModel().doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'A person' }] }],
      responseFormat: { type: 'json', schema: { type: 'object' } },
    });
    expect(content).toEqual([{ type: 'text', text: '{"name":"John"}' }]);
  });

  it('returns a tool call immediately when forced completion is disabled', async () => {
    vi.mocked(mockChat)
      .mockResolvedValueOnce({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ function: { name: 'lookup', arguments: {} } }],
        },
        done: true,
        done_reason: 'stop',
      } as unknown as ChatResponse as never)
      .mockResolvedValue({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content: '{"name":"John"}' },
        done: true,
        done_reason: 'stop',
      } as unknown as ChatResponse as never);
    const { content, finishReason } = await createModel({
      reliableToolCalling: true,
      toolCallingOptions: { forceCompletion: false },
    }).doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: { type: 'json', schema: { type: 'object' } },
      tools: [
        { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
      ],
    });
    expect(content).toContainEqual(
      expect.objectContaining({ type: 'tool-call', toolName: 'lookup' }),
    );
    expect(finishReason.unified).toBe('tool-calls');
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it('reports the number of attempts when returning a tool call immediately', async () => {
    vi.mocked(mockChat)
      .mockClear()
      .mockResolvedValue({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ function: { name: 'lookup', arguments: {} } }],
        },
        done: true,
        done_reason: 'stop',
      } as unknown as ChatResponse as never);
    const { providerMetadata } = await createModel({
      reliableToolCalling: true,
      toolCallingOptions: { forceCompletion: false, maxRetries: 3 },
    }).doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: { type: 'json', schema: { type: 'object' } },
      tools: [
        { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
      ],
    });
    expect(mockChat).toHaveBeenCalledTimes(1);
    expect(providerMetadata?.ollama?.retry_count).toBe(1);
  });

  it('does not make up default values when the model could have called a tool', async () => {
    vi.mocked(mockChat)
      .mockClear()
      .mockResolvedValue({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content: '' },
        done: true,
        done_reason: 'stop',
      } as unknown as ChatResponse as never);
    const { content } = await createModel({
      reliableToolCalling: true,
      objectGenerationOptions: { maxRetries: 1, useFallbacks: true },
    }).doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: {
        type: 'json',
        schema: {
          type: 'object',
          properties: { name: { type: 'string' } },
          required: ['name'],
        },
      },
      tools: [
        { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
      ],
    });
    expect(content).toEqual([]);
    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it('counts requests from both reliability paths in the result metadata', async () => {
    vi.mocked(mockChat)
      .mockClear()
      .mockRejectedValueOnce(new Error('connection reset'))
      .mockResolvedValueOnce({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content: '{"name":"John"}' },
        done: true,
        done_reason: 'stop',
      } as unknown as ChatResponse as never);
    const result = await createModel({
      reliableToolCalling: true,
      objectGenerationOptions: { maxRetries: 2 },
    }).doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: { type: 'json', schema: { type: 'object' } },
      tools: [
        { type: 'function', name: 'lookup', inputSchema: { type: 'object' } },
      ],
    });
    expect(mockChat).toHaveBeenCalledTimes(2);
    expect(result.providerMetadata?.ollama?.retry_count).toBe(2);
  });

  it('does not execute a tool twice after an empty structured follow-up', async () => {
    const execute = vi.fn().mockResolvedValue({ name: 'John' });
    const tool = {
      type: 'function' as const,
      name: 'lookup',
      inputSchema: { type: 'object' as const },
      execute,
    };
    const respond = (
      content: string,
      toolCalls?: ChatResponse['message']['tool_calls'],
    ) =>
      ({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content, tool_calls: toolCalls },
        done: true,
        done_reason: 'stop',
      }) as unknown as ChatResponse as never;
    const call = respond('', [{ function: { name: 'lookup', arguments: {} } }]);
    vi.mocked(mockChat)
      .mockReset()
      .mockResolvedValueOnce(call)
      .mockResolvedValueOnce(respond(''))
      .mockResolvedValueOnce(call)
      .mockResolvedValueOnce(respond('{"name":"John"}'));
    await createModel({
      reliableToolCalling: true,
      objectGenerationOptions: { maxRetries: 2 },
    }).doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      responseFormat: { type: 'json', schema: { type: 'object' } },
      tools: [tool],
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['empty', async () => ({ message: { role: 'assistant', content: '' } })],
    [
      'failed',
      async () => {
        throw new Error('connection reset');
      },
    ],
  ])(
    'asks again after an %s follow-up, without running the tool again',
    async (_, followUp) => {
      const execute = vi.fn().mockResolvedValue({ name: 'John' });
      const message = (content: string, tool_calls?: unknown) =>
        ({ message: { role: 'assistant', content, tool_calls } }) as never;
      vi.mocked(mockChat)
        .mockReset()
        .mockResolvedValueOnce(
          message('', [{ function: { name: 'lookup', arguments: {} } }]),
        )
        .mockImplementationOnce(followUp as never)
        .mockResolvedValueOnce(message('{"name":"John",}'));
      const { content, providerMetadata } = await createModel({
        reliableToolCalling: true,
      }).doGenerate({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
        responseFormat: { type: 'json', schema: { type: 'object' } },
        tools: [
          {
            type: 'function',
            name: 'lookup',
            inputSchema: { type: 'object' },
            execute,
          } as never,
        ],
      });
      expect(execute).toHaveBeenCalledTimes(1);
      expect(content).toContainEqual({ type: 'text', text: '{"name":"John"}' });
      expect(providerMetadata?.ollama?.retry_count).toBe(2);
    },
  );

  describe('answers after running a tool', () => {
    const toolCall = { function: { name: 'lookup', arguments: {} } };

    const reply = (content: string, toolCalls?: (typeof toolCall)[]) =>
      ({
        message: { role: 'assistant', content, tool_calls: toolCalls },
        done_reason: 'stop',
      }) as never;

    function generateAfterLookup(
      execute: () => Promise<unknown>,
      maxRetries: number,
    ) {
      return createModel({
        reliableToolCalling: true,
        objectGenerationOptions: { maxRetries },
      }).doGenerate({
        prompt: [
          { role: 'user', content: [{ type: 'text', text: 'Look up John' }] },
        ],
        responseFormat: { type: 'json', schema: { type: 'object' } },
        tools: [
          {
            type: 'function',
            name: 'lookup',
            inputSchema: { type: 'object' },
            execute,
          } as never,
        ],
      });
    }

    it('does not hand an executed tool call back to the caller when the follow-up is empty', async () => {
      const execute = vi.fn().mockResolvedValue({ name: 'John' });
      vi.mocked(mockChat)
        .mockReset()
        .mockResolvedValueOnce(reply('', [toolCall]))
        .mockResolvedValueOnce(reply(''));
      const result = await generateAfterLookup(execute, 1);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(result.content.map((part) => part.type)).not.toContain(
        'tool-call',
      );
    });

    it('retries a wrong-type follow-up without executing the tool again', async () => {
      const execute = vi.fn().mockResolvedValue({ name: 'John' });
      vi.mocked(mockChat)
        .mockReset()
        .mockResolvedValueOnce(reply('', [toolCall]))
        .mockResolvedValueOnce(reply('"wrong type"'))
        .mockResolvedValueOnce(reply('{"name":"John"}'));
      const result = await generateAfterLookup(execute, 2);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(result.content).toContainEqual({
        type: 'text',
        text: '{"name":"John"}',
      });
    });
  });

  describe('requests made for a forced answer', () => {
    const reply = (
      content: string,
      counts: Record<string, number> = {},
      toolCalls?: {
        function: { name: string; arguments: Record<string, unknown> };
      }[],
    ) =>
      ({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content, tool_calls: toolCalls },
        done: true,
        done_reason: 'stop',
        ...counts,
      }) as unknown as ChatResponse as never;

    const tool = { function: { name: 'lookup', arguments: {} } };

    it('records the final failed forced-completion attempt in reliability_errors', async () => {
      const execute = vi.fn().mockResolvedValue({ name: 'John' });
      vi.mocked(mockChat)
        .mockReset()
        .mockResolvedValueOnce(reply('', {}, [tool]))
        .mockResolvedValueOnce(reply('[1,2]'))
        .mockResolvedValueOnce(reply('null'));
      const { providerMetadata } = await createModel({
        reliableToolCalling: true,
        objectGenerationOptions: { maxRetries: 3 },
      }).doGenerate({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
        responseFormat: { type: 'json', schema: { type: 'object' } },
        tools: [
          {
            type: 'function',
            name: 'lookup',
            inputSchema: { type: 'object' },
            execute,
          } as never,
        ],
      });
      expect(mockChat).toHaveBeenCalledTimes(3);
      expect(providerMetadata?.ollama?.reliability_errors).toEqual([
        'Attempt 1: Expected object, got array',
        'Attempt 2: Expected object, got null',
      ]);
    });

    it('sends no more requests once the call is aborted', async () => {
      const controller = new AbortController();
      vi.mocked(mockChat)
        .mockReset()
        .mockResolvedValueOnce(reply('', {}, [tool]))
        .mockImplementation(async () => {
          controller.abort();
          return reply('');
        });

      await expect(
        createModel({ reliableToolCalling: true }).doGenerate({
          prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
          responseFormat: { type: 'json', schema: { type: 'object' } },
          tools: [
            {
              type: 'function',
              name: 'lookup',
              inputSchema: { type: 'object' },
              execute: async () => ({ name: 'John' }),
            } as never,
          ],
          abortSignal: controller.signal,
        }),
      ).rejects.toThrow('aborted');
      expect(mockChat).toHaveBeenCalledTimes(2);
    });

    it('includes every forced-completion retry in usage', async () => {
      const execute = vi.fn().mockResolvedValue({ name: 'John' });
      vi.mocked(mockChat)
        .mockReset()
        .mockResolvedValueOnce(
          reply('', { eval_count: 10, prompt_eval_count: 5 }, [tool]),
        )
        .mockResolvedValueOnce(
          reply('[1,2]', { eval_count: 7, prompt_eval_count: 3 }),
        )
        .mockResolvedValueOnce(
          reply('{"name":"John"}', { eval_count: 4, prompt_eval_count: 2 }),
        );
      const result = await createModel({
        reliableToolCalling: true,
        objectGenerationOptions: { maxRetries: 2 },
      }).doGenerate({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
        responseFormat: { type: 'json', schema: { type: 'object' } },
        tools: [
          {
            type: 'function',
            name: 'lookup',
            inputSchema: { type: 'object' },
            execute,
          } as never,
        ],
      });
      expect(mockChat).toHaveBeenCalledTimes(3);
      expect(result.usage.outputTokens.total).toBe(21);
      expect(result.usage.inputTokens.total).toBe(10);
    });
  });

  it.each([
    ['once when the model repeats a call', 'Oslo', 1],
    ['again for other arguments', 'Paris', 2],
  ])('runs a tool %s after the result', async (_name, city, runs) => {
    const execute = vi.fn(async () => ({ name: 'John' }));
    const call = (place: string) =>
      ({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [
            { function: { name: 'lookup', arguments: { city: place } } },
          ],
        },
        done: true,
        done_reason: 'stop',
      }) as unknown as ChatResponse as never;
    vi.mocked(mockChat)
      .mockResolvedValueOnce(call('Oslo'))
      .mockResolvedValueOnce(call(city))
      .mockResolvedValue({
        model: 'llama3.2',
        created_at: new Date('2026-12-31T00:00:00Z'),
        message: { role: 'assistant', content: '{"name":"John"}' },
        done: true,
        done_reason: 'stop',
      } as unknown as ChatResponse as never);
    await generate({
      model: createModel({ reliableToolCalling: true }),
      prompt: 'Look up John',
      tools: {
        lookup: tool({
          inputSchema: z.object({ city: z.string() }),
          execute,
        }),
      },
      output: Output.object({ schema: z.object({ name: z.string() }) }),
      stopWhen: isStepCount(4),
    });
    expect(execute).toHaveBeenCalledTimes(runs);
  });
});
