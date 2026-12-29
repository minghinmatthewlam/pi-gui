import type { ExtensionFactory, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import type { BrowserViewManager } from "./browser-view";

const SELECTOR_HELPER = String.raw`
  const esc = (value) => String(value).replace(/["\\]/g, "\\$&");
  const selectorFor = (el) => {
    const tag = el.tagName.toLowerCase();
    if (el.id) return "#" + (window.CSS && CSS.escape ? CSS.escape(el.id) : el.id);
    const name = el.getAttribute("name");
    if (name) return tag + '[name="' + esc(name) + '"]';
    const aria = el.getAttribute("aria-label");
    if (aria) return tag + '[aria-label="' + esc(aria) + '"]';
    const placeholder = el.getAttribute("placeholder");
    if (placeholder) return tag + '[placeholder="' + esc(placeholder) + '"]';
    const href = el.getAttribute("href");
    if (tag === "a" && href && href.startsWith("#")) return 'a[href="' + esc(href) + '"]';
    return undefined;
  };
  const collect = (limit) =>
    Array.from(
      document.querySelectorAll(
        'a,button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[contenteditable="true"]',
      ),
    )
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
      .slice(0, limit)
      .map((el) => {
        const label = (
          el.getAttribute("aria-label") ||
          el.getAttribute("title") ||
          el.getAttribute("placeholder") ||
          el.textContent ||
          ""
        )
          .trim()
          .replace(/\s+/g, " ")
          .slice(0, 100);
        const selector = selectorFor(el);
        return { tag: el.tagName.toLowerCase(), label, ...(selector ? { selector } : {}) };
      });
`;

/** Visible interactive elements with usable selectors, bounded to 60. */
const ELEMENTS_SCRIPT = `(() => {${SELECTOR_HELPER}return collect(60);})()`;

/** Text and interactive elements in one page call, bounded so one tool call is enough. */
const SNAPSHOT_SCRIPT = `(() => {${SELECTOR_HELPER}return { text: (document.body ? (document.body.innerText || "") : "").trim().replace(/\\n{3,}/g, "\\n\\n").slice(0, 1800), elements: collect(40) };})()`;

const STEP_ACTIONS = [
  "open",
  "back",
  "forward",
  "reload",
  "text",
  "elements",
  "outline",
  "snapshot",
  "click",
  "fill",
  "press",
  "waitFor",
  "expectText",
  "expectCount",
  "expectVisible",
  "expectHidden",
  "expectConsoleClean",
  "expectNoFailedRequests",
  "consoleErrors",
  "screenshot",
] as const;

const ACTIONS = [...STEP_ACTIONS, "run"] as const;

const STEP_PROPERTIES = {
  action: { type: "string", enum: [...STEP_ACTIONS] },
  url: { type: "string", maxLength: 2048 },
  selector: { type: "string", maxLength: 400 },
  diff: {
    type: "boolean",
    description:
      "outline only: list only lines added or removed since the previous outline of this page",
  },
  value: { type: "string", maxLength: 4000 },
  key: { type: "string", maxLength: 20 },
  text: { type: "string", maxLength: 1000 },
  count: { type: "number", minimum: 0, maximum: 1000 },
  timeout_ms: { type: "number", minimum: 100, maximum: 5000 },
} as const;

const MAX_RUN_STEPS = 20;

interface OutlineState {
  url: string;
  title: string;
  lines: string[];
}

type OutlineStates = WeakMap<BrowserViewManager, OutlineState>;

function compactOutline(elements: unknown): string[] {
  if (!Array.isArray(elements)) return [];
  const lines: string[] = [];
  for (const raw of elements) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as { tag?: unknown; label?: unknown; selector?: unknown };
    if (typeof item.tag !== "string" || typeof item.label !== "string") continue;
    const selector = typeof item.selector === "string" && item.selector ? ` ${item.selector}` : "";
    lines.push(`${item.tag} ${JSON.stringify(item.label)}${selector}`);
  }
  return lines;
}

