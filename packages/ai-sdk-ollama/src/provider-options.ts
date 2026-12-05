import { z } from 'zod';

// Shared by the Node and browser entries, so keep Node-only imports out of this file.

/**
 * Schema for validating Ollama provider options
 */
export const ollamaProviderOptionsSchema = z.object({
  /** Additional headers to include in requests */
  headers: z.record(z.string(), z.string()).optional(),
});

/**
 * Options for configuring Ollama provider calls
 */
export type OllamaProviderOptions = z.infer<typeof ollamaProviderOptionsSchema>;

/**
 * Schema for validating Ollama chat provider options
 */
export const ollamaChatProviderOptionsSchema =
  ollamaProviderOptionsSchema.extend({
    /** Enable structured output mode for object generation */
    structuredOutputs: z.boolean().optional(),
    /** Per-call `think`; overrides the model setting and `reasoning` */
    think: z
      .union([z.boolean(), z.enum(['low', 'medium', 'high', 'max'])])
      .optional(),
    /** Per-call `keep_alive`; overrides the model setting */
    keepAlive: z.union([z.string(), z.number()]).optional(),
  });

/**
 * Options for configuring Ollama chat model calls
 */
export type OllamaChatProviderOptions = z.infer<
  typeof ollamaChatProviderOptionsSchema
>;

/**
 * Schema for validating Ollama embedding provider options
 */
export const ollamaEmbeddingProviderOptionsSchema =
  ollamaProviderOptionsSchema.extend({
    /** Maximum number of embeddings to process in a single call */
    maxEmbeddingsPerCall: z.number().optional(),
  });

/**
 * Options for configuring Ollama embedding model calls
 */
export type OllamaEmbeddingProviderOptions = z.infer<
  typeof ollamaEmbeddingProviderOptionsSchema
>;
