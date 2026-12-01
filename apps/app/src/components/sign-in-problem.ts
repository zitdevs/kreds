/**
 * Why the last sign-in did not finish, read from the flags the API (or ZitID,
 * through the API's error address) appends on the way back.
 *
 * Only known values become a message. Anything else is ignored rather than
 * echoed, so a crafted link cannot put words on the sign-in page.
 */
export type SignInProblem =
  "cancelled" | "account_not_linked" | "mismatch" | "conflict" | "zitid_failed";

const KNOWN: readonly string[] = ["cancelled", "account_not_linked", "mismatch", "conflict"];

/**
 * `signin` is the API's flag. `signin=zitid` comes from ZitID's error address
 * and carries ZitID's own `error` code, of which only the person pressing
 * Cancel on GitHub (`access_denied`) is worth telling apart.
 */
export function signInProblemFrom(
  signin: string | null,
  error: string | null,
): SignInProblem | null {
  if (signin === "zitid") return error === "access_denied" ? "cancelled" : "zitid_failed";
  return signin !== null && KNOWN.includes(signin) ? (signin as SignInProblem) : null;
}

export const SIGN_IN_PROBLEMS: Record<SignInProblem, { title: string; body: string }> = {
  cancelled: {
    title: "Sign-in cancelled",
    body: "Nothing was shared with Kreds. Continue with GitHub whenever you are ready.",
  },
  account_not_linked: {
    title: "No GitHub account to sign in with",
    body: "Kreds needs exactly one GitHub account linked to your ZitID account. Sign in to ZitID with GitHub, then try again.",
  },
  mismatch: {
    title: "That was a different GitHub account",
    body: "GitHub signed you in as another account than the one linked to your ZitID account. Switch GitHub accounts, then try again.",
  },
  conflict: {
    title: "This account is linked elsewhere",
    body: "Your ZitID account and this GitHub account belong to different Kreds accounts, so Kreds did not sign you in. Sign in with the GitHub account you used before.",
  },
  zitid_failed: {
    title: "Sign-in did not finish",
    body: "Kreds could not complete the sign-in. Try again in a moment.",
  },
};
