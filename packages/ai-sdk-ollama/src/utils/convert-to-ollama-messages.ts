import {
  LanguageModelV4Prompt,
  LanguageModelV4ToolResultOutput,
  SharedV4FileData,
  UnsupportedFunctionalityError,
} from '@ai-sdk/provider';
import { Message as OllamaMessage } from 'ollama';

import { parseToolArguments } from './tool-calling-reliability';

function normalizeImageDataForOllama(
  fileData: SharedV4FileData | URL | string | Uint8Array,
): string | null {
  // AI SDK v7 (LanguageModelV4) delivers file data as a tagged discriminated
  // union. Unwrap it to the underlying URL / string / bytes before normalizing.
  let imageData: URL | string | Uint8Array;
  if (
    fileData !== null &&
    typeof fileData === 'object' &&
    !(fileData instanceof URL) &&
    !(fileData instanceof Uint8Array) &&
    'type' in fileData
  ) {
    if (fileData.type === 'data') {
      imageData = fileData.data;
    } else if (fileData.type === 'url') {
      imageData = fileData.url;
    } else {
      // `reference` (provider file id) and `text` are not inline image data.
      return null;
    }
  } else {
    imageData = fileData;
  }

  if (imageData instanceof URL) {
    if (imageData.protocol === 'data:') {
      const base64Match = imageData.href.match(/data:[^;]+;base64,(.+)/);
      const extracted = base64Match?.[1];
      if (typeof extracted === 'string') return extracted;
      return imageData.href;
    }
    return imageData.href;
  }
  if (typeof imageData === 'string') {
    if (imageData.startsWith('data:')) {
      const base64Match = imageData.match(/data:[^;]+;base64,(.+)/);
      const extracted = base64Match?.[1];
      if (typeof extracted === 'string') return extracted;
    }
    return imageData;
  }
  if (imageData instanceof Uint8Array) {
    return Buffer.from(imageData).toString('base64');
  }
  return null;
}

/** Ollama chat accepts image files only. */
function assertImage(mediaType: string): void {
  if (!mediaType.startsWith('image/')) {
    throw new UnsupportedFunctionalityError({
      functionality: `file media type ${mediaType} (Ollama chat accepts only images)`,
    });
  }
}

function toolOutputToText(
  output: Exclude<LanguageModelV4ToolResultOutput, { type: 'content' }>,
): string {
  switch (output.type) {
    case 'text':
    case 'error-text': {
      return output.value;
    }
    case 'json':
    case 'error-json': {
      return JSON.stringify(output.value);
    }
    case 'execution-denied': {
      return output.reason
        ? `Tool execution denied: ${output.reason}`
        : 'Tool execution denied';
    }
    default: {
      return JSON.stringify(output);
    }
  }
}

/** Convert an AI SDK prompt to Ollama chat messages. */
export function convertToOllamaChatMessages(
  prompt: LanguageModelV4Prompt,
): OllamaMessage[] {
  const messages: OllamaMessage[] = [];

  for (const message of prompt) {
    switch (message.role) {
      case 'system': {
        messages.push({
          role: 'system',
          content: message.content,
        });
        break;
      }

      case 'user': {
        if (typeof message.content === 'string') {
          messages.push({
            role: 'user',
            content: message.content,
          });
        } else {
          const textParts = message.content
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('\n');

          const imageParts = message.content
            .filter(
              (part): part is Extract<typeof part, { type: 'file' }> =>
                part.type === 'file',
            )
            .map((part) => {
              assertImage(part.mediaType);
              return normalizeImageDataForOllama(part.data);
            })
            .filter((img): img is string => img !== null);

          messages.push({
            role: 'user',
            content: textParts,
            images: imageParts.length > 0 ? imageParts : undefined,
          });
        }
        break;
      }

      case 'assistant': {
        let content: string;
        let thinking: string | undefined;
        const toolCalls: Array<{
          id?: string;
          type: 'function';
          function: {
            name: string;
            arguments: Record<string, unknown>;
          };
        }> = [];

        if (typeof message.content === 'string') {
          content = message.content;
        } else {
          content = message.content
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('');

          // Ollama takes earlier reasoning in `thinking`, apart from `content`
          thinking = message.content
            .filter((part) => part.type === 'reasoning')
            .map((part) => part.text)
            .join('\n');

          for (const part of message.content) {
            if (part.type !== 'tool-call') {
              continue;
            }

            const arguments_ = parseToolArguments(part.input);

            toolCalls.push({
              id: part.toolCallId,
              type: 'function',
              function: {
                name: part.toolName,
                arguments: arguments_,
              },
            });
          }
        }

        messages.push({
          role: 'assistant',
          content,
          thinking: thinking || undefined,
          tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
        });
        break;
      }

      case 'tool': {
        if (typeof message.content === 'string') {
          messages.push({
            role: 'tool',
            content: message.content,
          });
        } else {
          for (const part of message.content) {
            if (part.type !== 'tool-result') continue;

            if (part.output.type === 'content') {
              const textParts: string[] = [];
              const imageParts: string[] = [];
              for (const item of part.output.value) {
                switch (item.type) {
                  case 'text': {
                    textParts.push(item.text);
                    break;
                  }
                  // AI SDK v7 consolidated the former `image-data` / `image-url`
                  // / `file-data` tool-result outputs into a single `file` part
                  // carrying a tagged `SharedV4FileData` payload.
                  case 'file': {
                    assertImage(item.mediaType);
                    const normalized = normalizeImageDataForOllama(item.data);
                    if (normalized) imageParts.push(normalized);
                    break;
                  }
                }
              }
              messages.push({
                role: 'tool',
                content: textParts.join('\n'),
                tool_name: part.toolName,
                images: imageParts.length > 0 ? imageParts : undefined,
              });
              continue;
            }

            messages.push({
              role: 'tool',
              content: toolOutputToText(part.output),
              tool_name: part.toolName,
            });
          }
        }
        break;
      }

      default: {
        const role = (message as { role: string }).role;
        throw new Error(
          `Unsupported message role: ${role}. Supported roles are: system, user, assistant, tool`,
        );
      }
    }
  }

  return messages;
}
