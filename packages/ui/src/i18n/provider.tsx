import { createInstance, type i18n as I18n } from 'i18next';
import { Direction } from 'radix-ui';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { chooseLanguage, directionOf, FALLBACK, type Language, type Messages } from 'vaults-ui/i18n/languages';

/*
 * Makes a translator for these languages. Anything missing falls back to English. Keys are flat, dots and all. Each
 * language's words are copied in, so words added later never reach the caller's own.
 */
export function createTranslator(languages: readonly Language[], language: string): I18n {
  const i18n = createInstance();
  void i18n.init({
    resources: Object.fromEntries(languages.map((l) => [l.tag, { translation: { ...l.messages } }])),
    lng: language,
    fallbackLng: FALLBACK,
    supportedLngs: languages.map((l) => l.tag),
    initAsync: false,
    keySeparator: false,
    nsSeparator: false,
    returnNull: false,
    returnEmptyString: false,
    interpolation: { escapeValue: false, prefix: '{', suffix: '}' }
  });
  return i18n;
}

export interface LanguageProviderProps {
  /** Every language the application has a file for, from `languagesFrom`. */
  languages: readonly Language[];
  /** The person's pick, when they made one. */
  pick?: string | null;
  children?: ReactNode;
}

/*
 * The one language provider. Words come from the files the application passes in and from `WithMessages`. The page's
 * `lang` and `dir`, and the direction the kit's parts are drawn in, follow the language shown.
 */
export function LanguageProvider({ languages, pick, children }: LanguageProviderProps) {
  const browser = typeof navigator === 'undefined' ? [] : navigator.languages;
  const language = chooseLanguage(languages, pick, browser);
  /* Made once in the language first shown: a later pick changes the language of the same translator. */
  const [first] = useState(language);
  const i18n = useMemo(() => createTranslator(languages, first), [languages, first]);
  useEffect(() => {
    if (i18n.language !== language) void i18n.changeLanguage(language);
  }, [i18n, language]);
  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = directionOf(language);
  }, [language]);
  return (
    <I18nextProvider i18n={i18n}>
      <Direction.Provider dir={directionOf(language)}>{children}</Direction.Provider>
    </I18nextProvider>
  );
}

/** The phrase for a key, in the language shown: `t('kit.public.label')`, `t('run.people', { count })`. */
export function useText(): (key: string, values?: Record<string, unknown>) => string {
  const { t } = useTranslation();
  return (key, values) => t(key, values ?? {}) as string;
}

/** The tag of the language shown. */
export function useLanguage(): string {
  return useTranslation().i18n.language;
}

/** Words a screen needs that the first download leaves out, by language tag. */
export type MoreMessages = Readonly<Record<string, Messages>>;

const ADDED = new WeakMap<I18n['store'], Set<MoreMessages>>();

/*
 * Adds words that came late to the translator before `children` are drawn, once per provider, so no screen shows a key.
 * A provider is known by its store, the one object every hook hands back unchanged.
 */
export function WithMessages({ more, children }: { more: MoreMessages; children?: ReactNode }) {
  const { i18n } = useTranslation();
  const added = ADDED.get(i18n.store) ?? new Set<MoreMessages>();
  ADDED.set(i18n.store, added);
  if (!added.has(more)) {
    for (const [tag, messages] of Object.entries(more)) {
      for (const words of [i18n.options.defaultNS].flat()) {
        if (typeof words === 'string') i18n.addResourceBundle(tag, words, messages, true, true);
      }
    }
    added.add(more);
  }
  return <>{children}</>;
}
