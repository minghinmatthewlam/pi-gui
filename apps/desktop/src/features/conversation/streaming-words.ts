interface HtmlNode {
  type: string;
  tagName?: string;
  value?: string;
  children?: HtmlNode[];
  properties?: Record<string, unknown>;
  position?: { start: { offset?: number }; end: { offset?: number } };
}

/** Stable inline words let the browser fade insertions, without buffering model output. */
export function rehypeStreamingWords(source: string, previousLength: number) {
  return () => (tree: HtmlNode) => {
    const visit = (node: HtmlNode) => {
      const classes = node.properties?.className;
      if (
        !node.children ||
        node.tagName === "code" ||
        node.tagName === "pre" ||
        node.tagName === "math" ||
        (Array.isArray(classes) && classes.includes("katex"))
      )
        return;
      node.children = node.children.flatMap((child) => {
        if (child.type !== "text" || !child.value) {
          visit(child);
          return [child];
        }
        const value = child.value;
        const start = child.position?.start.offset;
        const end = child.position?.end.offset;
        // Entities, escapes and generated file links need no guessed source-to-text mapping.
        const exact =
          start !== undefined && end !== undefined && source.slice(start, end) === value;
        return Array.from(value.matchAll(/\S+\s*|\s+/gu), (match): HtmlNode => {
          if (!match[0].trim()) return { type: "text", value: match[0] };
          const fresh = exact && start + match.index >= previousLength;
          return {
            type: "element",
            tagName: "span",
            properties: {
              className: fresh
                ? ["message__stream-word", "message__stream-word--new"]
                : ["message__stream-word"],
            },
            children: [{ type: "text", value: match[0] }],
          };
        });
      });
    };
    visit(tree);
  };
}
