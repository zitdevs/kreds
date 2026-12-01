import { isAnalyticsDistinctId } from "@kreds/domain/analytics-identity";

/**
 * Identified product analytics, through the self-hosted ZitDevs Analytics
 * tracker.
 *
 * Off unless `NEXT_PUBLIC_ANALYTICS_WEBSITE_ID` is set at build time, which a
 * self-hosted instance has no reason to do. When on:
 *
 * - Nothing loads for a visitor whose browser sends Do Not Track or Global
 *   Privacy Control, and the tracker is told to honour Do Not Track as well.
 * - Page views are sent by this module, not by the tracker, with ids in paths
 *   replaced and no query string or fragment. A `before-send` hook applies the
 *   same rule to everything the tracker sends, and drops event data.
 * - A signed-in visitor is identified only by the pseudonymous Distinct ID the
 *   API hands out in `/auth/session`, and only when their account signed in
 *   through ZitID. The browser never holds the ZitID user id.
 */

export type Payload = Record<string, unknown> & {
  url?: string;
  referrer?: string;
  id?: string;
  data?: unknown;
};

export interface UmamiTracker {
  track(build: (props: Payload) => Payload): unknown;
  identify(id: string): unknown;
}

declare global {
  interface Window {
    umami?: UmamiTracker;
    kredsAnalyticsBeforeSend?: (type: string, payload: Payload) => Payload | null;
  }
}

const TRACKER_SRC = "https://analytics.zitdevs.com/script.js";
const BEFORE_SEND = "kredsAnalyticsBeforeSend";
const PLACEHOLDER = ":id";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The website id, or `null` when it is unset or not a UUID: analytics stays off. */
export function analyticsWebsiteId(raw: string | undefined): string | null {
  const value = raw?.trim();
  return value && UUID.test(value) ? value : null;
}

interface PrivacySignals {
  readonly doNotTrack?: string | null;
  readonly msDoNotTrack?: string | null;
  readonly globalPrivacyControl?: boolean;
}

/** True when the visitor's browser asks not to be tracked, in any of its spellings. */
export function doNotTrack(navigator: PrivacySignals, window: PrivacySignals = {}): boolean {
  const signal = navigator.doNotTrack ?? navigator.msDoNotTrack ?? window.doNotTrack;
  return signal === "1" || signal === "yes" || navigator.globalPrivacyControl === true;
}

function isIdSegment(segment: string): boolean {
  return (
    /^\d+$/.test(segment) ||
    UUID.test(segment) ||
    /^[0-9a-f]{16,}$/i.test(segment) ||
    /^kreds:/.test(segment) ||
    // A long token mixing letters and digits: a slug for a record, not a page.
    /^(?=.*\d)(?=.*[a-z])[a-z0-9_-]{20,}$/i.test(segment)
  );
}

/** A path with every id replaced, so a page view never names a person or a record. */
export function normalizeAnalyticsPath(pathname: string): string {
  const segments = pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => (isIdSegment(segment) ? PLACEHOLDER : segment));
  return `/${segments.join("/")}`;
}

function pathOf(url: string, origin: string): string | null {
  try {
    return normalizeAnalyticsPath(new URL(url, origin).pathname);
  } catch {
    return null;
  }
}

function referrerOf(referrer: string, origin: string): string | null {
  try {
    const url = new URL(referrer, origin);
    // Somebody else's page is reported by its origin alone.
    return url.origin === origin ? normalizeAnalyticsPath(url.pathname) : url.origin;
  } catch {
    return null;
  }
}

/**
 * The tracker's `before-send` hook: the last word on what leaves the browser.
 *
 * Only page views and identification are sent; error and performance reports
 * carry stack traces and URLs nobody normalized. Event data is dropped, and an
 * id that is not a Distinct ID is never sent.
 */
export function scrubPayload(type: string, payload: Payload, origin: string): Payload | null {
  if (type !== "event" && type !== "identify") return null;

  const { url, referrer, id, ...rest } = payload;
  const scrubbed: Payload = { ...rest };
  delete scrubbed.data;
  const path = typeof url === "string" ? pathOf(url, origin) : null;
  if (path) scrubbed.url = path;
  const from = typeof referrer === "string" && referrer ? referrerOf(referrer, origin) : null;
  if (from) scrubbed.referrer = from;
  if (isAnalyticsDistinctId(id)) scrubbed.id = id;
  return scrubbed;
}

