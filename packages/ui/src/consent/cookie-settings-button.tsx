"use client";

import { openCookieSettings } from "./consent-store";

/**
 * The footer control that reopens the consent banner. A button, not a link:
 * it changes something on this page rather than going anywhere.
 */
export function CookieSettingsButton() {
  return (
    <button
      type="button"
      onClick={(event) => openCookieSettings(event.currentTarget)}
      className="text-ink-dim hover:text-ink cursor-pointer transition-colors"
    >
      Cookie settings
    </button>
  );
}
