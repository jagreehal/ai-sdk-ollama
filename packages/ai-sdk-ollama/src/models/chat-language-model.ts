import {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4FunctionTool,
  LanguageModelV4StreamPart,
  JSONSchema7,
  SharedV4Warning,
} from '@ai-sdk/provider';
import {
  ChatRequest,
  Message as OllamaMessage,
  ChatResponse,
  Tool,
} from 'ollama';
import type { AbortableStream, OllamaClient } from '../ollama-client';
import { OllamaChatSettings } from '../provider';
import { OllamaError, rethrowIfAborted } from '../utils/ollama-error';
import {
  createToolDefinitionMap,
  executeReliableToolCalls,
  extractToolResultsFromPrompt,
  extractToolResultsFromMessages,
  forceCompletion,
  resolveToolCallingOptions,
  type ToolDefinition,
  type ResolvedToolCallingOptions,
} from '../utils/tool-calling-reliability';
import {
  attemptSchemaRecovery,
  resolveObjectGenerationOptions,
  type ObjectGenerationOptions,
} from '../utils/object-generation-reliability';
import { generateFallbackValues } from '../utils/json-schema-coercion';
import {
  buildChatRequest,
  getCallOptions,
  getLatestUserMessage,
  getLatestUserPromptText,
  resolveThink,
} from './chat-request';
import {
  aggregateUsage,
  buildGenerationResult,
  buildObjectGenerationResult,
  isRepeatedCall,
  parseOllamaToolCalls,
  type GenerateResult,
} from './chat-result';
import { createChunkTransformer } from './chat-stream';

export interface OllamaChatConfig {
  client: OllamaClient;
  provider: string;
}

/**
 * Cancellation is not a retryable failure: rethrow so the reliability paths
 * neither retry nor fall back on an aborted request. Call with no `error` at
 * the top of a retry attempt, and with the caught error from a catch that
 * would otherwise recover.
 */
/** Requests made for one call, shared by the reliability features. */
interface Attempts {
  used: number;
  max: number;
  responses: ChatResponse[];
}

export class OllamaChatLanguageModel implements LanguageModelV4 {
  readonly specificationVersion = 'v4' as const;

  // V3 uses supportedUrls with media type patterns as keys
  // Ollama supports images via URLs, files, and base64
  readonly supportedUrls: Record<string, RegExp[]> = {
    'image/*': [
      /^https?:\/\/.*\.(jpg|jpeg|png|gif|webp|bmp|svg)(\?.*)?$/i,
      /^data:image\/[^;]+;base64,/i, // Data URLs
    ],
  };

  constructor(
    public readonly modelId: string,
    public readonly settings: OllamaChatSettings,
    private readonly config: OllamaChatConfig,
  ) {}

  get provider(): string {
    return this.config.provider;
  }

  get supportsStructuredOutputs(): boolean {
    return this.settings.structuredOutputs ?? false;
  }

  private chat(
    request: ChatRequest & { stream: true },
    abortSignal?: AbortSignal,
  ): Promise<AbortableStream<ChatResponse>>;
  private chat(
    request: ChatRequest & { stream?: false },
    abortSignal?: AbortSignal,
  ): Promise<ChatResponse>;
  private chat(
    request: ChatRequest,
    abortSignal?: AbortSignal,
  ): Promise<ChatResponse | AbortableStream<ChatResponse>> {
    const chat = this.config.client.chat.bind(this.config.client) as (
      request: ChatRequest,
      options?: { signal?: AbortSignal },
    ) => Promise<ChatResponse | AbortableStream<ChatResponse>>;

    return abortSignal ? chat(request, { signal: abortSignal }) : chat(request);
  }

