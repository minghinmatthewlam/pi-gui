import { useEffect, useRef, useState } from "react";
import { useTranslation } from "../i18n";

export function useCopyFeedback() {
  const { t } = useTranslation();
  const [state, setState] = useState<"idle" | "copied" | "error">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
      clearTimeout(timer.current);
    },
    [],
  );
  const copy = (text: string) => {
    const current = ++generation.current;
    const settle = (result: "copied" | "error") => {
      if (generation.current !== current) return;
      clearTimeout(timer.current);
      setState(result);
      timer.current = setTimeout(() => setState("idle"), 1600);
    };
    try {
      navigator.clipboard.writeText(text).then(
        () => settle("copied"),
        () => settle("error"),
      );
    } catch {
      settle("error");
    }
  };
  return {
    state,
    copy,
    notice: state === "copied" ? t("copy.copied") : state === "error" ? t("copy.failed") : "",
  };
}
