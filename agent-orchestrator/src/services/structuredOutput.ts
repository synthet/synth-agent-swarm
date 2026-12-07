import { createHash } from "node:crypto";

/**
 * One JSON Schema per decision request, plus the local validator that checks
 * every reply against it. Provider-native enforcement narrows what a model can
 * write; this module is what decides whether a reply counts.
 *
 * Schemas use a portable subset that Claude API strict outputs, OpenAI and
 * Codex strict mode, and Bedrock all accept: one type per node, every property
 * required, additionalProperties false, enum and const. Range keywords are
 * checked here and stripped from the copy sent to providers.
 */

export type JsonSchema = Record<string, unknown>;

export const DECIDE_SCHEMA_VERSION = "swarm-decide/2";

export interface DecisionQuestion {
  type: "noul" | "choice" | "score";
  instructions?: string;
  criteria?: string[] | Record<string, string>;
}

export interface NoulAnswer {
  type: "noul";
  noul: number;
  explanation?: string;
}

export interface ChoiceAnswer {
  type: "choice";
  choice: string | null;
  confidence: number;
  probabilities: Record<string, number>;
  explanation?: string;
}

export interface ScoreAnswer {
  type: "score";
  score: number;
  confidence: number;
  probabilities: Record<string, number>;
  explanation?: string;
}

export type StructuredAnswer = NoulAnswer | ChoiceAnswer | ScoreAnswer;

export interface QuestionIndexEntry {
  /** Property name in the schema: q0, q1, ... */
  key: string;
  /** Caller's question id. */
  id: string;
  type: DecisionQuestion["type"];
  /** Choice labels, or score level descriptions, in index order. */
  options: string[];
}

export interface CompiledDecisionSchema {
  schema: JsonSchema;
  index: QuestionIndexEntry[];
  shapeHash: string;
}

/** Choice labels or score levels, in the order the indexes refer to. */
export function questionOptions(spec: DecisionQuestion): string[] {
  if (spec.type === "noul") return [];
  if (Array.isArray(spec.criteria)) return spec.criteria;
  return spec.criteria ? Object.keys(spec.criteria) : [];
}

function strictObject(properties: Record<string, JsonSchema>): JsonSchema {
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

function indexedProbs(prefix: string, count: number): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  for (let i = 0; i < count; i += 1) properties[`${prefix}${i}`] = { type: "number" };
  return strictObject(properties);
}

function range(count: number): number[] {
  return Array.from({ length: count }, (_, i) => i);
}

/**
 * Compile questions into an index-only schema. Property names are q0..qN and
 * o0../s0.., never caller ids or labels, so caller text stays out of cached
 * schemas and identical shapes share one grammar cache entry.
 */
export function compileDecisionSchema(
  questions: Record<string, DecisionQuestion>,
): CompiledDecisionSchema {
  const index: QuestionIndexEntry[] = [];
  const answerProps: Record<string, JsonSchema> = {};
  Object.entries(questions).forEach(([id, spec], i) => {
    const key = `q${i}`;
    const options = questionOptions(spec);
    if (spec.type !== "noul" && options.length === 0) {
      throw new Error(`Question ${id} (${spec.type}) needs at least one criteria entry.`);
    }
    index.push({ key, id, type: spec.type, options });
    if (spec.type === "noul") {
      answerProps[key] = strictObject({ p: { type: "number" }, why: { type: "string" } });
    } else if (spec.type === "choice") {
      answerProps[key] = strictObject({
        choice: { type: "integer", enum: range(options.length) },
        probs: indexedProbs("o", options.length),
        why: { type: "string" },
      });
    } else {
      answerProps[key] = strictObject({
        score: { type: "integer", enum: range(options.length) },
        probs: indexedProbs("s", options.length),
        why: { type: "string" },
      });
    }
  });
  const schema = strictObject({ answers: strictObject(answerProps) });
  return { schema, index, shapeHash: schemaHash(schema) };
}

export function schemaHash(schema: JsonSchema): string {
  return createHash("sha256").update(JSON.stringify(schema)).digest("hex").slice(0, 16);
}

export type DecisionValidation =
  | { ok: true; answers: Record<string, StructuredAnswer> }
  | { ok: false; reason: string };

/**
 * Probabilities are checked to lie in [0, 1], then renormalised here. When
 * they are all zero the chosen index gets all the mass. Confidence is the
 * probability of the chosen index, never a separate model-reported number.
 */
