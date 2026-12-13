import { JsonValue } from './safe-json';

export type JsonObject = { [key: string]: JsonValue };

export function isJsonObjectShape(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