/** Analytics must never break the app. */
function attempt(action: () => unknown): void {
  try {
    void Promise.resolve(action()).catch(() => undefined);
  } catch {
    // Best effort.
  }
}

/**
 * Orders the three things that arrive in any order: the tracker, the session,
 * and page views. A page view waits for both of the others, so the first view
 * of a signed-in visitor is attributed to them rather than sent anonymously.
 */
export function createAnalytics() {
  let tracker: UmamiTracker | null = null;
  /** `undefined` until the session has been read. */
  let identity: string | null | undefined;
  let identified: string | null = null;
  let path: string | null = null;

  const flush = () => {
    const ready = tracker;
    if (!ready || identity === undefined) return;
    if (identity !== identified) {
      // An empty id clears a previous one: the tracker keeps no other handle on it.
      const next = identity ?? "";
      attempt(() => ready.identify(next));
      identified = identity;
    }
    if (path !== null) {
      const url = path;
      path = null;
      attempt(() => ready.track((props) => ({ ...props, url })));
    }
  };

  return {
    trackerReady(loaded: UmamiTracker) {
      tracker = loaded;
      flush();
    },
    /** The session's Distinct ID, or `null` when there is nobody to identify. */
    identity(distinctId: string | null) {
      identity = isAnalyticsDistinctId(distinctId) ? distinctId : null;
      flush();
    },
    pageview(pathname: string) {
      path = normalizeAnalyticsPath(pathname);
      flush();
    },
  };
}

interface ScriptLike {
  src: string;
  defer: boolean;
  dataset: Record<string, string | undefined>;
  addEventListener(type: "load", listener: () => void): void;
}

interface DocumentLike<S extends ScriptLike> {
  createElement(tag: "script"): S;
  head: { appendChild(element: S): unknown };
}

/** Adds the tracker's script tag. `false` when analytics is off for this visitor. */
export function loadTracker<S extends ScriptLike>(
  document: DocumentLike<S>,
  navigator: PrivacySignals,
  websiteId: string | null,
  onLoad: () => void,
  window: PrivacySignals = {},
): boolean {
  if (!websiteId || doNotTrack(navigator, window)) return false;

  const script = document.createElement("script");
  script.defer = true;
  script.src = TRACKER_SRC;
  script.dataset["websiteId"] = websiteId;
  // Page views are sent by `trackPageview` with ids replaced, never by the tracker.
  script.dataset["autoTrack"] = "false";
  script.dataset["doNotTrack"] = "true";
  script.dataset["excludeSearch"] = "true";
  script.dataset["excludeHash"] = "true";
  script.dataset["beforeSend"] = BEFORE_SEND;
  script.addEventListener("load", onLoad);
  document.head.appendChild(script);
  return true;
}

/**
 * Read at build time and inlined into the bundle, hence `NEXT_PUBLIC_`. It is
 * not a secret: it is in every page that loads the tracker.
 */
const websiteId = analyticsWebsiteId(process.env["NEXT_PUBLIC_ANALYTICS_WEBSITE_ID"]);
const analytics = websiteId ? createAnalytics() : null;
let loaded = false;

/** Load the tracker once, in the browser, when analytics is on. */
export function loadAnalytics(): void {
  if (!analytics || loaded || typeof window === "undefined") return;
  loaded = true;
  const origin = window.location.origin;
  window[BEFORE_SEND] = (type, payload) => scrubPayload(type, payload, origin);
  // Older browsers put the signal on `window`, which the DOM types do not declare.
  const legacy: unknown = Reflect.get(window, "doNotTrack");
  loadTracker<HTMLScriptElement>(
    document,
    navigator,
    websiteId,
    () => {
      if (window.umami) analytics.trackerReady(window.umami);
    },
    typeof legacy === "string" ? { doNotTrack: legacy } : {},
  );
}

export function trackPageview(pathname: string): void {
  analytics?.pageview(pathname);
}

/** What `/auth/session` said: the Distinct ID, or `null` for anyone else. */
export function reportAnalyticsIdentity(distinctId: string | null | undefined): void {
  analytics?.identity(distinctId ?? null);
}
