import { expect, vi, type Mock } from 'vitest';
import type { JSONSchema7 } from '@ai-sdk/provider';
import { ChatResponse, Ollama } from 'ollama';
import { convertArrayToAsyncIterable } from '@ai-sdk/provider-utils/test';
import type { AbortableStream } from '../ollama-client';
import { OllamaChatSettings } from '../provider';
import { OllamaChatLanguageModel } from './chat-language-model';

export const mockChat: Mock = vi.fn();

export const mockOllamaClient = {
  chat: mockChat,
} as unknown as Ollama;

export function createModel(
  settings: OllamaChatSettings = {},
): OllamaChatLanguageModel {
  return new OllamaChatLanguageModel('llama3.2', settings, {
    client: mockOllamaClient,
    provider: 'ollama',
  });
}

/**
 * Mock a streaming chat response (consistent with AI SDK provider patterns).
 */
export function mockChatStream(data: ChatResponse[]): void {
  const stream: AbortableStream<ChatResponse> = {
    abort() {},
    [Symbol.asyncIterator]: () =>
      convertArrayToAsyncIterable(data)[Symbol.asyncIterator](),
  };
  (mockChat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(stream);
}

/**
 * The V4 usage shape for a given token count. `raw` is the provider-shaped
 * passthrough; its contents are asserted in the dedicated `usage.raw` tests.
 */
export function createExpectedUsage(inputTokens: number, outputTokens: number) {
  return {
    inputTokens: {
      total: inputTokens,
      noCache: inputTokens,
      cacheRead: undefined,
      cacheWrite: undefined,
    },
    outputTokens: {
      total: outputTokens,
      text: undefined,
      reasoning: undefined,
    },
    raw: expect.any(Object),
  };
}

/** Ask for a person, or for `schema`, and return the text made from `reply`. */
export async function generateText(
  reply: string,
  settings?: Parameters<typeof createModel>[0],
  schema: JSONSchema7 = {
    type: 'object',
    properties: { name: { type: 'string' }, age: { type: 'number' } },
    required: ['name', 'age'],
  },
) {
  vi.mocked(mockChat).mockResolvedValue({
    model: 'llama3.2',
    created_at: new Date('2026-12-31T00:00:00Z'),
    message: { role: 'assistant', content: reply },
    done: true,
    done_reason: 'stop',
  } as unknown as ChatResponse as never);

  const { content } = await createModel(settings).doGenerate({
    prompt: [{ role: 'user', content: [{ type: 'text', text: 'A person' }] }],
    responseFormat: { type: 'json', schema },
  });
  return content[0]?.type === 'text' ? content[0].text : undefined;
}
