/**
 * Microsoft Clarity, loaded only after consent.
 *
 * The Consent API calls follow Clarity's ConsentV2 reference:
 * https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-consent-api-v2
 *
 * Ad storage is always denied: the site has no advertising, so there is
 * nothing to ask for.
 */

type ClarityFn = ((...args: unknown[]) => void) & { q?: unknown[][] };

export interface ClarityWindow {
  clarity?: ClarityFn;
}

interface ScriptLike {
  async?: boolean;
  src?: string;
  id?: string;
}

/** The slice of `document` this module touches, so tests can pass a fake. */
export interface ClarityDocument<S extends ScriptLike = ScriptLike> {
  createElement(tag: "script"): S;
  getElementById(id: string): unknown;
  head: { appendChild(node: S): unknown };
}

const SCRIPT_ID = "kreds-clarity";

/**
 * Injects Clarity's tag. Safe to call more than once.
 *
 * The queue stub is Clarity's own loader, kept as they ship it: the tag at
 * clarity.ms/tag/<id> calls window.clarity() on its first line, so without
 * the stub defined first it throws.
 */
export function loadClarity<S extends ScriptLike>(
  projectId: string,
  { document, window }: { document: ClarityDocument<S>; window: ClarityWindow },
): void {
  if (!projectId || document.getElementById(SCRIPT_ID)) return;

  if (!window.clarity) {
    const stub: ClarityFn = (...args: unknown[]) => {
      (stub.q = stub.q ?? []).push(args);
    };
    window.clarity = stub;
  }

  const script = document.createElement("script");
  script.id = SCRIPT_ID;
  script.async = true;
  script.src = `https://www.clarity.ms/tag/${projectId}`;
  document.head.appendChild(script);
}

/** Tells Clarity the visitor accepted. Queued if the tag is still loading. */
export function grantClarity(window: ClarityWindow): void {
  window.clarity?.("consentv2", { ad_Storage: "denied", analytics_Storage: "granted" });
}

/**
 * Tells Clarity the visitor withdrew. `consent, false` is the documented way
 * to erase Clarity's cookies and stop tracking until consent is given again.
 */
export function withdrawClarity(window: ClarityWindow): void {
  if (!window.clarity) return;
  window.clarity("consentv2", { ad_Storage: "denied", analytics_Storage: "denied" });
  window.clarity("consent", false);
}

/** Clarity's first-party cookies: the user id and the session id. */
const CLARITY_COOKIES = ["_clck", "_clsk"] as const;

/**
 * `document.cookie` assignments that expire Clarity's cookies, whichever
 * domain they were written on. Clarity sets them on the widest domain it can,
 * so the host-only form alone would leave them behind.
 *
 * Stops one label short of the top-level domain: a browser rejects a cookie
 * on a bare public suffix anyway.
 */
export function clarityCookieExpiries(hostname: string): string[] {
  const labels = hostname.split(".");
  const domains: string[] = [];
  for (let i = 0; i < labels.length - 1; i++) domains.push(labels.slice(i).join("."));

  return CLARITY_COOKIES.flatMap((name) => [
    `${name}=; Max-Age=0; Path=/`,
    ...domains.map((domain) => `${name}=; Max-Age=0; Path=/; Domain=${domain}`),
  ]);
}