function normaliseProbs(raw: Record<string, number>, prefix: string, count: number, chosen: number): number[] | string {
  const values: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const value = raw[`${prefix}${i}`];
    if (value < 0 || value > 1) return `probability ${prefix}${i}=${value} is outside [0, 1]`;
    values.push(value);
  }
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return values.map((_, i) => (i === chosen ? 1 : 0));
  return values.map((value) => Number((value / total).toFixed(4)));
}

function explanation(why: unknown): { explanation?: string } {
  return typeof why === "string" && why.trim() ? { explanation: why.trim() } : {};
}

/** Fail closed: any shape mismatch rejects the whole reply. */
export function validateDecision(
  raw: unknown,
  compiled: CompiledDecisionSchema,
): DecisionValidation {
  const errors = validateAgainst(compiled.schema, raw);
  if (errors.length > 0) return { ok: false, reason: errors.slice(0, 3).join("; ") };
  const answersIn = (raw as { answers: Record<string, Record<string, unknown>> }).answers;
  const answers: Record<string, StructuredAnswer> = {};
  for (const entry of compiled.index) {
    const value = answersIn[entry.key];
    if (entry.type === "noul") {
      const p = value.p as number;
      if (p < 0 || p > 1) return { ok: false, reason: `${entry.key}.p=${p} is outside [0, 1]` };
      answers[entry.id] = { type: "noul", noul: p, ...explanation(value.why) };
      continue;
    }
    const chosen = (entry.type === "choice" ? value.choice : value.score) as number;
    const probs = normaliseProbs(
      value.probs as Record<string, number>,
      entry.type === "choice" ? "o" : "s",
      entry.options.length,
      chosen,
    );
    if (typeof probs === "string") return { ok: false, reason: `${entry.key}: ${probs}` };
    if (entry.type === "choice") {
      const probabilities: Record<string, number> = {};
      entry.options.forEach((label, i) => { probabilities[label] = probs[i]; });
      answers[entry.id] = {
        type: "choice",
        choice: entry.options[chosen],
        confidence: probs[chosen],
        probabilities,
        ...explanation(value.why),
      };
    } else {
      const probabilities: Record<string, number> = {};
      probs.forEach((p, i) => { probabilities[String(i)] = p; });
      answers[entry.id] = {
        type: "score",
        score: chosen,
        confidence: probs[chosen],
        probabilities,
        ...explanation(value.why),
      };
    }
  }
  return { ok: true, answers };
}

// ---------------------------------------------------------------------------
// Portable schema subset: validation of caller schemas and of values.

const ALLOWED_KEYWORDS = new Set([
  "type", "properties", "required", "additionalProperties", "enum", "const", "items",
  "minItems", "maxItems", "minimum", "maximum", "minLength", "maxLength", "description", "title",
]);
const RANGE_KEYWORDS = ["minItems", "maxItems", "minimum", "maximum", "minLength", "maxLength"];
const TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
const MAX_DEPTH = 10;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Problems that keep a caller schema out of the portable strict subset. An
 * empty list means every supported provider can take it as is.
 */
export function validatePortableSchema(schema: unknown, path = "$", depth = 0): string[] {
  if (!isObject(schema)) return [`${path}: a schema must be an object`];
  if (depth > MAX_DEPTH) return [`${path}: nesting deeper than ${MAX_DEPTH} levels`];
  const problems: string[] = [];
  for (const key of Object.keys(schema)) {
    if (!ALLOWED_KEYWORDS.has(key)) problems.push(`${path}: keyword "${key}" is not in the portable subset`);
  }
  const type = schema.type;
  if (typeof type !== "string" || !TYPES.has(type)) {
    problems.push(`${path}: "type" must be one of ${[...TYPES].join(", ")} (one type, no arrays)`);
    return problems;
  }
  if (depth === 0 && type !== "object") problems.push(`${path}: the root must be an object`);
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      problems.push(`${path}: "enum" must be a non-empty array`);
    } else if (schema.enum.some((v) => v !== null && typeof v === "object")) {
      problems.push(`${path}: "enum" values must be strings, numbers, booleans or null`);
    }
  }
  if (type === "object") {
    if (!isObject(schema.properties)) {
      problems.push(`${path}: an object needs "properties"`);
      return problems;
    }
    if (schema.additionalProperties !== false) {
      problems.push(`${path}: an object needs "additionalProperties": false`);
    }
    const keys = Object.keys(schema.properties);
    const required = Array.isArray(schema.required) ? schema.required : [];
    const missing = keys.filter((key) => !required.includes(key));
    if (missing.length > 0) problems.push(`${path}: every property must be required (missing ${missing.join(", ")})`);
    const unknown = required.filter((key) => typeof key !== "string" || !keys.includes(key));
    if (unknown.length > 0) problems.push(`${path}: "required" names unknown properties`);
    for (const key of keys) {
      problems.push(...validatePortableSchema(schema.properties[key], `${path}.${key}`, depth + 1));
    }
  } else if (schema.properties !== undefined || schema.required !== undefined) {
    problems.push(`${path}: "properties" and "required" belong to objects`);
  }
  if (type === "array") {
    if (!isObject(schema.items)) problems.push(`${path}: an array needs one "items" schema`);
    else problems.push(...validatePortableSchema(schema.items, `${path}[]`, depth + 1));
  } else if (schema.items !== undefined) {
    problems.push(`${path}: "items" belongs to arrays`);
  }
  for (const key of RANGE_KEYWORDS) {
    if (schema[key] !== undefined && (typeof schema[key] !== "number" || !Number.isFinite(schema[key]))) {
      problems.push(`${path}: "${key}" must be a number`);
    }
  }
  return problems;
}

