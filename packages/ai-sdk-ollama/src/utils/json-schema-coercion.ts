/**
 * Reconciling a model's output with the schema it was asked for.
 *
 * Two jobs: invent a value that satisfies a schema when generation fails
 * outright, and coerce near-misses (a number sent as a string, a scalar sent
 * where an array was asked for) into the shape the schema wants.
 */

import type { JSONSchema7 } from '@ai-sdk/provider';

// Basic Zod type interfaces to avoid dependency
interface ZodSchema {
  parse(data: unknown): unknown;
  safeParse(data: unknown): {
    success: boolean;
    data?: unknown;
    error?: unknown;
  };
}

interface ZodObject extends ZodSchema {
  shape: Record<string, ZodSchema>;
}

// Helper to check if something is a Zod schema
export function isZodSchema(schema: unknown): schema is ZodSchema {
  return (
    typeof schema === 'object' &&
    schema !== null &&
    'parse' in schema &&
    typeof (schema as ZodSchema).parse === 'function'
  );
}

function isZodObject(schema: unknown): schema is ZodObject {
  return (
    isZodSchema(schema) &&
    'shape' in schema &&
    typeof (schema as ZodObject).shape === 'object'
  );
}

/**
 * Generate fallback values for a JSON schema or Zod schema
 */
export function generateFallbackValues(
  schema: unknown,
): Record<string, unknown> {
  const fallbacks: Record<string, unknown> = {};

  // Handle Zod schema
  if (isZodObject(schema)) {
    const shape = schema.shape;
    for (const [key, fieldSchema] of Object.entries(shape)) {
      fallbacks[key] = generateBasicFallbackFromZod(fieldSchema);
    }
    return fallbacks;
  }

  // Handle JSONSchema7
  if (
    typeof schema === 'object' &&
    schema !== null &&
    'type' in schema &&
    (schema as JSONSchema7).type === 'object' &&
    'properties' in schema &&
    (schema as JSONSchema7).properties
  ) {
    const jsonSchema = schema as JSONSchema7;
    const properties = jsonSchema.properties;
    if (properties && typeof properties === 'object') {
      for (const [key, fieldSchema] of Object.entries(properties)) {
        fallbacks[key] = generateFallbackValueFromJsonSchema(
          fieldSchema as JSONSchema7,
        );
      }
    }
  }

  return fallbacks;
}

/**
 * Generate a fallback value for a JSONSchema7
 */
function generateFallbackValueFromJsonSchema(schema: JSONSchema7): unknown {
  if (schema.type === 'string') {
    if (schema.format === 'email') {
      return 'user@example.com';
    }
    return '';
  }

  if (schema.type === 'number' || schema.type === 'integer') {
    return 0;
  }

  if (schema.type === 'boolean') {
    return false;
  }

  if (schema.type === 'array') {
    return [];
  }

  if (schema.type === 'object' && schema.properties) {
    const fallbacks: Record<string, unknown> = {};
    for (const [key, fieldSchema] of Object.entries(schema.properties)) {
      fallbacks[key] = generateFallbackValueFromJsonSchema(
        fieldSchema as JSONSchema7,
      );
    }
    return fallbacks;
  }

  if (schema.enum && schema.enum.length > 0) {
    return schema.enum[0];
  }

  if (schema.default !== undefined) {
    return schema.default;
  }

  return null;
}

/**
 * Generate basic fallback values for Zod schemas without full type introspection
 */
function generateBasicFallbackFromZod(schema: ZodSchema): unknown {
  // Try to safely parse some basic fallback values to determine type
  const testValues = [
    '', // string
    0, // number
    false, // boolean
    [], // array
    {}, // object
  ];

  for (const testValue of testValues) {
    const result = schema.safeParse(testValue);
    if (result.success) {
      return testValue;
    }
  }

  // If none work, try null or return a basic object
  const nullResult = schema.safeParse(null);
  if (nullResult.success) {
    return null;
  }

  // Default fallback - try empty object for complex types
  const objectResult = schema.safeParse({});
  if (objectResult.success) {
    return {};
  }

  return null;
}

