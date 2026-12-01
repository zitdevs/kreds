import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AnalyticsIdentity,
  analyticsSettingsFrom,
  createIdentityRegistrar,
  type AnalyticsSettings,
} from "./analytics-identity.js";

const SETTINGS: AnalyticsSettings = {
  origin: "https://analytics.example.test",
  websiteId: "25cde335-408e-425b-be19-8b90ba66281c",
  token: `zap_${"a".repeat(64)}`,
};
const PERSON = "8a6f1f0e-5b1a-4c7e-9a43-0d6b9b6f0001";
/** Pinned in @kreds/domain; repeated here so the wire format cannot drift. */
const DISTINCT_ID = "kreds:e395d20e44176459bfef57508503bb84658c9fa3";

function recorder(answer: () => Promise<Response> = async () => new Response("{}")) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const send = vi.fn(async (url: URL, init: RequestInit) => {
    calls.push({ url, init });
    return answer();
  });
  return { send, calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("registering a ZitID sign-in with ZitDevs Analytics", () => {
  it("posts the Distinct ID and ZitID user id, and nothing else, with the website token", async () => {
    const { send, calls } = recorder();

    await createIdentityRegistrar(SETTINGS, send)(PERSON);

    expect(calls).toHaveLength(1);
    const [{ url, init }] = calls as [{ url: URL; init: RequestInit }];
    expect(url.href).toBe(
      `https://analytics.example.test/api/websites/${SETTINGS.websiteId}/analytics/identity`,
    );
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${SETTINGS.token}`);
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual({
      distinctId: DISTINCT_ID,
      zitidUserId: PERSON,
    });
    // The token must never follow a redirect somewhere else.
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends nothing when analytics is not configured", async () => {
    const { send } = recorder();
    await createIdentityRegistrar(null, send)(PERSON);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends nothing for an id that is not a ZitID user id", async () => {
    const { send } = recorder();
    await createIdentityRegistrar(SETTINGS, send)("isaac");
    expect(send).not.toHaveBeenCalled();
  });

  /** Analytics is best effort: a failure is swallowed, and says nothing about the person. */
  it("never throws and never logs, whatever the analytics side does", async () => {
    const logged = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(Logger.prototype, "log"),
      vi.spyOn(Logger.prototype, "warn"),
      vi.spyOn(Logger.prototype, "error"),
    ];
    for (const answer of [
      async () => {
        throw new TypeError("fetch failed");
      },
      async () => new Response("nope", { status: 500 }),
    ]) {
      await expect(
        createIdentityRegistrar(SETTINGS, recorder(answer).send)(PERSON),
      ).resolves.toBeUndefined();
    }
    for (const spy of logged) expect(spy).not.toHaveBeenCalled();
  });

  it("sends one request for the same person while one is already in flight", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { send } = recorder(async () => {
      await held;
      return new Response("{}");
    });
    const register = createIdentityRegistrar(SETTINGS, send);

    const first = register(PERSON);
    const second = register(PERSON);
    release();
    await Promise.all([first, second]);
    expect(send).toHaveBeenCalledTimes(1);

    await register(PERSON);
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe("the settings", () => {
  it("are present only when all three variables are", () => {
    expect(
      analyticsSettingsFrom({
        ANALYTICS_ORIGIN: SETTINGS.origin,
        ANALYTICS_WEBSITE_ID: SETTINGS.websiteId,
        ANALYTICS_TOKEN: SETTINGS.token,
      }),
    ).toEqual(SETTINGS);
    expect(
      analyticsSettingsFrom({
        ANALYTICS_ORIGIN: SETTINGS.origin,
        ANALYTICS_WEBSITE_ID: SETTINGS.websiteId,
        ANALYTICS_TOKEN: undefined,
      }),
    ).toBeNull();
  });
});

describe("the service", () => {
  const configured = {
    get: (key: string) =>
      ({
        ANALYTICS_ORIGIN: SETTINGS.origin,
        ANALYTICS_WEBSITE_ID: SETTINGS.websiteId,
        ANALYTICS_TOKEN: SETTINGS.token,
      })[key],
  } as never;
  const unconfigured = { get: () => undefined } as never;

  it("names the person's Distinct ID only when configured and linked to ZitID", async () => {
    expect(await new AnalyticsIdentity(configured).distinctIdFor(PERSON)).toBe(DISTINCT_ID);
    expect(await new AnalyticsIdentity(configured).distinctIdFor(null)).toBeNull();
    expect(await new AnalyticsIdentity(unconfigured).distinctIdFor(PERSON)).toBeNull();
  });

  /** Fire and forget: returns before the request settles, and never rejects. */
  it("registers without making the caller wait", () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal("fetch", fetchMock);

    expect(new AnalyticsIdentity(configured).register(PERSON)).toBeUndefined();
  });

  it("registers nobody when unconfigured", async () => {
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    new AnalyticsIdentity(unconfigured).register(PERSON);
    await new Promise((resolve) => setImmediate(resolve));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
