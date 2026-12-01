import { CONSENT_STORAGE_KEY, readConsent, sendsPrivacySignal, serializeConsent } from "./consent";
import type { ConsentChoice } from "./consent";

/**
 * The visitor's consent as an external store, read with useSyncExternalStore.
 *
 * A store rather than component state because two unrelated parts of the page
 * need it: the banner, and the "Cookie settings" control in the footer that
 * reopens it. Both are in one React tree, so one module instance serves both.
 */

export type ConsentSnapshot =
  | { readonly status: "pending" }
  | {
      readonly status: "ready";
      readonly choice: ConsentChoice | null;
      readonly privacySignal: boolean;
      readonly hostname: string;
      readonly settingsOpen: boolean;
    };

/** What the server renders, and what the first client render must match. */
export const PENDING: ConsentSnapshot = { status: "pending" };

let snapshot: ConsentSnapshot = PENDING;
const listeners = new Set<() => void>();
let returnFocusTo: HTMLElement | null = null;

function readStored(): ConsentChoice | null {
  // Storage can throw (blocked site data, some private modes). No stored
  // choice is the honest fallback: the visitor is simply asked.
  try {
    return readConsent(window.localStorage.getItem(CONSENT_STORAGE_KEY));
  } catch {
    return null;
  }
}

function update(next: ConsentSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSnapshot(): ConsentSnapshot {
  if (snapshot.status === "pending") {
    const nav = window.navigator as Navigator & { globalPrivacyControl?: boolean };
    snapshot = {
      status: "ready",
      choice: readStored(),
      privacySignal: sendsPrivacySignal({
        globalPrivacyControl: nav.globalPrivacyControl,
        doNotTrack: nav.doNotTrack,
      }),
      hostname: window.location.hostname,
      settingsOpen: false,
    };
  }
  return snapshot;
}

export function getServerSnapshot(): ConsentSnapshot {
  return PENDING;
}

export function saveChoice(choice: ConsentChoice): void {
  try {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, serializeConsent(choice, new Date()));
  } catch {
    // Not persisted, so the banner asks again next visit. Still honoured now.
  }
  const current = getSnapshot();
  if (current.status === "ready") update({ ...current, choice, settingsOpen: false });
}

/** Reopens the banner. `trigger` gets focus back when it closes. */
export function openCookieSettings(trigger: HTMLElement | null): void {
  returnFocusTo = trigger;
  const current = getSnapshot();
  if (current.status === "ready") update({ ...current, settingsOpen: true });
}

export function closeCookieSettings(): void {
  const current = getSnapshot();
  if (current.status === "ready") update({ ...current, settingsOpen: false });
}

/** Hands focus back to whatever opened the settings, once. */
export function restoreFocus(): void {
  returnFocusTo?.focus();
  returnFocusTo = null;
}
