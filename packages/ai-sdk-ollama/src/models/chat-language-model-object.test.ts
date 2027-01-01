import { generateText, NoObjectGeneratedError, Output } from 'ai';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ObjectGenerationOptions } from '../utils/object-generation-reliability';
import { createModel, mockChat } from './chat-language-model.test-helpers';

function generateProfile(
  content: string,
  objectGenerationOptions?: ObjectGenerationOptions,
) {
  mockChat.mockResolvedValueOnce({
    model: 'llama3.2',
    created_at: new Date(),
    message: { role: 'assistant', content },
    done: true,
    done_reason: 'stop',
  });

  return generateText({
    model: createModel({ objectGenerationOptions }),
    prompt: 'Generate a profile.',
    output: Output.object({ schema: z.object({ name: z.string() }) }),
  });
}

describe('object generation with the AI SDK', () => {
  it('passes repaired JSON to the output parser', async () => {
    const result = await generateProfile('{"name":"Ada",}');
    expect(result.output).toEqual({ name: 'Ada' });
    expect(result.providerMetadata?.ollama?.recovery_method).toBe(
      'text_repair',
    );
  });

  it('uses the text returned by a custom repair function', async () => {
    const result = await generateProfile('name=Ada', {
      repairText: async () => '{"name":"Ada"}',
    });
    expect(result.output).toEqual({ name: 'Ada' });
  });

  it('preserves the original formatting of valid JSON', async () => {
    const text = '{ "name" : "Ada" }';
    const result = await generateProfile(text);
    expect(result.text).toBe(text);
  });

  it('does not turn a prose reply into a profile with default values', async () => {
    await expect(generateProfile('I cannot help with that.')).rejects.toThrow(
      NoObjectGeneratedError,
    );
  });
});