  async doGenerate(
    options: LanguageModelV4CallOptions,
  ): Promise<GenerateResult> {
    const {
      messages,
      options: ollamaOptions,
      format,
      tools,
      warnings,
      keep_alive,
    } = getCallOptions(this.settings, options);

    const think = resolveThink(this.settings, options);

    const functionTools = (options.tools ?? []).filter(
      (tool): tool is LanguageModelV4FunctionTool => tool.type === 'function',
    );

    // Use reliability features for tool calling when explicitly enabled
    // By default (false), let the AI SDK handle the multi-turn tool calling flow naturally
    // This ensures compatibility with standard AI SDK patterns
    const reliabilityEnabled =
      functionTools.length > 0 && (this.settings.reliableToolCalling ?? false);

    const isReliableJSON =
      options.responseFormat?.type === 'json' &&
      (this.settings.reliableObjectGeneration ?? true);
    const objectOptions = resolveObjectGenerationOptions(
      this.settings.objectGenerationOptions,
    );
    const attempts: Attempts = {
      used: 0,
      max: isReliableJSON ? Math.max(1, objectOptions.maxRetries) : Infinity,
      responses: [],
    };
    // Replies that were retried cost tokens too.
    const withTotalUsage = (result: GenerateResult): GenerateResult => ({
      ...result,
      usage: aggregateUsage(...attempts.responses),
    });

    if (reliabilityEnabled) {
      try {
        const reliabilityOptions = resolveToolCallingOptions(
          this.settings.toolCallingOptions,
        );
        const toolDefinitions = createToolDefinitionMap(functionTools);

        return withTotalUsage(
          await this.callWithReliableToolHandling({
            messages,
            ollamaOptions,
            format,
            ollamaTools: tools,
            warnings,
            originalOptions: options,
            toolDefinitions,
            reliabilityOptions,
            attempts,
            keep_alive,
          }),
        );
      } catch (error) {
        rethrowIfAborted(options.abortSignal, error);
        if (attempts.used >= attempts.max) {
          throw new OllamaError({
            message: error instanceof Error ? error.message : String(error),
            cause: error,
          });
        }
        if (this.settings.reliableToolCalling === true) {
          console.warn(
            'Reliable tool calling skipped:',
            error instanceof Error ? error.message : error,
          );
        }
      }
    }

    // Check for reliable object generation
    if (options.responseFormat?.type === 'json' && isReliableJSON) {
      const { schema } = options.responseFormat;
      try {
        return withTotalUsage(
          await this.callWithReliableObjectGeneration({
            messages,
            ollamaOptions,
            format,
            tools,
            warnings,
            originalOptions: options,
            schema: schema ?? {},
            objectOptions: {
              ...objectOptions,
              // Without a schema there are no default values to fall back to.
              useFallbacks: objectOptions.useFallbacks && schema !== undefined,
            },
            attempts,
            keep_alive,
          }),
        );
      } catch (error) {
        rethrowIfAborted(options.abortSignal, error);
        if (error instanceof OllamaError) throw error;
        if (this.settings.reliableObjectGeneration === true) {
          console.warn(
            'Reliable object generation skipped:',
            error instanceof Error ? error.message : error,
          );
        }
      }
    }

    // Regular tool calling (original implementation)
    try {
      const response = await this.chat(
        {
          ...buildChatRequest({
            modelId: this.modelId,
            messages,
            options: ollamaOptions,
            format,
            tools,
            keep_alive,
            think,
          }),
          stream: false,
        },
        options.abortSignal,
      );
      attempts.responses.push(response);

      return withTotalUsage(
        buildGenerationResult({
          modelId: this.modelId,
          messages,
          ollamaOptions,
          format,
          ollamaTools: tools,
          warnings,
          response,
          parsedToolCalls: parseOllamaToolCalls(response.message.tool_calls),
          completionMethod: 'natural',
          retryCount: 0,
          errors: [],
          reliable: false,
          keep_alive,
        }),
      );
    } catch (error) {
      throw new OllamaError({
        message: error instanceof Error ? error.message : String(error),
        cause: error,
      });
    }
  }

