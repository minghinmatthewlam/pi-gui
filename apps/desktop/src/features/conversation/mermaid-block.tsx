import { memo, useEffect, useId, useState } from "react";
import { useActiveTheme } from "../../ui/active-theme";

/*
 * Renders a ```mermaid code block as a diagram. Mermaid is imported lazily so
 * startup does not pay for it; the first diagram pays the import cost once and
 * later ones reuse the module. Colours come from the active theme's tokens so
 * the diagram follows light/dark and the chosen preset.
 *
 * While a message is still streaming the diagram source is usually incomplete
 * and mermaid rejects it; the block then falls back to the plain source, which
 * is what the user already sees for every other language until the code is
 * finished.
 */

type MermaidModule = typeof import("mermaid");

let mermaidPromise: Promise<MermaidModule> | null = null;

function loadMermaid(): Promise<MermaidModule> {
  mermaidPromise ??= import("mermaid");
  return mermaidPromise;
}

/** Mermaid "base" theme driven entirely by the app's colour tokens. */
function themeVariables(tokens: Readonly<Record<string, string>>): Record<string, string> {
  return {
    background: "transparent",
    textColor: tokens["--text-strong"] ?? "#1f2328",
    primaryColor: tokens["--surface-muted"] ?? "#eff2f5",
    primaryBorderColor: tokens["--line-strong"] ?? "#d0d7de",
    primaryTextColor: tokens["--text-strong"] ?? "#1f2328",
    secondaryColor: tokens["--surface"] ?? "#ffffff",
    lineColor: tokens["--muted"] ?? "#656d76",
    edgeLabelBackground: tokens["--main"] ?? "#ffffff",
    clusterBkg: tokens["--surface-muted"] ?? "#eff2f5",
    clusterBorder: tokens["--line"] ?? "#d0d7de",
    titleColor: tokens["--text-strong"] ?? "#1f2328",
  };
}

export const MermaidBlock = memo(function MermaidBlock({ code }: { readonly code: string }) {
  const { tokens } = useActiveTheme();
  const rawId = useId();
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const source = code.trim();
    if (!source) {
      setSvg(null);
      setFailed(false);
      return;
    }
    // useId can contain characters mermaid's element ids must not.
    const elementId = `mermaid-${rawId.replace(/[^a-zA-Z0-9]/g, "")}`;
    void (async () => {
      try {
        const mermaid = await loadMermaid();
        mermaid.initialize({
          startOnLoad: false,
          theme: "base",
          securityLevel: "strict",
          suppressErrorRendering: true,
          themeVariables: themeVariables(tokens),
        });
        const rendered = await mermaid.render(elementId, source);
        if (!cancelled) {
          setSvg(rendered.svg);
          setFailed(false);
        }
      } catch {
        // Incomplete source while streaming, or a genuinely invalid diagram:
        // show the raw source instead of an error screen.
        if (!cancelled) {
          setSvg(null);
          setFailed(true);
        }
      } finally {
        // mermaid.render leaves a temporary holder element behind on failure.
        document.getElementById(`d${elementId}`)?.remove();
      }
    })().catch((error: unknown) => {
      // The inner try/catch already degrades to the source fallback; this is
      // only the last-resort guard the lint rule asks for.
      console.error("[renderer] mermaid render failed", error);
    });
    return () => {
      cancelled = true;
    };
  }, [code, rawId, tokens]);

  if (svg !== null) {
    // securityLevel "strict" makes mermaid sanitize its own output with DOMPurify.
    return (
      <div
        className="message__mermaid"
        data-testid="mermaid-diagram"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: mermaid sanitizes under strict security.
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    );
  }
  return (
    <pre className="message__mermaid-fallback" data-testid="mermaid-fallback">
      <code>{code}</code>
    </pre>
  );
});