/** Provider copy: range keywords removed, since Claude strict mode rejects most of them. */
export function providerSchema(schema: JsonSchema): JsonSchema {
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(schema)) {
    if (RANGE_KEYWORDS.includes(key)) continue;
    if (key === "properties" && isObject(value)) {
      const props: Record<string, JsonSchema> = {};
      for (const [name, child] of Object.entries(value)) props[name] = providerSchema(child as JsonSchema);
      out[key] = props;
    } else if (key === "items" && isObject(value)) {
      out[key] = providerSchema(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function typeOk(type: string, value: unknown): boolean {
  switch (type) {
    case "object": return isObject(value);
    case "array": return Array.isArray(value);
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return typeof value === "number" && Number.isInteger(value);
    case "boolean": return typeof value === "boolean";
    case "null": return value === null;
    default: return false;
  }
}

/** Errors for value against a portable-subset schema. Empty means valid. */
export function validateAgainst(schema: JsonSchema, value: unknown, path = "$"): string[] {
  const type = schema.type as string;
  if (!typeOk(type, value)) return [`${path}: expected ${type}`];
  const errors: string[] = [];
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => option === value)) {
    errors.push(`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
  }
  if ("const" in schema && schema.const !== value) errors.push(`${path}: must equal ${JSON.stringify(schema.const)}`);
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${path}: below minimum ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${path}: above maximum ${schema.maximum}`);
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) errors.push(`${path}: shorter than ${schema.minLength}`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) errors.push(`${path}: longer than ${schema.maxLength}`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) errors.push(`${path}: fewer than ${schema.minItems} items`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) errors.push(`${path}: more than ${schema.maxItems} items`);
    if (isObject(schema.items)) {
      value.forEach((item, i) => errors.push(...validateAgainst(schema.items as JsonSchema, item, `${path}[${i}]`)));
    }
  }
  if (isObject(value) && isObject(schema.properties)) {
    const props = schema.properties as Record<string, JsonSchema>;
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    for (const key of required) {
      if (!(key in value)) errors.push(`${path}.${key}: missing`);
    }
    for (const [key, child] of Object.entries(value)) {
      if (props[key]) errors.push(...validateAgainst(props[key], child, `${path}.${key}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${key}: not allowed`);
    }
  }
  return errors;
}

/** A value that satisfies schema, for dry runs. */
export function exampleValue(schema: JsonSchema): unknown {
  if ("const" in schema) return schema.const;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  switch (schema.type) {
    case "object": {
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries((schema.properties ?? {}) as Record<string, JsonSchema>)) {
        out[key] = exampleValue(child);
      }
      return out;
    }
    case "array": {
      const count = typeof schema.minItems === "number" ? schema.minItems : 0;
      return Array.from({ length: count }, () => exampleValue(schema.items as JsonSchema));
    }
    case "string": {
      const min = typeof schema.minLength === "number" ? schema.minLength : 0;
      return "dry-run".padEnd(min, "-");
    }
    case "number":
    case "integer":
      return typeof schema.minimum === "number" ? schema.minimum : 0;
    case "boolean": return false;
    default: return null;
  }
}
