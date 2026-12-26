/** The name a page gives the vault an act names, as the act's own field; none when it has no name for it. */
export const calledIn = (ask: { readonly called?: string }): { readonly called?: string } =>
  ask.called === undefined ? {} : { called: ask.called };
