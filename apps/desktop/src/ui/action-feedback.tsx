import { useEffect, useState } from "react";
import { CheckIcon, CloseIcon } from "./icons";

type Feedback = { readonly message: string; readonly tone: "success" | "error" };
const eventName = "pi-gui:action-feedback";

export function showActionFeedback(message: string, tone: Feedback["tone"] = "success"): void {
  window.dispatchEvent(new CustomEvent<Feedback>(eventName, { detail: { message, tone } }));
}

export function ActionFeedback() {
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  useEffect(() => {
    const receive = (event: Event) => setFeedback((event as CustomEvent<Feedback>).detail);
    window.addEventListener(eventName, receive);
    return () => window.removeEventListener(eventName, receive);
  }, []);
  useEffect(() => {
    if (!feedback || feedback.tone === "error") return;
    const timer = window.setTimeout(() => setFeedback(null), 3500);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  return feedback ? (
    <div
      className={`action-feedback action-feedback--${feedback.tone}`}
      data-testid="action-feedback"
      role={feedback.tone === "error" ? "alert" : "status"}
    >
      {feedback.tone === "success" ? <CheckIcon /> : <span aria-hidden="true">!</span>}
      <span>{feedback.message}</span>
      <button
        type="button"
        className="icon-button"
        aria-label="Dismiss notification"
        onClick={() => setFeedback(null)}
      >
        <CloseIcon />
      </button>
    </div>
  ) : null;
}
