import Link from "next/link";
import { useId, type KeyboardEvent } from "react";

import { ActionButton } from "../button";
import type { ConsentChoice } from "./consent";

export type ConsentBannerProps = {
  readonly privacyHref: string;
  /** Moves focus into the banner, for when the visitor opened it on purpose. */
  readonly takeFocus: boolean;
  /** Escape closes the banner only when there is already an answer to fall back on. */
  readonly onDismiss?: () => void;
} & (
  | {
      readonly variant: "ask";
      /** The answer on record, shown when the banner is reopened from the footer. */
      readonly current: ConsentChoice | null;
      readonly onAccept: () => void;
      readonly onReject: () => void;
    }
  | { readonly variant: "privacy-signal"; readonly onClose: () => void }
);

function focusOnMount(node: HTMLElement | null) {
  node?.focus();
}

/**
 * The consent banner. Presentational: it says what Clarity does and reports
 * the answer, and knows nothing about storage or scripts.
 *
 * Accept and Reject share one variant and one size on purpose. Rejecting has
 * to be exactly as easy as accepting, so neither is the primary action.
 */
export function ConsentBanner(props: ConsentBannerProps) {
  const titleId = useId();
  const bodyId = useId();
  const { privacyHref, takeFocus, onDismiss } = props;

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape" && onDismiss) {
      event.stopPropagation();
      onDismiss();
    }
  }

  return (
    <section
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onKeyDown={onKeyDown}
      className="pointer-events-none fixed inset-x-0 bottom-0 z-50 p-4 sm:p-6"
    >
      <div className="border-line-strong bg-bg-elev rounded-card motion-safe:animate-rise pointer-events-auto mx-auto max-w-xl border p-5 shadow-2xl shadow-black/50">
        <h2
          id={titleId}
          tabIndex={-1}
          // `autoFocus` only works on form controls in React, so a ref does it.
          ref={takeFocus ? focusOnMount : undefined}
          className="text-ink text-sm font-semibold focus-visible:outline-none"
        >
          Cookies for Microsoft Clarity
        </h2>

        <p id={bodyId} className="text-ink-dim mt-2 text-sm leading-relaxed">
          {props.variant === "privacy-signal" ? (
            <>
              Your browser sends a privacy signal (Global Privacy Control or Do Not Track), so
              Clarity stays off and nothing is recorded.
            </>
          ) : (
            <>
              With your OK, Clarity records sessions and heatmaps of how this site is used, so we
              can see what to improve. It sets cookies, so it stays off until you accept.
            </>
          )}{" "}
          <Link
            href={privacyHref}
            className="text-ink decoration-line-strong hover:decoration-ink underline underline-offset-2 transition-colors"
          >
            Privacy policy
          </Link>
        </p>

        {props.variant === "ask" && props.current ? (
          <p className="text-ink-faint mt-2 text-xs">
            Current choice: {props.current === "granted" ? "accepted" : "rejected"}.
          </p>
        ) : null}

        <div className="mt-4 grid grid-cols-2 gap-2 sm:flex sm:justify-end">
          {props.variant === "ask" ? (
            <>
              <ActionButton variant="secondary" size="lg" onClick={props.onReject}>
                Reject
              </ActionButton>
              <ActionButton variant="secondary" size="lg" onClick={props.onAccept}>
                Accept
              </ActionButton>
            </>
          ) : (
            <ActionButton
              variant="secondary"
              size="lg"
              onClick={props.onClose}
              className="col-span-2"
            >
              Close
            </ActionButton>
          )}
        </div>
      </div>
    </section>
  );
}
