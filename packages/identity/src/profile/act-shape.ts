import { ACT_INTENTS, type IntentShape } from './act-intents.js';

/* In a module of its own, so `request.ts` and `act-channel.ts`, which both offer it, hold neither each other nor the
 * channel; it reads the table of actions through its import, so a test can replace the table. */

/** The entry of an action this wallet runs, by name, or undefined: its fields, its calls and its outcome. */
export const intentShapeOf = (name: string): IntentShape | undefined => {
  const shapes = ACT_INTENTS as Readonly<Record<string, IntentShape>>;
  return Object.prototype.hasOwnProperty.call(shapes, name) ? shapes[name] : undefined;
};
