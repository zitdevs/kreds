"use client";

import { useEffect, useSyncExternalStore } from "react";

import { clarityCookieExpiries, grantClarity, loadClarity, withdrawClarity } from "./clarity";
import { isClarityHost, resolveConsent } from "./consent";
import { ConsentBanner } from "./consent-banner";
import {
  closeCookieSettings,
  getServerSnapshot,
  getSnapshot,
  restoreFocus,
  saveChoice,
  subscribe,
} from "./consent-store";

export interface CookieConsentProps {
  readonly clarityProjectId: string;
  /** Exact hostnames Clarity may run on. Anything else (previews, localhost) never loads it. */
  readonly clarityHosts: readonly string[];
  readonly privacyHref: string;
}

/**
 * Asks before Microsoft Clarity loads, and loads it only after an accept.
 *
 * Nothing renders on the server: the answer lives in the visitor's browser,
 * so the banner appears after hydration, as a fixed overlay that shifts no
 * layout.
 */
export function CookieConsent({ clarityProjectId, clarityHosts, privacyHref }: CookieConsentProps) {
  const state = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const decision =
    state.status === "ready"
      ? resolveConsent({
          stored: state.choice,
          privacySignal: state.privacySignal,
          productionHost: isClarityHost(state.hostname, clarityHosts),
        })
      : null;
  const shouldLoad = decision?.loadClarity ?? false;

  // Syncing with an external system, Clarity's script, which is what an effect is for.
  useEffect(() => {
    if (!shouldLoad) return;
    loadClarity<HTMLScriptElement>(clarityProjectId, { document, window });
    grantClarity(window);
  }, [shouldLoad, clarityProjectId]);

  if (state.status !== "ready" || decision === null) return null;
  if (!decision.showBanner && !state.settingsOpen) return null;

  const reopened = state.settingsOpen;

  function finish() {
    if (reopened) restoreFocus();
  }

  function accept() {
    saveChoice("granted");
    finish();
  }

  function reject() {
    const wasRunning = typeof window.clarity === "function";
    withdrawClarity(window);
    for (const expiry of clarityCookieExpiries(window.location.hostname)) document.cookie = expiry;
    saveChoice("denied");
    // A tag that already ran keeps its listeners until the page goes away.
    // Reloading is the only way to be sure nothing of it is left running.
    if (wasRunning) window.location.reload();
    else finish();
  }

  function close() {
    closeCookieSettings();
    finish();
  }

  // Once there is an answer on record, Escape backs out of a reopened banner.
  const onDismiss = reopened && decision.choice !== null ? close : undefined;

  if (state.privacySignal) {
    return (
      <ConsentBanner
        variant="privacy-signal"
        privacyHref={privacyHref}
        takeFocus={reopened}
        onClose={close}
        {...(onDismiss ? { onDismiss } : {})}
      />
    );
  }

  return (
    <ConsentBanner
      variant="ask"
      privacyHref={privacyHref}
      takeFocus={reopened}
      current={decision.choice}
      onAccept={accept}
      onReject={reject}
      {...(onDismiss ? { onDismiss } : {})}
    />
  );
}

declare global {
  interface Window {
    clarity?: (...args: unknown[]) => void;
  }
}
