import { z } from "zod";

/**
 * Accept an object argument either as a real object or as a JSON string.
 * Some MCP clients stringify nested arguments, which made every z.record
 * input fail with "expected object, received string". Invalid JSON is left
 * as the string so the inner schema still rejects it.
 */
export function jsonArg<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess((value) => {
    if (typeof value !== "string") return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }, schema);
}
