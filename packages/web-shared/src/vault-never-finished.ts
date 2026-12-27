/** Whether a vault can never be finished for how it was made: asked by the page's list and by the wallet's look alike. */

/** Whether finishing a vault is refused for how it was made, from the read of its deploy that finishing judges it by. False
 * while that cannot be read: the vault is named to the person, and finishing it reads this again. */
export async function canNeverBeFinished(
  readItsDeploy: () => Promise<{ readonly refusal: string | null } | null>
): Promise<boolean> {
  try {
    return ((await readItsDeploy())?.refusal ?? null) !== null;
  } catch {
    /* Not read is not refused. */
    return false;
  }
}