/**
 * Attempt basic type coercion for Zod schemas
 */
function attemptZodTypeCoercion(value: unknown, schema: ZodSchema): unknown {
  // Try the original value first
  const originalResult = schema.safeParse(value);
  if (originalResult.success) {
    return originalResult.data;
  }

  // If value is object and schema expects object, handle recursively
  if (typeof value === 'object' && value !== null && isZodObject(schema)) {
    try {
      const fixed = fixTypeMismatches(value as Record<string, unknown>, schema);
      const recursiveResult = schema.safeParse(fixed);
      if (recursiveResult.success) {
        return recursiveResult.data;
      }
    } catch {
      // If recursive fixing fails, continue with other coercion attempts
    }
  }

  // Try type coercion
  if (typeof value === 'string') {
    // Try number
    const asNumber = Number.parseFloat(value);
    if (!Number.isNaN(asNumber)) {
      const numberResult = schema.safeParse(asNumber);
      if (numberResult.success) {
        return numberResult.data;
      }
    }

    // Try boolean
    const lowerValue = value.toLowerCase();
    if (lowerValue === 'true' || lowerValue === 'false') {
      const boolResult = schema.safeParse(lowerValue === 'true');
      if (boolResult.success) {
        return boolResult.data;
      }
    }
  }

  // Try fallback values
  const fallbacks = ['', 0, false, [], {}];
  for (const fallback of fallbacks) {
    const result = schema.safeParse(fallback);
    if (result.success) {
      return result.data;
    }
  }

  return value; // Return original if nothing works
}

/**
 * Attempt to fix type mismatches in generated objects
 */
export function fixTypeMismatches(
  object: Record<string, unknown>,
  schema: unknown,
): Record<string, unknown> {
  const fixed: Record<string, unknown> = {};

  // Handle Zod schema - use basic type coercion
  if (isZodObject(schema)) {
    const shape = schema.shape;
    for (const [key, fieldSchema] of Object.entries(shape)) {
      const value = object[key];
      fixed[key] = attemptZodTypeCoercion(value, fieldSchema);
    }
    return fixed;
  }

  // Handle JSONSchema7
  if (
    typeof schema === 'object' &&
    schema !== null &&
    'type' in schema &&
    (schema as JSONSchema7).type === 'object' &&
    'properties' in schema
  ) {
    const jsonSchema = schema as JSONSchema7;
    if (jsonSchema.properties) {
      for (const [key, fieldSchema] of Object.entries(jsonSchema.properties)) {
        const value = object[key];
        const field = fieldSchema as JSONSchema7;

        switch (field.type) {
          case 'string': {
            // Serialise non-string JSON values (numbers, objects, arrays).
            fixed[key] =
              value == null
                ? ''
                : typeof value === 'string'
                  ? value
                  : JSON.stringify(value);

            break;
          }
          case 'number':
          case 'integer': {
            if (typeof value === 'string') {
              const parsed = Number.parseFloat(value);
              fixed[key] = Number.isNaN(parsed) ? 0 : parsed;
            } else if (typeof value === 'number') {
              fixed[key] = value;
            } else {
              fixed[key] = 0;
            }

            break;
          }
          case 'boolean': {
            if (typeof value === 'boolean') {
              fixed[key] = value;
            } else if (typeof value === 'string') {
              fixed[key] = value.toLowerCase() === 'true';
            } else {
              fixed[key] = Boolean(value);
            }

            break;
          }
          case 'array': {
            fixed[key] = Array.isArray(value) ? value : [];

            break;
          }
          default: {
            if (field.type === 'object' && field.properties) {
              fixed[key] =
                typeof value === 'object' && value !== null
                  ? fixTypeMismatches(value as Record<string, unknown>, field)
                  : generateFallbackValues(field);
            } else if (field.enum && Array.isArray(field.enum)) {
              fixed[key] = field.enum.includes(value as string)
                ? value
                : field.enum[0];
            } else {
              fixed[key] = value;
            }
          }
        }
      }
    }
  }

  return fixed;
}

