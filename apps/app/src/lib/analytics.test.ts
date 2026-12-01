import { describe, expect, it, vi } from "vitest";

import {
  analyticsWebsiteId,
  createAnalytics,
  doNotTrack,
  loadTracker,
  normalizeAnalyticsPath,
  scrubPayload,
  type Payload,
  type UmamiTracker,
} from "./analytics";

const WEBSITE = "25cde335-408e-425b-be19-8b90ba66281c";
const DISTINCT_ID = "kreds:e395d20e44176459bfef57508503bb84658c9fa3";
const ORIGIN = "https://app.kreds.sh";

describe("the website id", () => {
  it("is read from the build-time variable, and only when it is a UUID", () => {
    expect(analyticsWebsiteId(WEBSITE)).toBe(WEBSITE);
    expect(analyticsWebsiteId(` ${WEBSITE} `)).toBe(WEBSITE);
    expect(analyticsWebsiteId(undefined)).toBeNull();
    expect(analyticsWebsiteId("")).toBeNull();
    expect(analyticsWebsiteId("kreds")).toBeNull();
  });
});

describe("Do Not Track", () => {
  it("is honoured however the browser spells it", () => {
    expect(doNotTrack({ doNotTrack: "1" })).toBe(true);
    expect(doNotTrack({ doNotTrack: "yes" })).toBe(true);
    expect(doNotTrack({ msDoNotTrack: "1" })).toBe(true);
    expect(doNotTrack({ globalPrivacyControl: true })).toBe(true);
    expect(doNotTrack({}, { doNotTrack: "1" })).toBe(true);
    expect(doNotTrack({ doNotTrack: "0" })).toBe(false);
    expect(doNotTrack({ doNotTrack: null })).toBe(false);
  });
});

describe("page paths", () => {
  it("replace ids with a placeholder, so no path names a person or a record", () => {
    expect(normalizeAnalyticsPath("/")).toBe("/");
    expect(normalizeAnalyticsPath("/leaderboard")).toBe("/leaderboard");
    expect(normalizeAnalyticsPath("/leaderboard/")).toBe("/leaderboard");
    expect(normalizeAnalyticsPath("/access/4242")).toBe("/access/:id");
    expect(normalizeAnalyticsPath(`/users/${WEBSITE}/profile`)).toBe("/users/:id/profile");
    expect(normalizeAnalyticsPath(`/x/${"ab12".repeat(5)}`)).toBe("/x/:id");
    expect(normalizeAnalyticsPath("/r/Abc123defGhi456jklMno789")).toBe("/r/:id");
    expect(normalizeAnalyticsPath(`/u/${DISTINCT_ID}`)).toBe("/u/:id");
  });
});

describe("what leaves the browser", () => {
  const payload: Payload = {
    website: WEBSITE,
    hostname: "app.kreds.sh",
    url: `${ORIGIN}/access/4242?grant=private#top`,
    referrer: "https://github.com/isaac/kreds/pull/12?x=1",
    title: "Kreds",
    id: DISTINCT_ID,
    data: { email: "isaac@example.com" },
  };

  it("carries normalized paths, a referrer's origin only, the Distinct ID and no event data", () => {
    expect(scrubPayload("event", payload, ORIGIN)).toEqual({
      website: WEBSITE,
      hostname: "app.kreds.sh",
      url: "/access/:id",
      referrer: "https://github.com",
      title: "Kreds",
      id: DISTINCT_ID,
    });
  });

  it("keeps a same-origin referrer as a normalized path", () => {
    expect(scrubPayload("event", { ...payload, referrer: "/access/4242" }, ORIGIN)?.referrer).toBe(
      "/access/:id",
    );
  });

  it("drops an id that is not a Distinct ID", () => {
    expect(
      scrubPayload("identify", { ...payload, id: "isaac@example.com" }, ORIGIN),
    ).not.toHaveProperty("id");
  });

  /** Error and performance reports carry stack traces and URLs nobody has normalized. */
  it("sends only page views and identification", () => {
    expect(scrubPayload("identify", payload, ORIGIN)).not.toBeNull();
    expect(scrubPayload("error", payload, ORIGIN)).toBeNull();
    expect(scrubPayload("performance", payload, ORIGIN)).toBeNull();
  });
});

