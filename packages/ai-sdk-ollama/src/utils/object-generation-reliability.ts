/**
 * Object Generation Reliability Utilities for Ollama
 *
 * This module provides utilities to make Ollama object generation more reliable
 * and deterministic. It addresses common issues like:
 * - Schema validation failures
 * - Inconsistent results across multiple attempts
 * - Timeout and fetch errors
 * - Malformed JSON responses
 * - Type mismatches (strings vs numbers)
 */

import type { JSONSchema7 } from '@ai-sdk/provider';
import {
  findReshape,
  fixTypeMismatches,
  generateFallbackValues,
  itemsFit,
  isZodSchema,
  matchesSchemaType,
  matchesType,
} from './json-schema-coercion';
import {
  isWholeNumber,
  parseKeepingFractions,
  reshapeJSONText,
} from './json-numbers';
import { looksLikeJSON } from './json-prose';
import {
  getRepairFunction,
  parseJSONWithRepair,
  type RepairTextFunction,
} from './json-text-repair';

export interface ObjectGenerationOptions {
  /**
   * Maximum number of retry attempts for object generation
   */
  maxRetries?: number;

  /**
   * Whether to attempt schema recovery when validation fails.
   * Applies to fallback values only: a model reply of the wrong type is retried.
   */
  attemptRecovery?: boolean;

  /**
   * Whether to use fallback values when no reply could be read. They never
   * replace a refusal, or JSON that only needed the repair you turned off.
   */
  useFallbacks?: boolean;

  /**
   * Custom fallback values for specific fields
   */
  fallbackValues?: Record<string, unknown>;

  /**
   * Timeout for object generation in milliseconds
   */
  generationTimeout?: number;

  /**
   * Whether to validate and fix type mismatches during schema recovery.
   * Values in a model reply are returned as the model wrote them.
   */
  fixTypeMismatches?: boolean;

  /**
   * Custom repair function for malformed JSON or validation errors.
   * If provided, replaces the default cascade (jsonrepair then enhancedRepairText).
   */
  repairText?: RepairTextFunction;

  /**
   * Whether to enable automatic JSON repair for malformed LLM outputs.
   * Default: true. Uses jsonrepair then enhancedRepairText for edge cases.
   * Set to false to disable.
   */
  enableTextRepair?: boolean;
}

export interface ReliableObjectGenerationResult<T> {
  object: T;
  success: boolean;
  retryCount: number;
  errors?: string[];
  recoveryMethod?:
    'retry' | 'fallback' | 'type_fix' | 'text_repair' | 'natural';
}

const DEFAULT_OBJECT_GENERATION_OPTIONS: Required<
  Pick<
    ObjectGenerationOptions,
    | 'maxRetries'
    | 'attemptRecovery'
    | 'useFallbacks'
    | 'fixTypeMismatches'
    | 'enableTextRepair'
  >
> = {
  maxRetries: 3,
  attemptRecovery: true,
  useFallbacks: true,
  fixTypeMismatches: true,
  enableTextRepair: true, // Enabled by default
};

export function resolveObjectGenerationOptions(
  options?: ObjectGenerationOptions,
): ObjectGenerationOptions & typeof DEFAULT_OBJECT_GENERATION_OPTIONS {
  // An option set to undefined was not chosen, so its default applies.
  const chosen = Object.fromEntries(
    Object.entries(options ?? {}).filter(([, value]) => value !== undefined),
  );
  return {
    ...DEFAULT_OBJECT_GENERATION_OPTIONS,
    ...chosen,
  };
}

function describeMismatch(value: unknown, { type, $ref }: JSONSchema7): string {
  const actual =
    value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  // A combined schema, or a reference, has no single type to name.
  const expected = $ref
    ? []
    : [type].flat().filter((name) => name && !matchesType(value, name));
  return expected.length > 0
    ? `Expected ${expected.join(' or ')}, got ${actual}`
    : `Reply of type ${actual} does not fit the schema`;
}

/**
 * Validate and attempt to recover from schema validation failures
 */
