import { describe, expect, it } from 'vitest';
import { generateText } from 'ai';
import { ollama } from '../index';

// Requires `ollama pull qwen3:0.6b` and Ollama 0.22.0+ (for 'max').
describe('think levels', () => {
  it.each(['low', 'medium', 'high', 'max'] as const)(
    'accepts think=%s and returns reasoning',
    async (think) => {
      const result = await generateText({
        model: ollama('qwen3:0.6b'),
        prompt: 'What is 2 + 2?',
        maxOutputTokens: 50,
        providerOptions: { ollama: { think } },
      });
      expect(result.finalStep.reasoningText?.length).toBeGreaterThan(0);
    },
    60_000,
  );

  it('maps reasoning: xhigh to a level Ollama accepts', async () => {
    const result = await generateText({
      model: ollama('qwen3:0.6b'),
      prompt: 'What is 2 + 2?',
      maxOutputTokens: 50,
      reasoning: 'xhigh',
    });
    expect(result.finalStep.reasoningText?.length).toBeGreaterThan(0);
  }, 60_000);
});
