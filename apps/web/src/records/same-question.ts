/** Whether an answer kept from a read is for what is asked now, so one to an earlier question is never shown as this one's. */
export const isSame = (then: readonly unknown[], now: readonly unknown[]): boolean =>
  then.length === now.length && then.every((part, i) => Object.is(part, now[i]));