function fakeTracker() {
  const sent: { kind: "identify" | "pageview"; value: string }[] = [];
  const tracker: UmamiTracker = {
    identify: vi.fn(async (id: string) => {
      sent.push({ kind: "identify", value: id });
    }),
    track: vi.fn(async (build: (props: Payload) => Payload) => {
      sent.push({ kind: "pageview", value: String(build({ url: "ignored" }).url) });
    }),
  };
  return { tracker, sent };
}

describe("identifying a signed-in visitor", () => {
  it("waits for the session, identifies, then records the page view", () => {
    const { tracker, sent } = fakeTracker();
    const analytics = createAnalytics();

    analytics.pageview("/");
    analytics.trackerReady(tracker);
    expect(sent).toEqual([]);

    analytics.identity(DISTINCT_ID);
    expect(sent).toEqual([
      { kind: "identify", value: DISTINCT_ID },
      { kind: "pageview", value: "/" },
    ]);
  });

  it("waits for the tracker when the session resolves first", () => {
    const { tracker, sent } = fakeTracker();
    const analytics = createAnalytics();

    analytics.identity(DISTINCT_ID);
    analytics.pageview("/leaderboard");
    expect(sent).toEqual([]);

    analytics.trackerReady(tracker);
    expect(sent).toEqual([
      { kind: "identify", value: DISTINCT_ID },
      { kind: "pageview", value: "/leaderboard" },
    ]);
  });

  it("records anonymous page views for a visitor with no Distinct ID", () => {
    const { tracker, sent } = fakeTracker();
    const analytics = createAnalytics();
    analytics.trackerReady(tracker);

    analytics.identity(null);
    analytics.pageview("/access/4242");

    expect(sent).toEqual([{ kind: "pageview", value: "/access/:id" }]);
  });

  it("identifies once, however often the session is read", () => {
    const { tracker, sent } = fakeTracker();
    const analytics = createAnalytics();
    analytics.trackerReady(tracker);

    analytics.identity(DISTINCT_ID);
    analytics.pageview("/");
    analytics.identity(DISTINCT_ID);
    analytics.pageview("/leaderboard");

    expect(sent.filter((s) => s.kind === "identify")).toHaveLength(1);
    expect(sent.filter((s) => s.kind === "pageview")).toHaveLength(2);
  });

  /** After sign-out, later page views must not be attributed to the person who left. */
  it("forgets the Distinct ID on sign-out", () => {
    const { tracker, sent } = fakeTracker();
    const analytics = createAnalytics();
    analytics.trackerReady(tracker);
    analytics.identity(DISTINCT_ID);

    analytics.identity(null);

    expect(sent.at(-1)).toEqual({ kind: "identify", value: "" });
  });

  it("never lets the tracker break the app", () => {
    const analytics = createAnalytics();
    analytics.trackerReady({
      identify: () => {
        throw new Error("tracker");
      },
      track: () => {
        throw new Error("tracker");
      },
    });
    expect(() => {
      analytics.identity(DISTINCT_ID);
      analytics.pageview("/");
    }).not.toThrow();
  });
});

describe("loading the tracker", () => {
  function fakeDocument() {
    const appended: { src: string; defer: boolean; dataset: Record<string, string> }[] = [];
    const doc = {
      createElement: () => ({
        src: "",
        defer: false,
        dataset: {} as Record<string, string>,
        addEventListener: vi.fn(),
      }),
      head: { appendChild: (el: (typeof appended)[number]) => appended.push(el) },
    };
    return { doc, appended };
  }

  it("loads the self-hosted script, with automatic tracking off and Do Not Track on", () => {
    const { doc, appended } = fakeDocument();

    expect(loadTracker(doc as never, {}, WEBSITE, () => undefined)).toBe(true);

    expect(appended).toHaveLength(1);
    const [script] = appended as [(typeof appended)[number]];
    expect(script.src).toBe("https://analytics.zitdevs.com/script.js");
    expect(script.defer).toBe(true);
    expect(script.dataset).toEqual({
      websiteId: WEBSITE,
      autoTrack: "false",
      doNotTrack: "true",
      excludeSearch: "true",
      excludeHash: "true",
      beforeSend: "kredsAnalyticsBeforeSend",
    });
  });

  it("loads nothing without a website id, or when the visitor asked not to be tracked", () => {
    const { doc, appended } = fakeDocument();
    expect(loadTracker(doc as never, {}, null, () => undefined)).toBe(false);
    expect(loadTracker(doc as never, { doNotTrack: "1" }, WEBSITE, () => undefined)).toBe(false);
    expect(appended).toHaveLength(0);
  });
});
