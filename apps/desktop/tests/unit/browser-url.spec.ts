import { expect, test } from "@playwright/test";
import { isAllowedBrowserUrl, normalizeBrowserUrl } from "../../contracts/browser-url";

test("браузер открывает любой http(s) адрес и не пропускает опасные схемы", () => {
  expect(normalizeBrowserUrl("localhost:3000")).toBe("https://localhost:3000/");
  expect(normalizeBrowserUrl("http://127.0.0.1:5173/app?x=1")).toBe(
    "http://127.0.0.1:5173/app?x=1",
  );
  expect(normalizeBrowserUrl("https://example.com")).toBe("https://example.com/");
  expect(normalizeBrowserUrl("http://192.168.1.10:3000/")).toBe("http://192.168.1.10:3000/");
  expect(normalizeBrowserUrl("http://[::1]:8080/")).toBe("http://[::1]:8080/");
  expect(normalizeBrowserUrl("http://user:pass@example.com")).toBeUndefined();
  expect(normalizeBrowserUrl("file:///tmp/index.html")).toBeUndefined();
  expect(normalizeBrowserUrl("javascript:alert(1)")).toBeUndefined();
  expect(normalizeBrowserUrl("data:text/html,<h1>x</h1>")).toBeUndefined();
  expect(normalizeBrowserUrl("")).toBeUndefined();
  expect(isAllowedBrowserUrl("https://example.com/page")).toBe(true);
  expect(isAllowedBrowserUrl("javascript:alert(1)")).toBe(false);
});
