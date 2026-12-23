// Reads what an `npm run` command in the checks starts off package.json's scripts, for the tests that hold the checks.

const RUN = /^npm run ([\w:-]+)(?: -- (.*))?$/u;
const TOOL = /^(?:vitest|tsx|playwright) /u;

/** The script an `npm run <name> [-- args]` starts and its arguments, or null for any other command. */
const started = (command, scripts) => {
  const run = RUN.exec(command);
  const body = run === null ? undefined : scripts[run[1]];
  return body === undefined ? null : { body, args: run[2] === undefined ? '' : ` ${run[2]}` };
};

/** A script body that is one call of a tool, as `npx` would be typed for it; any other body as written. */
const typed = (body) => (TOOL.test(body) && !/&&|\|\||[;|]/u.test(body) ? `npx ${body}` : body);

/**
 * A command, followed by every command its script chains with `&&`, read down through `npm run`; a tool a script
 * calls is written as `npx` would be typed for it, with the arguments given.
 * @param {string} command @param {Record<string, string>} scripts
 * @returns {string[]} the command alone when it starts no script, or one that forgives a failure
 */
export const spelledOut = (command, scripts) => {
  const script = started(command, scripts);
  if (script === null || /\|\||;/u.test(script.body)) return [command];
  const parts = script.body.split('&&').map((part) => typed(part.trim()));
  parts[parts.length - 1] += script.args;
  return [command, ...parts.flatMap((part) => spelledOut(part, scripts))];
};