  private async performForceCompletion(parameters: {
    messages: OllamaMessage[];
    ollamaOptions: Record<string, unknown>;
    toolResults: Awaited<ReturnType<typeof executeReliableToolCalls>>;
    originalOptions: LanguageModelV4CallOptions;
    format?: string | Record<string, unknown>;
    /** Collects the response, for the token usage. */
    responses: ChatResponse[];
    keep_alive?: string | number;
  }): Promise<{ text: string; response: ChatResponse } | undefined> {
    const {
      messages,
      ollamaOptions,
      toolResults,
      originalOptions,
      format,
      responses,
      keep_alive,
    } = parameters;

    const think = resolveThink(this.settings, originalOptions);

    let followUpResponse: ChatResponse | undefined;

    const followUpModel = {
      doGenerate: async (callOptions: LanguageModelV4CallOptions) => {
        const prompt = callOptions.prompt;
        const followUpPrompt =
          typeof prompt === 'string' ? prompt : JSON.stringify(prompt);

        const followUpMessages = [
          ...messages,
          {
            role: 'user',
            content: followUpPrompt,
          },
        ];

        followUpResponse = await this.chat(
          {
            ...buildChatRequest({
              modelId: this.modelId,
              messages: followUpMessages,
              options: ollamaOptions,
              format,
              keep_alive,
              think,
            }),
            stream: false,
          },
          callOptions.abortSignal ?? originalOptions.abortSignal,
        );
        responses.push(followUpResponse);

        const followUpText = followUpResponse.message.content ?? '';

        return {
          content: followUpText
            ? [
                {
                  type: 'text',
                  text: followUpText,
                } satisfies LanguageModelV4Content,
              ]
            : [],
        };
      },
    };

    const originalQuestion =
      getLatestUserPromptText(originalOptions.prompt) ||
      getLatestUserMessage(messages) ||
      'the original user question';

    const completionText = await forceCompletion(
      followUpModel,
      originalQuestion,
      toolResults.map((result) => ({
        toolName: result.toolName,
        result: result.result,
      })) as Array<{ toolName: string; result: unknown }>,
      {
        responseFormat: originalOptions.responseFormat,
      },
    );

    if (!followUpResponse) {
      return undefined;
    }

    return {
      text: completionText,
      response: followUpResponse,
    };
  }

  /**
   * The repaired text when JSON was asked for, or the text itself, and why it
   * does not fit the schema, if so. `isDamaged` is for text nobody can read, as
   * opposed to a refusal or JSON of the wrong type.
   */
  private async repairJSONReply(
    text: string,
    { responseFormat, abortSignal }: LanguageModelV4CallOptions,
  ): Promise<{ text: string; error?: string; isDamaged?: boolean }> {
    if (
      responseFormat?.type !== 'json' ||
      this.settings.reliableObjectGeneration === false
    ) {
      return { text };
    }
    const recovery = await attemptSchemaRecovery(
      text,
      responseFormat.schema ?? {},
      {
        ...resolveObjectGenerationOptions(
          this.settings.objectGenerationOptions,
        ),
        attemptRecovery: false,
      },
    );
    rethrowIfAborted(abortSignal);
    return recovery.success
      ? { text: recovery.text ?? text }
      : {
          text,
          error: recovery.error,
          isDamaged: recovery.repaired === undefined,
        };
  }

  /**
   * Ask for the answer from tool results until it fits or the attempts run out.
   * Only the question is repeated, because starting over could run the tools
   * again. With `mustAnswer`, empty and failed replies are asked again too.
   */
  private async askUntilAnswered(parameters: {
    askForAnswer: () => Promise<
      { text: string; response: ChatResponse } | undefined
    >;
    mustAnswer: boolean;
    originalOptions: LanguageModelV4CallOptions;
    attempts: Attempts;
    maxAttempts: number;
    errors: string[];
  }): Promise<
    { response: ChatResponse; text: string; isDamaged?: boolean } | undefined
  > {
    const { askForAnswer, mustAnswer, originalOptions, attempts, errors } =
      parameters;
    let answer:
      { response: ChatResponse; text: string; isDamaged?: boolean } | undefined;

    for (;;) {
      rethrowIfAborted(originalOptions.abortSignal);
      let error = 'forced completion returned no final response';
      let isFinal = false;
      try {
        const followUp = await askForAnswer();
        if (followUp?.text.trim()) {
          const reply = await this.repairJSONReply(
            followUp.text,
            originalOptions,
          );
          // A damaged retry says less than the refusal before it.
          if (!answer || answer.isDamaged || !reply.isDamaged) {
            answer = { ...reply, response: followUp.response };
          }
          if (!reply.error) return answer;
          error = reply.error;
        } else {
          isFinal = !mustAnswer && !answer;
        }
      } catch (error_) {
        rethrowIfAborted(originalOptions.abortSignal, error_);
        if (!mustAnswer && !answer) throw error_;
        error = error_ instanceof Error ? error_.message : String(error_);
      }
      errors.push(`Attempt ${attempts.used}: ${error}`);
      if (isFinal || attempts.used >= parameters.maxAttempts) return answer;
      attempts.used++;
    }
  }

