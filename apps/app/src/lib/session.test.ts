import { afterEach, describe, expect, it, vi } from "vitest";

const reportAnalyticsIdentity = vi.fn();
vi.mock("./analytics", () => ({ reportAnalyticsIdentity }));

const { fetchSession } = await import("./session");

const USER = {
  id: "user-isaac",
  displayName: "Isaac",
  login: "isaac",
  avatarUrl: null,
  gitHubUserId: 4242,
};
const DISTINCT_ID = "kreds:e395d20e44176459bfef57508503bb84658c9fa3";

function apiAnswers(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  reportAnalyticsIdentity.mockReset();
});

describe("reading the session", () => {
  it("hands the session's Distinct ID to analytics, and returns the user as before", async () => {
    apiAnswers({ user: USER, analyticsId: DISTINCT_ID });

    expect(await fetchSession()).toEqual(USER);
    expect(reportAnalyticsIdentity).toHaveBeenCalledWith(DISTINCT_ID);
  });

  it("tells analytics there is nobody to identify when the session has no Distinct ID", async () => {
    apiAnswers({ user: USER });
    await fetchSession();
    expect(reportAnalyticsIdentity).toHaveBeenCalledWith(null);
  });

  it("tells analytics there is nobody to identify when the API cannot be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    expect(await fetchSession()).toBeNull();
    expect(reportAnalyticsIdentity).toHaveBeenCalledWith(null);
  });
});
