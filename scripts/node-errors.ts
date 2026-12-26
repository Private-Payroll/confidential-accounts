/** Puts the node's numeric refusal codes into words. */
import { NODE_ERROR_CODES } from 'vaults-core/midnight/node-refusal.js';

/** Turns "Custom error: 170" in any message into something readable. */
export function explainNodeError(text: string): string | null {
  const m = /Custom error:\s*(\d+)/.exec(text);
  if (!m) return null;
  const meaning = NODE_ERROR_CODES[m[1]!];
  return meaning ? `node rejection ${m[1]} = ${meaning}` : `node rejection ${m[1]} (not in our table)`;
}