  private async callWithReliableToolHandling(parameters: {
    messages: OllamaMessage[];
    ollamaOptions: Record<string, unknown>;
    format?: string | Record<string, unknown>;
    ollamaTools?: Tool[];
    warnings: SharedV4Warning[];
    originalOptions: LanguageModelV4CallOptions;
    toolDefinitions: Record<string, ToolDefinition>;
    reliabilityOptions: ResolvedToolCallingOptions;
    /** Shared with object generation, so that JSON output has one limit. */
    attempts: Attempts;
    keep_alive?: string | number;
  }): Promise<GenerateResult> {
    const {
      messages,
      ollamaOptions,
      format,
      ollamaTools,
      warnings,
      originalOptions,
      toolDefinitions,
      reliabilityOptions,
      attempts,
      keep_alive,
    } = parameters;

    const think = resolveThink(this.settings, originalOptions);

    const errors: string[] = [];
    let lastResponse: ChatResponse | undefined;
    let hasRealReply = false;
    let executedResults:
      Awaited<ReturnType<typeof executeReliableToolCalls>> | undefined;
    let maxAttempts = Math.min(
      reliabilityOptions.maxRetries ?? 3,
      attempts.max,
    );

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      attempts.used = attempt;
      rethrowIfAborted(originalOptions.abortSignal);

      const response = await this.chat(
        {
          ...buildChatRequest({
            modelId: this.modelId,
            messages,
            options: ollamaOptions,
            format,
            tools: ollamaTools,
            keep_alive,
            think,
          }),
          stream: false,
        },
        originalOptions.abortSignal,
      );
      attempts.responses.push(response);

      const parsedToolCalls = parseOllamaToolCalls(response.message.tool_calls);
      const text = response.message.content ?? '';
      const hasText = text.trim().length > 0;

      // Text next to a tool call is not the final answer.
      const reply =
        parsedToolCalls.length === 0
          ? await this.repairJSONReply(text, originalOptions)
          : { text };

      // An empty or damaged retry says less than the refusal before it.
      const saysLess = !hasText || (reply.isDamaged && hasRealReply);
      if (!lastResponse || parsedToolCalls.length > 0 || !saysLess) {
        lastResponse = response;
      }
      if (hasText && reply.error && !reply.isDamaged) hasRealReply = true;

      if (hasText && reply.error) {
        errors.push(`Attempt ${attempt}: ${reply.error}`);
      }
      if (reply.error && attempt < attempts.max) {
        // No tool was called, so from here only the limit for JSON applies.
        maxAttempts = attempts.max;
        if (hasText) continue;
      }

      if (hasText && lastResponse !== response) break;

      if (hasText) {
        return buildGenerationResult({
          modelId: this.modelId,
          messages,
          ollamaOptions,
          format,
          ollamaTools,
          warnings,
          response,
          parsedToolCalls,
          completionMethod: 'natural',
          retryCount: attempt,
          errors,
          reliable: true,
          finalTextOverride: reply.text,
          keep_alive,
        });
      }

      // Extract tool results from the conversation history (AI SDK handles tool execution)
      const promptToolResults = extractToolResultsFromPrompt(
        originalOptions.prompt,
      );

      // Also extract tool results from the messages array (where AI SDK puts them)
      const messageToolResults = extractToolResultsFromMessages(messages);

      if (reliabilityOptions.forceCompletion) {
        try {
          // Combine tool results from both sources
          const allToolResults = [...promptToolResults, ...messageToolResults];

          let toolResults = allToolResults.map((result) => ({
            toolName: result.toolName,
            input: {} as Record<string, unknown>,
            result: result.result,
            success: true,
            toolCallId: result.toolCallId,
          }));

          // If we still don't have tool results, try to execute them manually
          if (
            toolResults.length === 0 &&
            parsedToolCalls.length > 0 &&
            Object.keys(toolDefinitions).length > 0
          ) {
            executedResults = await executeReliableToolCalls(
              parsedToolCalls.map(({ toolName, input }) => ({
                toolName,
                input,
              })),
              toolDefinitions,
              reliabilityOptions,
            );
            toolResults = executedResults.map((result) => ({
              ...result,
              toolCallId: undefined,
            }));
          }

          // A retry could only lose the tool call.
          if (toolResults.length === 0 && parsedToolCalls.length > 0) break;

          if (toolResults.length === 0) {
            errors.push(
              `Attempt ${attempt}: unable to synthesize final response without tool results`,
            );
            continue;
          }

          const askForAnswer = () =>
            this.performForceCompletion({
              messages,
              ollamaOptions,
              toolResults,
              originalOptions,
              format:
                originalOptions.responseFormat?.type === 'json'
                  ? format
                  : undefined,
              responses: attempts.responses,
              keep_alive,
            });
          const haveToolsRun = !!executedResults?.length;
          const answer = await this.askUntilAnswered({
            askForAnswer,
            mustAnswer: haveToolsRun,
            originalOptions,
            attempts,
            maxAttempts,
            errors,
          });
          attempt = attempts.used;

          if (answer) {
            return buildGenerationResult({
              modelId: this.modelId,
              messages,
              ollamaOptions,
              format,
              ollamaTools,
              warnings,
              response,
              followUpResponse: answer.response,
              parsedToolCalls: haveToolsRun
                ? []
                : parsedToolCalls.filter(
                    (call) => !isRepeatedCall(call, originalOptions.prompt),
                  ),
              completionMethod: 'forced',
              retryCount: attempt,
              errors,
              toolResults,
              reliable: true,
              finalTextOverride: answer.text,
              keep_alive,
            });
          }
        } catch (error) {
          rethrowIfAborted(originalOptions.abortSignal, error);
          errors.push(
            `Attempt ${attempt}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      } else {
        errors.push(
          `Attempt ${attempt}: model returned no final text${
            parsedToolCalls.length > 0 ? ' after executing tools' : ''
          }`,
        );
        // The caller wants to handle the tool call, and a retry could lose it.
        if (parsedToolCalls.length > 0) break;
      }
    }

    if (lastResponse) {
      // The caller must not run a tool again that has run here.
      const parsedToolCalls = executedResults?.length
        ? []
        : parseOllamaToolCalls(lastResponse.message.tool_calls);
      return buildGenerationResult({
        modelId: this.modelId,
        messages,
        ollamaOptions,
        format,
        ollamaTools,
        warnings,
        response: lastResponse,
        parsedToolCalls,
        toolResults: executedResults,
        completionMethod: 'incomplete',
        retryCount: attempts.used,
        errors,
        reliable: true,
        keep_alive,
      });
    }

    throw new Error(
      'Reliable tool calling failed without producing a response',
    );
  }

  private async callWithReliableObjectGeneration(parameters: {
    messages: OllamaMessage[];
    ollamaOptions: Record<string, unknown>;
    format?: string | Record<string, unknown>;
    tools?: Tool[];
    warnings: SharedV4Warning[];
    originalOptions: LanguageModelV4CallOptions;
    schema: JSONSchema7;
    objectOptions: ObjectGenerationOptions &
      Required<
        Pick<
          ObjectGenerationOptions,
          | 'attemptRecovery'
          | 'useFallbacks'
          | 'fixTypeMismatches'
          | 'enableTextRepair'
        >
      >;
    /** Shared with reliable tool calling, so that there is one limit. */
    attempts: Attempts;
    keep_alive?: string | number;
  }): Promise<GenerateResult> {
    const {
      messages,
      ollamaOptions,
      format,
      tools,
      warnings,
      originalOptions,
      schema,
      objectOptions,
      attempts,
      keep_alive,
    } = parameters;

    const think = resolveThink(this.settings, originalOptions);

    const errors: string[] = [];
    let lastResponse: ChatResponse | undefined;
    // The last reply that says something, e.g. a refusal or a tool call. Neither
    // default values nor a later empty or damaged reply may replace it.
    let realReply: ChatResponse | undefined;
    let lastError: OllamaError | undefined;

    for (let attempt = 1; attempts.used < attempts.max; attempt++) {
      attempts.used++;
      rethrowIfAborted(originalOptions.abortSignal);

      try {
        const response = await this.chat(
          {
            ...buildChatRequest({
              modelId: this.modelId,
              messages,
              options: ollamaOptions,
              format,
              tools,
              keep_alive,
              think,
            }),
            stream: false,
          },
          originalOptions.abortSignal,
        );
        attempts.responses.push(response);

        lastError = undefined;
        const text = response.message.content ?? '';

        if (parseOllamaToolCalls(response.message.tool_calls).length > 0) {
          realReply = response;
          break;
        }

        if (text.trim().length === 0) {
          lastResponse ??= response;
          errors.push(`Attempt ${attempt}: empty response from model`);
          continue;
        }
        lastResponse = response;

        // Try to validate the JSON against the schema
        try {
          const recovery = await attemptSchemaRecovery(
            text,
            schema,
            // Past repair, recovery can only invent values, so retry instead.
            { ...objectOptions, attemptRecovery: false },
          );
          rethrowIfAborted(originalOptions.abortSignal);

          if (recovery.success) {
            // Successfully validated!
            const recoveryMethod = recovery.repaired
              ? 'text_repair'
              : attempt > 1
                ? 'retry'
                : 'natural';
            return buildObjectGenerationResult({
              modelId: this.modelId,
              messages,
              ollamaOptions,
              format,
              tools,
              warnings,
              response,
              // Not `recovery.object`: parsing rounds large integers.
              text: recovery.text ?? text,
              recoveryMethod,
              retryCount: attempts.used,
              errors: errors.length > 0 ? errors : undefined,
              keep_alive,
            });
          } else {
            // `repaired` is only set once the reply has been read.
            if (recovery.repaired !== undefined) realReply = response;
            errors.push(
              `Attempt ${attempt}: schema validation failed - ${recovery.error}`,
            );
          }
        } catch (validationError) {
          errors.push(
            `Attempt ${attempt}: validation error - ${validationError instanceof Error ? validationError.message : String(validationError)}`,
          );
        }
      } catch (error) {
        rethrowIfAborted(originalOptions.abortSignal, error);
        lastError = new OllamaError({
          message: error instanceof Error ? error.message : String(error),
          cause: error,
        });
        errors.push(
          `Attempt ${attempt}: generation failed - ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    rethrowIfAborted(originalOptions.abortSignal);

    // Neither fallback values nor an earlier reply should hide a failed request.
    if (lastError) throw lastError;

    // If all attempts failed, try fallback values if enabled
    if (objectOptions.useFallbacks && !realReply) {
      try {
        const fallbackObject = generateFallbackValues(schema);
        const recovery = await attemptSchemaRecovery(
          fallbackObject,
          schema,
          objectOptions,
        );

        if (recovery.success && recovery.object && lastResponse) {
          return buildObjectGenerationResult({
            modelId: this.modelId,
            messages,
            ollamaOptions,
            format,
            tools,
            warnings,
            response: lastResponse,
            text: JSON.stringify(recovery.object),
            recoveryMethod: 'fallback',
            retryCount: attempts.used,
            errors,
            keep_alive,
          });
        }
      } catch (fallbackError) {
        errors.push(
          `Fallback generation failed: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`,
        );
      }
    }

    // A tool call, or out of attempts: hand back the reply.
    const finalResponse = realReply ?? lastResponse;
    if (finalResponse) {
      return buildGenerationResult({
        modelId: this.modelId,
        messages,
        ollamaOptions,
        format,
        ollamaTools: tools,
        warnings,
        response: finalResponse,
        parsedToolCalls: parseOllamaToolCalls(finalResponse.message.tool_calls),
        completionMethod: 'natural',
        retryCount: attempts.used,
        errors,
        reliable: false,
        keep_alive,
      });
    }

    throw new Error(
      `Object generation failed after ${attempts.used} attempts. Errors: ${errors.join(', ')}`,
    );
  }

  async doStream(options: LanguageModelV4CallOptions): Promise<{
    stream: ReadableStream<LanguageModelV4StreamPart>;
    request?: { body?: unknown };
    response?: { headers?: Record<string, string> };
  }> {
    const {
      messages,
      options: ollamaOptions,
      format,
      tools,
      warnings,
      keep_alive,
    } = getCallOptions(this.settings, options);

    const think = resolveThink(this.settings, options);

    try {
      const stream = await this.chat(
        {
          ...buildChatRequest({
            modelId: this.modelId,
            messages,
            options: ollamaOptions,
            format,
            tools,
            keep_alive,
            think,
          }),
          stream: true,
        },
        options.abortSignal,
      );

      const transformStream = createChunkTransformer({
        warnings,
        includeRawChunks: options.includeRawChunks,
      });

      // Create a readable stream from the async generator
      const readableStream = new ReadableStream({
        async start(controller) {
          try {
            for await (const chunk of stream) {
              // Ensure chunk is valid before enqueuing
              if (chunk && typeof chunk === 'object') {
                controller.enqueue(chunk);
              }
            }
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
        cancel() {
          // Stop the server-side generation when the consumer stops reading.
          stream.abort();
        },
      });

      return {
        stream: readableStream.pipeThrough(transformStream),
        request: {
          body: {
            model: this.modelId,
            messages,
            options: ollamaOptions,
            format,
            tools,
            ...(keep_alive !== undefined && { keep_alive }),
          },
        },
        response: {
          headers: {},
        },
      };
    } catch (error) {
      throw new OllamaError({
        message: error instanceof Error ? error.message : String(error),
        cause: error,
      });
    }
  }
}
