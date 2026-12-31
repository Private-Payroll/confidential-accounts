/** Why an ask of the vault worker failed, as the one error class every ask the page makes of the worker refuses with,
 * and the words each kind of failure is said in. */
import { PROOF_CEILING_MS } from './proof-ceiling.js';

/** Why an ask of the vault worker failed: no answer in time, it stopped, an unreadable answer, a new worker did not
 * start, or a refusal of the worker's own. */
export type VaultAskFailure = 'took-too-long' | 'stopped' | 'unreadable-answer' | 'did-not-start' | 'answered';

/** Every failed ask of the vault worker; for a refusal of the worker's own, its message, error name, how a proof server
 * failed and its own mark that it sent nothing, as the worker gave them. */
export class VaultAskFailed extends Error {
  readonly ask: string;
  readonly reason: VaultAskFailure;
  readonly workerName?: string;
  readonly kind?: string;
  readonly nothingWasSent?: true;
  /** Why, without the sentence the refusal ended on, where the worker kept them apart. */
  readonly because?: string;
  constructor(
    ask: string,
    reason: VaultAskFailure,
    message: string,
    said: { name?: string; kind?: string; nothingWasSent?: true; because?: string } = {}
  ) {
    super(message);
    this.ask = ask;
    this.reason = reason;
    this.name = said.name ?? 'VaultAskFailed';
    if (said.name !== undefined) this.workerName = said.name;
    if (said.kind !== undefined) this.kind = said.kind;
    if (said.nothingWasSent === true) this.nothingWasSent = true;
    if (said.because !== undefined) this.because = said.because;
  }
}

const MINUTES = Math.round(PROOF_CEILING_MS / 60_000);
/** The name a person is given for that worker. */
export const WORKER = "the part of this page that works with the company's vaults";
export const FAILED_BECAUSE: Record<Exclude<VaultAskFailure, 'answered'>, string> = {
  'took-too-long':
    `${WORKER} said nothing for ${MINUTES} minutes, so this page stopped it. Try again with this page open ` +
    'in front and other heavy work closed.',
  stopped: `${WORKER} stopped before it answered. Try again; if it happens again, reload the page.`,
  'unreadable-answer':
    `${WORKER} sent an answer this page could not read, so this page stopped it. Try again; if it ` +
    'happens again, reload the page.',
  'did-not-start': `${WORKER} did not start.`
};