export async function attemptSchemaRecovery(
  rawObject: unknown,
  schema: unknown,
  options: ObjectGenerationOptions = {},
): Promise<{
  success: boolean;
  object?: unknown;
  /** `object` as JSON text, with numbers as the model wrote them. */
  text?: string;
  error?: string;
  repaired?: boolean;
}> {
  // First, try to parse the raw object with repair if it's a string
  let parsedObject: unknown;
  let wasRepaired = false;
  let text: string | undefined;
  const repairFunction = getRepairFunction(options);

  if (typeof rawObject === 'string') {
    const parseResult = await parseJSONWithRepair(
      rawObject,
      repairFunction,
      schema,
    );

    if (!parseResult.success) {
      let { repaired } = parseResult;
      if (repaired === undefined && repairFunction !== getRepairFunction()) {
        // Without the built-in repair, only use it to tell a reply that says
        // something, such as a refusal, from damaged JSON.
        const builtIn = await attemptSchemaRecovery(rawObject, schema, {
          attemptRecovery: false,
        });
        // JSON it can read holds real data, which default values must not hide.
        repaired = builtIn.success ? false : builtIn.repaired;
      }
      if (repaired === undefined && !looksLikeJSON(rawObject)) repaired = false;
      return {
        success: false,
        error: 'Invalid JSON string - repair failed',
        repaired,
      };
    }

    parsedObject = parseResult.data;
    text = parseResult.text;
    wasRepaired = parseResult.repaired || false;
  } else {
    parsedObject = rawObject;
  }

  // Attempt to coerce the parsed object to match the schema type, unless the
  // caller turned off changes to the model's text
  const reshape =
    typeof rawObject === 'string' && !repairFunction
      ? undefined
      : findReshape(text ? parseKeepingFractions(text) : parsedObject, schema);
  if (reshape) {
    parsedObject = reshape(parsedObject);
    wasRepaired = true;
    text = text && reshapeJSONText(text, reshape);
  }
  // A repair can misread the reply, e.g. `["name": "John"]` as three strings.
  if (
    wasRepaired &&
    Array.isArray(parsedObject) &&
    !isZodSchema(schema) &&
    !itemsFit(
      text ? (parseKeepingFractions(text) as unknown[]) : parsedObject,
      schema,
    )
  ) {
    return {
      success: false,
      error: 'Repaired array has items of the wrong type',
      repaired: true,
    };
  }
  const isFraction =
    typeof parsedObject === 'number' && !!text && !isWholeNumber(text);

  try {
    // Try to validate with the appropriate schema
    if (isZodSchema(schema)) {
      const result = schema.safeParse(parsedObject);
      if (result.success) {
        return { success: true, object: result.data, repaired: wasRepaired };
      }
      throw new Error('Zod validation failed');
    } else {
      if (!matchesSchemaType(isFraction ? 0.5 : parsedObject, schema)) {
        throw new Error(describeMismatch(parsedObject, schema as JSONSchema7));
      }

      return {
        success: true,
        object: parsedObject,
        text,
        repaired: wasRepaired,
      };
    }
  } catch (error) {
    if (!options.attemptRecovery) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        repaired: wasRepaired,
      };
    }

    // Attempt recovery
    try {
      let recoveredObject = parsedObject;

      // Try to fix type mismatches
      if (
        options.fixTypeMismatches &&
        typeof parsedObject === 'object' &&
        parsedObject !== null
      ) {
        recoveredObject = fixTypeMismatches(
          parsedObject as Record<string, unknown>,
          schema,
        );
      }

      if (!matchesSchemaType(isFraction ? 0.5 : recoveredObject, schema)) {
        throw new Error(
          describeMismatch(recoveredObject, schema as JSONSchema7),
          { cause: error },
        );
      }

      return { success: true, object: recoveredObject, repaired: wasRepaired };
    } catch (recoveryError) {
      // If recovery fails, try using fallback values
      if (options.useFallbacks) {
        try {
          const fallbacks = generateFallbackValues(schema);
          const merged =
            typeof parsedObject === 'object' &&
            parsedObject !== null &&
            !Array.isArray(parsedObject)
              ? {
                  ...fallbacks,
                  ...(parsedObject as Record<string, unknown>),
                }
              : fallbacks;

          // No defaults are better than defaults of the wrong type.
          if (!isZodSchema(schema) && !matchesSchemaType(merged, schema)) {
            throw new Error('No fallback fits the schema');
          }

          return { success: true, object: merged, repaired: wasRepaired };
        } catch {
          return {
            success: false,
            error: `Recovery failed: ${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)}`,
            repaired: wasRepaired,
          };
        }
      }

      return {
        success: false,
        error: `Schema validation failed: ${error instanceof Error ? error.message : String(error)}`,
        repaired: wasRepaired,
      };
    }
  }
}

/**
 * Create a reliable object generation wrapper
 */
export function createReliableObjectGeneration<T>(
  generateObjectFunction: (
    options: Record<string, unknown>,
  ) => Promise<{ object: T }>,
  schema: unknown,
  options: ObjectGenerationOptions = {},
) {
  const resolvedOptions = resolveObjectGenerationOptions(options);

  return async (
    generationOptions: Record<string, unknown>,
  ): Promise<ReliableObjectGenerationResult<T>> => {
    const errors: string[] = [];

    for (let attempt = 1; attempt <= resolvedOptions.maxRetries; attempt++) {
      try {
        const result = await generateObjectFunction(generationOptions);

        // Try to validate the result
        const validation = await attemptSchemaRecovery(
          result.object,
          schema,
          resolvedOptions,
        );

        if (validation.success) {
          return {
            object: validation.object as T,
            success: true,
            retryCount: attempt,
            recoveryMethod: validation.repaired
              ? 'text_repair'
              : attempt > 1
                ? 'retry'
                : 'natural',
            errors: errors.length > 0 ? errors : undefined,
          };
        } else {
          errors.push(`Attempt ${attempt}: ${validation.error}`);
        }
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        errors.push(`Attempt ${attempt}: ${errorMessage}`);

        // If this is the last attempt, try fallback values
        if (
          attempt === resolvedOptions.maxRetries &&
          resolvedOptions.useFallbacks
        ) {
          try {
            const fallbacks = generateFallbackValues(schema);

            return {
              object: fallbacks as T,
              success: true,
              retryCount: attempt,
              recoveryMethod: 'fallback',
              errors,
            };
          } catch (fallbackError) {
            // Fallback also failed
            errors.push(
              `Fallback failed: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`,
            );
          }
        }
      }
    }

    // All attempts failed
    throw new Error(
      `Object generation failed after ${resolvedOptions.maxRetries} attempts. Errors: ${errors.join(', ')}`,
    );
  };
}

/**
 * Enhanced object generation with reliability features
 */
export async function reliableGenerateObject<T>(
  generateObjectFunction: (
    options: Record<string, unknown>,
  ) => Promise<{ object: T }>,
  options: Record<string, unknown>,
  schema: unknown,
  reliabilityOptions: ObjectGenerationOptions = {},
): Promise<ReliableObjectGenerationResult<T>> {
  const reliableGenerator = createReliableObjectGeneration(
    generateObjectFunction,
    schema,
    reliabilityOptions,
  );
  return await reliableGenerator(options);
}
