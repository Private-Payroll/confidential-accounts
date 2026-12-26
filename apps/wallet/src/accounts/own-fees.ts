/** Whether the person chose, in this browser, to always pay network fees from their own DUST. */
import { readPref, writePref } from '../shell/prefs.js';

const KEY = 'always-pay-own-fees';
const YES = 'yes';

/** True once the person chose it: no fee payer is asked for them then, and each fee is still shown before it is paid. */
export const alwaysPaysOwnFees = (): boolean => readPref(KEY) === YES;

/** Keeps the choice, or forgets it. */
export const setAlwaysPaysOwnFees = (chosen: boolean): void => writePref(KEY, chosen ? YES : null);