function diffOutline(previous: readonly string[], current: readonly string[]) {
  const counts = (lines: readonly string[]) => {
    const map = new Map<string, number>();
    for (const line of lines) map.set(line, (map.get(line) ?? 0) + 1);
    return map;
  };
  const remainingPrevious = counts(previous);
  const added: string[] = [];
  for (const line of current) {
    const left = remainingPrevious.get(line) ?? 0;
    if (left > 0) remainingPrevious.set(line, left - 1);
    else added.push(line);
  }
  const remainingCurrent = counts(current);
  const removed: string[] = [];
  for (const line of previous) {
    const left = remainingCurrent.get(line) ?? 0;
    if (left > 0) remainingCurrent.set(line, left - 1);
    else removed.push(line);
  }
  return { added, removed };
}

async function runAction(
  browser: BrowserViewManager,
  input: Record<string, unknown>,
  outlineStates: OutlineStates,
): Promise<Record<string, unknown>> {
  const action = String(input.action);
  const selector = typeof input.selector === "string" ? input.selector : "";
  const needSelector = () => {
    if (!selector) throw new Error("selector is required for this action.");
    return selector;
  };
  switch (action) {
    case "open": {
      if (typeof input.url !== "string") throw new Error("url is required.");
      return { opened: await browser.navigate(input.url) };
    }
    case "back":
      browser.back();
      return { ok: true };
    case "forward":
      browser.forward();
      return { ok: true };
    case "reload":
      browser.reload();
      return { ok: true };
    case "text": {
      const text = await browser.evaluate<string>(
        `(() => { const el = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : "document.body"}; return el ? (el.innerText || el.textContent || "").slice(0, 4000) : ""; })()`,
      );
      return { text };
    }
    case "elements":
      return { elements: await browser.evaluate(ELEMENTS_SCRIPT) };
    case "outline": {
      const lines = compactOutline(await browser.evaluate(ELEMENTS_SCRIPT));
      const state = browser.state();
      const previous = outlineStates.get(browser);
      outlineStates.set(browser, { url: state.url, title: state.title, lines });
      if (input.diff === true && previous?.url === state.url) {
        const { added, removed } = diffOutline(previous.lines, lines);
        return {
          url: state.url,
          title: state.title,
          changed: added.length > 0 || removed.length > 0,
          added,
          removed,
          total: lines.length,
        };
      }
      return {
        url: state.url,
        title: state.title,
        lines,
        total: lines.length,
      };
    }
    case "snapshot": {
      const state = browser.state();
      const data = await browser.evaluate<{ text?: string; elements?: unknown[] }>(SNAPSHOT_SCRIPT);
      return {
        url: state.url,
        title: state.title,
        text: typeof data?.text === "string" ? data.text : "",
        elements: Array.isArray(data?.elements) ? data.elements : [],
      };
    }
    case "click": {
      await browser.click(needSelector());
      return { clicked: selector };
    }
    case "fill": {
      if (typeof input.value !== "string") throw new Error("value is required.");
      await browser.fill(needSelector(), input.value);
      return { filled: selector };
    }
    case "press": {
      if (typeof input.key !== "string") throw new Error("key is required.");
      await browser.press(input.key);
      return { pressed: input.key };
    }
    case "waitFor": {
      const timeout = typeof input.timeout_ms === "number" ? input.timeout_ms : 4000;
      const deadline = Date.now() + timeout;
      for (;;) {
        const present = await browser.evaluate<boolean>(
          `Boolean(document.querySelector(${JSON.stringify(needSelector())}))`,
        );
        if (present) return { found: true, waitedMs: timeout - (deadline - Date.now()) };
        if (Date.now() >= deadline) return { found: false, waitedMs: timeout };
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    case "expectText": {
      const wanted = typeof input.text === "string" ? input.text : "";
      const actual = await browser.evaluate<string>(
        `(() => { const el = document.querySelector(${JSON.stringify(needSelector())}); return el ? (el.innerText || el.textContent || "") : ""; })()`,
      );
      return {
        ok: actual.includes(wanted),
        expected: wanted,
        actual: actual.slice(0, 160),
      };
    }
    case "expectCount": {
      const wanted = typeof input.count === "number" ? input.count : 0;
      const actual = await browser.evaluate<number>(
        `document.querySelectorAll(${JSON.stringify(needSelector())}).length`,
      );
      return { ok: actual === wanted, expected: wanted, actual };
    }
    case "expectVisible":
    case "expectHidden": {
      const visible = await browser.evaluate<boolean>(
        `(() => { const el = document.querySelector(${JSON.stringify(needSelector())}); if (!el) return false; const r = el.getBoundingClientRect(); const style = getComputedStyle(el); return r.width > 0 && r.height > 0 && style.visibility !== "hidden" && style.display !== "none"; })()`,
      );
      return {
        ok: action === "expectVisible" ? visible : !visible,
        actual: visible ? "visible" : "hidden",
      };
    }
    case "expectConsoleClean": {
      const errors = browser.getConsoleErrors();
      return { ok: errors.length === 0, errors };
    }
    case "expectNoFailedRequests": {
      const failed = browser.getFailedRequests();
      return { ok: failed.length === 0, failed };
    }
    case "consoleErrors":
      return {
        errors: browser.getConsoleErrors(),
        failed: browser.getFailedRequests(),
      };
    case "screenshot":
      return { file: await browser.screenshot() };
    default:
      throw new Error(`Unknown browser action: ${action}`);
  }
}

/**
 * Agent access to the workbench Browser: the same page the user sees, driven through CDP.
 * `run` executes an ordered step list in one tool call so a whole flow costs a single model
 * round trip; every answer is a DOM fact or a path to an artifact, never an image.
 */
export function createBrowserToolExtension(
  getBrowser: () => BrowserViewManager | undefined,
  onUse?: (ctx: ExtensionToolContext) => void,
): ExtensionFactory {
  return (pi) => {
    const outlineStates: OutlineStates = new WeakMap();
    pi.registerTool({
      name: "browser",
      label: "Browser",
      description:
        'Drive the visible Browser page shared with the user; any http(s) URL opens without confirmation. Prefer one action:run call with steps to batch a flow; single actions and consoleErrors also work. Use action:outline for compact one-line visible controls (tag "label" selector), and diff:true to return only lines added or removed since the previous outline of the same page.',
      promptSnippet:
        "browser: drive visible page; batch via run; outline for compact diffable controls",
      exposure: "deferred",
      parameters: {
        type: "object",
        required: ["action"],
        additionalProperties: false,
        properties: {
          ...STEP_PROPERTIES,
          action: { type: "string", enum: [...ACTIONS] },
          steps: {
            type: "array",
            minItems: 1,
            maxItems: MAX_RUN_STEPS,
            items: {
              type: "object",
              required: ["action"],
              additionalProperties: false,
              properties: STEP_PROPERTIES,
            },
          },
        },
      },
      async execute(_id, input: Record<string, unknown>, _signal, _update, ctx) {
        const browser = getBrowser();
        if (!browser) throw new Error("The Browser panel is unavailable in this session.");
        onUse?.(ctx);
        const reply = (payload: unknown) => ({
          content: [{ type: "text" as const, text: JSON.stringify(payload) }],
          details: { action: "pi_gui_browser" as const },
        });
        const action = String(input.action);
        if (action !== "run") return reply(await runAction(browser, input, outlineStates));
        const steps = Array.isArray(input.steps) ? input.steps : [];
        if (steps.length === 0) throw new Error("steps must be a non-empty array for run.");
        if (steps.length > MAX_RUN_STEPS)
          throw new Error(`run accepts at most ${MAX_RUN_STEPS} steps.`);
        const started = Date.now();
        const results: Record<string, unknown>[] = [];
        let failedAt: number | undefined;
        for (const [index, raw] of steps.entries()) {
          const step = raw as Record<string, unknown>;
          if (!step || typeof step !== "object" || String(step.action) === "run")
            throw new Error("Each run step must be an object with a single non-run action.");
          try {
            const result = await runAction(browser, step, outlineStates);
            results.push(result);
            if (result.ok === false || result.found === false) {
              failedAt = index;
              break;
            }
          } catch (error) {
            results.push({ error: error instanceof Error ? error.message : String(error) });
            failedAt = index;
            break;
          }
        }
        return reply({
          ok: failedAt === undefined,
          ms: Date.now() - started,
          ...(failedAt !== undefined ? { failedAt } : {}),
          results,
        });
      },
    });
  };
}
