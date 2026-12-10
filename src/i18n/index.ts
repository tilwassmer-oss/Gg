import de from './de.json';
import en from './en.json';

export type Lang = 'de' | 'en';
export type Key = keyof typeof de;

export const dictionaries: Record<Lang, Record<Key, string>> = { de, en };

let lang: Lang = detect();
const listeners = new Set<() => void>();

function detect(): Lang {
  try {
    const saved = localStorage.getItem('printcheck.lang');
    if (saved === 'de' || saved === 'en') return saved;
    return navigator.language?.toLowerCase().startsWith('de') ? 'de' : 'en';
  } catch {
    return 'de';
  }
}

export function getLang(): Lang {
  return lang;
}

export function setLang(l: Lang): void {
  lang = l;
  try {
    localStorage.setItem('printcheck.lang', l);
  } catch {
    /* ignore */
  }
  document.documentElement.lang = l;
  listeners.forEach((f) => f());
}

export function onLangChange(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

/** Translate key, replacing {name} placeholders. */
export function t(key: Key, params: Record<string, string | number> = {}): string {
  const s = dictionaries[lang][key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (k in params ? String(params[k]) : `{${k}}`));
}

/**
 * Help text: in Essential (simple = true) the short plain-language variant `<key>.simple` if there is one,
 * otherwise the full text.
 */
export function help(key: Key, simple: boolean, params: Record<string, string | number> = {}): string {
  const short = `${key}.simple`;
  return simple && short in dictionaries[lang] ? t(short as Key, params) : t(key, params);
}

/** Locale-aware number formatting. */
export function fmt(n: number, digits = 1): string {
  return n.toLocaleString(lang === 'de' ? 'de-DE' : 'en-US', {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  });
}
