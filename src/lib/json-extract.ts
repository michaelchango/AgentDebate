/**
 * Extracts and parses the first valid JSON object or array from an LLM text response,
 * tolerating markdown code fences and surrounding prose.
 */

/**
 * Repairs a payload that was cut off mid-structure (for example when the model
 * hit its token limit) by closing the open string and containers.
 *
 * Returns null when the text does not look like a truncated JSON value.
 */
function repairTruncatedJson(text: string): string | null {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let stringStart = -1;
  // Index right after the most recently closed string, so trailing text can be
  // classified as inside or outside a string.
  let lastStringEnd = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      if (inString) {
        inString = false;
        lastStringEnd = i + 1;
      } else {
        inString = true;
        stringStart = i;
      }
      continue;
    }
    if (inString) continue;
    if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') stack.pop();
  }

  if (stack.length === 0 && !inString) return null;

  let candidate = text;

  if (inString) {
    const before = candidate.slice(0, stringStart).trimEnd();
    const previousChar = before.slice(-1);
    const container = stack[stack.length - 1];
    // A string inside an array is always a value; inside an object it is a key
    // when it directly follows "," or "{".
    const isTruncatedKey =
      container === '{' && (previousChar === ',' || previousChar === '{');

    if (isTruncatedKey) {
      // The key never received a value, so drop it entirely.
      candidate = before.replace(/,\s*$/, '');
    } else {
      // A dangling escape would escape the closing quote we are about to add.
      let backslashes = 0;
      for (let i = candidate.length - 1; i >= 0 && candidate[i] === '\\'; i--) backslashes++;
      if (backslashes % 2 === 1) candidate = candidate.slice(0, -1);
      candidate += '"';
    }
  }

  // Drop a half-written literal such as "tru" or "fal", but only when the tail
  // sits outside a string and is a strict prefix of a real JSON literal.
  const tail = candidate.match(/[A-Za-z]*$/);
  if (tail && tail.index !== undefined && tail.index >= lastStringEnd && tail[0].length > 0) {
    const isPartialLiteral = ['true', 'false', 'null'].some(
      (literal) => literal.length > tail[0].length && literal.startsWith(tail[0])
    );
    if (isPartialLiteral) {
      candidate = candidate.slice(0, tail.index);
    }
  }

  // Drop a key whose value never arrived.
  candidate = candidate.replace(/"(?:[^"\\]|\\.)*"\s*:\s*$/, '');

  // Drop a dangling comma before the closing bracket.
  candidate = candidate.replace(/,\s*$/, '');

  for (let i = stack.length - 1; i >= 0; i--) {
    candidate += stack[i] === '{' ? '}' : ']';
  }

  return candidate;
}

export function extractJson<T = unknown>(raw: string): T {
  const trimmed = raw.trim();

  // 1. Direct parse attempt
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // continue
  }

  // 2. Strip ```json ... ``` or ``` ... ``` fences
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim()) as T;
    } catch {
      // continue
    }
  }

  // 3. Balanced brace / bracket scan
  const startObj = trimmed.indexOf('{');
  const startArr = trimmed.indexOf('[');
  let start = -1;
  let openChar = '{';
  let closeChar = '}';

  if (startObj !== -1 && (startArr === -1 || startObj < startArr)) {
    start = startObj;
  } else if (startArr !== -1) {
    start = startArr;
    openChar = '[';
    closeChar = ']';
  }

  if (start !== -1) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (!inString) {
        if (ch === openChar) depth++;
        else if (ch === closeChar) {
          depth--;
          if (depth === 0) {
            const candidate = trimmed.slice(start, i + 1);
            return JSON.parse(candidate) as T;
          }
        }
      }
    }
  }

  // 4. The payload was cut off (token limit or interrupted stream): rebuild the
  //    missing tail so a partial result is still usable. Repairing starts at the
  //    opening brace, so explanatory prose in front of it does not get in the way.
  const repaired = repairTruncatedJson(start !== -1 ? trimmed.slice(start) : trimmed);
  if (repaired) {
    try {
      return JSON.parse(repaired) as T;
    } catch {
      // continue
    }
  }

  throw new Error(`Failed to extract JSON from model output: ${trimmed.slice(0, 200)}`);
}