/** How to turn a value into the type its schema asks for. */
type Reshape = (value: unknown) => unknown;

/**
 * Find how to turn a value into the type its schema asks for, if it has another
 * type and there is a way. This handles cases where Ollama returns:
 * - An array when an object is expected
 * - A raw array when {elements: [...]} wrapper is expected
 * - An object when an array is expected
 */
export function findReshape(
  value: unknown,
  schema: unknown,
): Reshape | undefined {
  if (matchesSchemaType(value, schema)) return undefined;

  const shapes = schemaShapes(schema);
  const reshapes = shapes.map((shape) => reshapeFor(value, shape, schema));
  // Last resort: wrap the single object in an array
  if (
    matchesType(value, 'object') &&
    shapes.some((shape) => shape.type === 'array') &&
    itemsFit([value], schema)
  ) {
    reshapes.push((object) => [object]);
  }
  return reshapes.find(
    (reshape) => reshape && matchesSchemaType(reshape(value), schema),
  );
}

function reshapeFor(
  parsedObject: unknown,
  jsonSchema: JSONSchema7,
  root: unknown,
): Reshape | undefined {
  // Case 1: Schema expects object with "elements" array property (AI SDK array output pattern)
  // but model returned a raw array
  if (
    jsonSchema.type === 'object' &&
    jsonSchema.properties &&
    'elements' in jsonSchema.properties &&
    Array.isArray(parsedObject) &&
    elementsFit(parsedObject, root)
  ) {
    return (value) => ({ elements: value });
  }

  // Case 2: Schema expects an object but got an array
  // Try to extract first element if it's a single-element array containing an object
  if (
    jsonSchema.type === 'object' &&
    Array.isArray(parsedObject) &&
    parsedObject.length === 1 &&
    typeof parsedObject[0] === 'object' &&
    parsedObject[0] !== null &&
    !Array.isArray(parsedObject[0])
  ) {
    return (value) => (value as unknown[])[0];
  }

  // Case 3: Schema expects an array but got an object
  // Check if the object has properties that look like array items
  if (
    jsonSchema.type === 'array' &&
    typeof parsedObject === 'object' &&
    parsedObject !== null &&
    !Array.isArray(parsedObject)
  ) {
    const object = parsedObject as Record<string, unknown>;

    // If the object wraps the array in a property, extract it, unless the object
    // is an item itself or the array holds something else
    const isItem = isArrayItem(object, root);
    for (const key of ['elements', 'data', 'items']) {
      const wrapped = object[key];
      if (!isItem && Array.isArray(wrapped) && itemsFit(wrapped, root)) {
        return (value) => (value as Record<string, unknown>)[key];
      }
    }

    // If the object has numeric keys (0, 1, 2...), convert to array, unless one
    // huge index would fill it with gaps
    const keys = Object.keys(object);
    if (keys.every((k) => /^\d+$/.test(k))) {
      const keyAt = new Map(keys.map((key) => [Number(key), key]));
      let length = 0;
      for (const index of keyAt.keys()) length = Math.max(length, index + 1);
      // `0` and `00` are the same index, so an array would lose one of them.
      const isLossless = keyAt.size === keys.length;
      if (isLossless && length <= keys.length + 10_000) {
        const toArray: Reshape = (value) =>
          Array.from({ length }, (_, index) => {
            const key = keyAt.get(index);
            return key === undefined
              ? undefined
              : (value as Record<string, unknown>)[key];
          });
        if (itemsFit(toArray(object) as unknown[], root)) return toArray;
      }
    }
  }

  return undefined;
}

/** `typeof` has no "integer", so JSON Schema's needs its own check. */
export function matchesType(value: unknown, type: string): boolean {
  if (type === 'null') return value === null;
  if (type === 'array') return Array.isArray(value);
  // A whole number such as 1e999 is parsed as Infinity.
  if (type === 'integer')
    return Number.isInteger(value) || value === Infinity || value === -Infinity;
  if (type === 'object' && (value === null || Array.isArray(value)))
    return false;
  return typeof value === type;
}

