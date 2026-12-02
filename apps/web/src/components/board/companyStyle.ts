import { useSyncExternalStore } from "react";

/** How the company area looks. A per-device choice, like the color theme. */
export type CompanyStyle = "glass" | "cartoon";

export const COMPANY_STYLES: ReadonlyArray<{
  readonly id: CompanyStyle;
  readonly label: string;
}> = [
  { id: "glass", label: "Glass" },
  { id: "cartoon", label: "Cartoon" },
];

export const DEFAULT_COMPANY_STYLE: CompanyStyle = "glass";

const STORAGE_KEY = "t3remix:company-style";
const listeners = new Set<() => void>();

const isCompanyStyle = (value: unknown): value is CompanyStyle =>
  value === "glass" || value === "cartoon";

function readStoredCompanyStyle(): CompanyStyle {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isCompanyStyle(stored) ? stored : DEFAULT_COMPANY_STYLE;
  } catch {
    return DEFAULT_COMPANY_STYLE;
  }
}

let current: CompanyStyle =
  typeof window === "undefined" ? DEFAULT_COMPANY_STYLE : readStoredCompanyStyle();

/** The page root carries the style, so dialogs and menus that portal out of a view follow it. */
export function paintCompanyStyle(style: CompanyStyle): void {
  document.documentElement.dataset.remixStyle = style;
}

export function getCompanyStyle(): CompanyStyle {
  return current;
}

export function setCompanyStyle(style: CompanyStyle): void {
  current = style;
  try {
    window.localStorage.setItem(STORAGE_KEY, style);
  } catch {
    // Storage can be off; the choice still holds until the page reloads.
  }
  paintCompanyStyle(style);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useCompanyStyle(): CompanyStyle {
  return useSyncExternalStore(subscribe, getCompanyStyle, () => DEFAULT_COMPANY_STYLE);
}

if (typeof window !== "undefined") {
  paintCompanyStyle(current);
  // Another window of the app changed it.
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return;
    current = readStoredCompanyStyle();
    paintCompanyStyle(current);
    for (const listener of listeners) listener();
  });
}
