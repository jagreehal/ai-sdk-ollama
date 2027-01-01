import { generateText, isStepCount, Output, tool } from 'ai';
import type { ChatResponse } from 'ollama';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createModel, mockChat } from './chat-language-model.test-helpers';

const reply = (message: Partial<ChatResponse['message']>) => ({
  model: 'llama3.2',
  created_at: new Date(),
  message: { role: 'assistant', content: '', ...message },
  done: true,
  done_reason: 'stop',
});

describe('tools with an output schema', () => {
  it('runs the tool before it generates the object', async () => {
    mockChat
      .mockResolvedValueOnce(
        reply({
          tool_calls: [
            { function: { name: 'getWeather', arguments: { city: 'Oslo' } } },
          ],
        }),
      )
      .mockResolvedValueOnce(reply({ content: '{"temperature":21}' }));
    const execute = vi.fn(async () => ({ temperature: 21 }));

    const { output } = await generateText({
      model: createModel(),
      prompt: 'Weather in Oslo?',
      tools: {
        getWeather: tool({
          inputSchema: z.object({ city: z.string() }),
          execute,
        }),
      },
      output: Output.object({ schema: z.object({ temperature: z.number() }) }),
      stopWhen: isStepCount(2),
    });

    expect(execute).toHaveBeenCalledOnce();
    expect(output).toEqual({ temperature: 21 });
  });
});