/**
 * Look up a local `$ref` such as `#/definitions/person`. The path is a URI
 * fragment, so `person%20record` means `person record`.
 */
function resolveReference(reference: string, root: unknown): unknown {
  let path = reference;
  try {
    path = decodeURIComponent(reference);
  } catch {
    // A name with a bare `%`, so use it as written.
  }
  if (path !== '#' && !path.startsWith('#/')) return undefined;
  let target = root;
  for (const part of path.split('/').slice(1)) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    target = (target as Record<string, unknown> | undefined)?.[key];
  }
  return target;
}

/**
 * Ask every part of a combined schema the same question: all of `allOf` has to
 * agree, and one option of `anyOf` and `oneOf`. Undefined means that no part had
 * anything to say.
 */
function checkSchema(
  schema: unknown,
  root: unknown,
  ask: (part: JSONSchema7) => boolean | undefined,
  seen = new Map<string, boolean | undefined>(),
): boolean | undefined {
  if (schema === false) return false;
  if (typeof schema !== 'object' || schema === null) return undefined;
  const { $ref, allOf = [], anyOf, oneOf } = schema as JSONSchema7;
  if ($ref) {
    // Each reference is read once; one that leads back to itself adds nothing.
    if (!seen.has($ref)) {
      seen.set($ref, undefined);
      const target = resolveReference($ref, root);
      seen.set($ref, checkSchema(target, root, ask, seen));
    }
    return seen.get($ref);
  }

  const check = (part: unknown) => checkSchema(part, root, ask, seen);
  const results = [
    ask(schema),
    ...allOf.map((part: unknown) => check(part)),
    ...[anyOf, oneOf].map((options) => {
      const fits = options?.map((option: unknown) => check(option)) ?? [];
      if (fits.includes(true)) return true;
      return fits.length === 0 || fits.includes(undefined) ? undefined : false;
    }),
  ].filter((result) => result !== undefined);
  return results.length > 0 ? results.every(Boolean) : undefined;
}

const allowsType = ({ type }: JSONSchema7, wanted: string) =>
  !type || [type].flat().includes(wanted);

/** The schema for one item. A list describes the items of a tuple one by one. */
const itemSchema = ({ items, additionalItems }: JSONSchema7, index: number) =>
  Array.isArray(items) ? (items[index] ?? additionalItems) : items;

/** Whether every item has a type that the array schema allows. */
export function itemsFit(
  array: unknown[],
  schema: unknown,
  root: unknown = schema,
): boolean {
  const ask = (part: JSONSchema7) => {
    if (!allowsType(part, 'array')) return false;
    if (part.items === undefined) return undefined;
    return array.every((item, index) =>
      // A gap between numbered keys ends up as null.
      matchesSchemaType(item ?? null, itemSchema(part, index), root),
    );
  };
  return checkSchema(schema, root, ask) !== false;
}

/** Whether an array and its items fit the `elements` property. */
function elementsFit(array: unknown[], schema: unknown): boolean {
  const ask = (part: JSONSchema7) => {
    if (!allowsType(part, 'object')) return false;
    const elements: unknown = part.properties?.elements;
    return elements === undefined
      ? undefined
      : matchesSchemaType(array, elements, schema) &&
          itemsFit(array, elements, schema);
  };
  return checkSchema(schema, schema, ask) !== false;
}

/** Whether an object has what the array schema requires of an item. */
function isArrayItem(
  object: Record<string, unknown>,
  schema: unknown,
): boolean {
  const hasKeys = (part: JSONSchema7) => {
    if (!allowsType(part, 'object')) return false;
    return part.required?.length
      ? part.required.every(
          (key: string) =>
            Object.hasOwn(object, key) &&
            matchesSchemaType(object[key], part.properties?.[key], schema),
        )
      : undefined;
  };
  const ask = (part: JSONSchema7) =>
    allowsType(part, 'array')
      ? checkSchema(itemSchema(part, 0), schema, hasKeys)
      : false;
  return checkSchema(schema, schema, ask) === true;
}

