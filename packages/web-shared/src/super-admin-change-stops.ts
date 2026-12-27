/** Where a change of the super admins sent from a wallet got to, and why one stopped, by name: loads nothing, so the page
 * that words them and the wallet that says them share it. */

/** How sending ended: every contract changed, some still to change, or all but those other keys hold. */
export const SUPER_ADMINS_STATE = { changed: 'changed', left: 'left', othersHold: 'others-hold' } as const;
export type SuperAdminsState = (typeof SUPER_ADMINS_STATE)[keyof typeof SUPER_ADMINS_STATE];

/** Why a change was not sent, or stopped after some of it was. */
export const CHANGE_STOP = {
  notThisChange: 'not-this-change',
  unread: 'unread',
  joinsMissing: 'joins-missing',
  notEnough: 'not-enough',
  notSent: 'not-sent',
  mayBeSent: 'may-be-sent',
  changedElsewhere: 'changed-elsewhere'
} as const;
export type ChangeStop = (typeof CHANGE_STOP)[keyof typeof CHANGE_STOP];

export class SuperAdminChangeStopped extends Error {
  constructor(
    readonly why: ChangeStop,
    readonly values: Readonly<Record<string, string | number>> = {}
  ) {
    super(`the change of the super admins stopped: ${why}`);
    this.name = 'SuperAdminChangeStopped';
  }
}
