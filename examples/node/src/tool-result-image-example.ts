/**
 * Tool Result Image Example
 *
 * Demonstrates returning image content from a tool result using
 * toModelOutput with type 'content' containing image file parts.
 * The provider converts these into Ollama's native images array
 * on the tool message.
 *
 * Run:  npx tsx src/tool-result-image-example.ts
 *
 * Uses a model with vision and tool support. Set OLLAMA_MODEL to try another.
 */

import { generateText, tool, isStepCount } from 'ai';
import { z } from 'zod';
import { ollama } from 'ai-sdk-ollama';

const MODEL = process.env.OLLAMA_MODEL ?? 'qwen3.5:4b';

// Small 1x1 red pixel PNG (base64)
const RED_PIXEL_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

const getImage = tool({
  description:
    'Returns a sample image with a short caption. Call this when the user asks to see an image.',
  inputSchema: z.object({
    topic: z.string().optional().describe('Optional topic for the caption'),
  }),
  execute: async ({ topic }) => ({
    caption: topic
      ? `Caption: A small sample image (${topic}).`
      : 'Caption: A small red pixel image.',
    imageBase64: RED_PIXEL_BASE64,
    mediaType: 'image/png',
  }),
  // toModelOutput returns type 'content' with image file parts.
  // The AI SDK passes this through to the provider unchanged.
  // The Ollama provider maps image files into Ollama's native images array.
  toModelOutput: ({ output }) => ({
    type: 'content',
    value: [
      { type: 'text', text: output.caption },
      {
        type: 'file',
        mediaType: output.mediaType,
        data: { type: 'data', data: output.imageBase64 },
      },
    ],
  }),
});

async function main() {
  console.log(`=== Tool Result Image Example (model: ${MODEL}) ===\n`);

  const result = await generateText({
    model: ollama(MODEL),
    tools: { getImage },
    // isStepCount(2) allows the model to call the tool (step 1)
    // and then receive the tool result to generate a response (step 2).
    stopWhen: isStepCount(2),
    prompt:
      'Call the getImage tool to get a sample image, then describe what you see.',
    maxOutputTokens: 500,
  });

  for (const [i, step] of result.steps.entries()) {
    console.log(`Step ${i + 1}: finishReason=${step.finishReason}`);
    if (step.toolCalls.length > 0) {
      console.log(
        `  Tool calls: ${step.toolCalls.map((tc) => tc.toolName).join(', ')}`,
      );
    }
    if (step.toolResults.length > 0) {
      console.log(`  Tool results: ${step.toolResults.length}`);
    }
    if (step.text) {
      console.log(`  Text: ${step.text.slice(0, 200)}`);
    }
  }

  console.log('\n--- Final response ---');
  console.log(result.text || '(no text — model may not support vision)');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