/**
 * Top-level type check that looks inside anyOf, oneOf, allOf, enum, const and
 * local references. A schema it cannot read matches everything.
 */
export function matchesSchemaType(
  value: unknown,
  schema: unknown,
  root: unknown = schema,
  seen = new Map<string, boolean>(),
): boolean {
  if (typeof schema === 'boolean') return schema;
  if (typeof schema !== 'object' || schema === null) return true;

  const jsonSchema = schema as JSONSchema7;
  const { type, anyOf, oneOf, allOf, $ref } = jsonSchema;
  if ($ref) {
    // Draft 7 ignores everything next to a reference.
    const known = seen.get($ref);
    if (known !== undefined) return known;
    seen.set($ref, true); // A reference to itself says nothing more.
    const target = resolveReference($ref, root);
    const result = matchesSchemaType(value, target, root, seen);
    seen.set($ref, result);
    return result;
  }
  const matches = (option: unknown) =>
    matchesSchemaType(value, option, root, seen);
  // Values are compared by type only, like everything else here.
  const sameType = (option: unknown) =>
    option === null || Array.isArray(option)
      ? matchesType(value, option === null ? 'null' : 'array')
      : matchesType(value, typeof option);

  return (
    (!type ||
      [type].flat().some((allowed: string) => matchesType(value, allowed))) &&
    (!Array.isArray(jsonSchema.enum) || jsonSchema.enum.some(sameType)) &&
    (jsonSchema.const === undefined || sameType(jsonSchema.const)) &&
    (!anyOf || anyOf.some(matches)) &&
    (!oneOf || oneOf.some(matches)) &&
    (!allOf || allOf.every(matches))
  );
}

/**
 * Drop shapes that `reshapeFor` treats alike, so that a schema with many
 * alternatives does not multiply into millions of them.
 */
function distinct(shapes: JSONSchema7[]): JSONSchema7[] {
  const byKind = new Map(
    shapes.map((shape) => [
      `${String(shape.type)} ${'elements' in (shape.properties ?? {})}`,
      shape,
    ]),
  );
  return [...byKind.values()];
}

/** Names of the properties that any part of a schema lists. */
export function propertyNames(schema: unknown): Set<string> {
  const names = new Set<string>();
  checkSchema(schema, schema, ({ properties }) => {
    for (const name of Object.keys(properties ?? {})) names.add(name);
    return undefined;
  });
  return names;
}

/** Every plain `{ type, properties }` shape a combined schema allows. */
function schemaShapes(
  schema: unknown,
  root: unknown = schema,
  seen = new Map<string, JSONSchema7[]>(),
): JSONSchema7[] {
  if (typeof schema !== 'object' || schema === null) return [];

  const { type, properties, anyOf, oneOf, allOf, $ref } = schema as JSONSchema7;
  if ($ref) {
    const known = seen.get($ref);
    if (known) return known;
    seen.set($ref, []);
    const result = schemaShapes(resolveReference($ref, root), root, seen);
    seen.set($ref, result);
    return result;
  }
  const merge = (a: JSONSchema7, b: JSONSchema7): JSONSchema7 => ({
    type: b.type ?? a.type,
    properties: { ...a.properties, ...b.properties },
  });
  const combine = (shapes: JSONSchema7[], options: JSONSchema7[]) =>
    options.length === 0
      ? shapes
      : distinct(
          shapes.flatMap((shape) =>
            distinct(options).map((option) => merge(shape, option)),
          ),
        );

  let shapes: JSONSchema7[] = [type]
    .flat()
    .map((single: JSONSchema7['type']) => ({
      type: single,
      properties,
    }));
  for (const part of allOf ?? []) {
    shapes = combine(shapes, schemaShapes(part, root, seen));
  }
  for (const options of [anyOf, oneOf]) {
    shapes = combine(
      shapes,
      (options ?? []).flatMap((option: unknown) =>
        schemaShapes(option, root, seen),
      ),
    );
  }
  return shapes;
}
