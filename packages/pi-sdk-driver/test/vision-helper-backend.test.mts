import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { LocalVisionBackend, selectTargetedOcrLines } from "../dist/vision-helper-backend.js";
import { toolMayChangeSource } from "../dist/tool-result-freshness.js";

await test(
  "Windows OCR preserves Russian evidence with or without a VLM description",
  { skip: process.platform !== "win32" },
  async (t) => {
    let languages: string;
    try {
      languages = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]::AvailableRecognizerLanguages | Select-Object -ExpandProperty LanguageTag",
        ],
        { windowsHide: true, encoding: "utf8", timeout: 5000 },
      );
    } catch {
      t.skip("Windows OCR is not installed on this host");
      return;
    }
    if (!/^ru\b/m.test(languages)) {
      t.skip("Requires an installed Russian OCR language pack");
      return;
    }
    let unavailable = false;
    const server = createServer((_request, response) => {
      if (unavailable) {
        response.writeHead(500);
        response.end();
        return;
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: "A dark error dialog." } }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const backend = new LocalVisionBackend("unused-test-directory");
    // Only external server startup is replaced; image validation, OCR and HTTP path are real.
    (backend as unknown as { start: () => Promise<unknown> }).start = async () => ({
      url: `http://127.0.0.1:${address.port}`,
      key: "test-key",
    });
    try {
      const data = (
        await readFile(new URL("./fixtures/ocr-dialog-ru.png", import.meta.url))
      ).toString("base64");
      const result = await backend.analyze(
        { type: "image", mimeType: "image/png", data },
        "Read the screenshot",
      );
      assert.match(result, /Ошибка подключения/);
      assert.match(result, /7319/);
      assert.match(result, /A dark error dialog/);
      assert.ok(result.length <= 4000);
      unavailable = true;
      const fallback = await backend.analyze(
        { type: "image", mimeType: "image/png", data },
        "Read the screenshot",
      );
      assert.match(fallback, /Ошибка подключения/);
      assert.match(fallback, /7319/);
      assert.match(fallback, /OCR text alone does not establish colors/);
    } finally {
      backend.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);

await test("targeted OCR selection prefers labeled error, model and quoted UI lines over source code", () => {
  const lines = [
    {
      text: "const selected = models.find((m) => m.id === activeModelId);",
      x: 385,
      y: 145,
      width: 360,
      height: 15,
    },
    { text: "export function ModelSettings() {", x: 367, y: 85, width: 296, height: 15 },
    { text: "код: ERR STRATA 4021 попытка 3 из 5", x: 400, y: 533, width: 363, height: 17 },
    {
      text: "Модель: glimmer-gsq-rco-iq3 xxs · контекст 262144",
      x: 400,
      y: 610,
      width: 469,
      height: 20,
    },
    { text: "Повторить", x: 460, y: 699, width: 101, height: 17 },
  ];
  const selected = selectTargetedOcrLines(
    { width: 1400, height: 820, sections: [{ language: "ru", lines }] },
    "Какого цвета кнопка «Повторить», какой полный ID модели и какой код ошибки?",
  );
  assert.deepEqual(
    selected.map((line) => line.text),
    [
      "Повторить",
      "код: ERR STRATA 4021 попытка 3 из 5",
      "Модель: glimmer-gsq-rco-iq3 xxs · контекст 262144",
    ],
  );
  assert.deepEqual(
    selectTargetedOcrLines(
      { width: 1400, height: 820, sections: [{ language: "ru", lines }] },
      "What is shown?",
    ),
    [],
  );
});

await test("targeted follow-up crops relevant lines, re-reads OCR and asks the VLM only for visual detail", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows OCR and cropping are required");
    return;
  }
  let requestedPrompt = "";
  let requestedImage = "";
  let requestedSize = { width: 0, height: 0 };
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      const parsed = JSON.parse(body) as {
        messages?: { content?: { type?: string; text?: string; image_url?: { url?: string } }[] }[];
      };
      const content = parsed.messages?.[0]?.content ?? [];
      requestedPrompt = content.find((part) => part.type === "text")?.text ?? "";
      const url = content.find((part) => part.type === "image_url")?.image_url?.url ?? "";
      requestedImage = url.split(",")[1] ?? "";
      const bytes = Buffer.from(requestedImage, "base64");
      requestedSize = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: "Blue" } }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const backend = new LocalVisionBackend("unused-test-directory");
  (backend as unknown as { start: () => Promise<unknown> }).start = async () => ({
    url: `http://127.0.0.1:${address.port}`,
    key: "test-key",
  });
  try {
    const data = (
      await readFile(new URL("./fixtures/ocr-dialog-ru.png", import.meta.url))
    ).toString("base64");
    const image = { type: "image" as const, mimeType: "image/png", data };
    const result = await backend.analyze(
      image,
      "What is the color of the error code 7319?",
      undefined,
      { targeted: true },
    );
    assert.match(result, /Focused OCR re-read from cropped lines/);
    assert.match(result, /7319/);
    assert.match(result, /Focused visual answer for the cropped region/);
    assert.match(result, /Blue/);
    assert.match(result, /Focused follow-up complete; do not repeat the same question\./);
    assert.match(requestedPrompt, /What color is the UI element labeled/);
    assert.match(requestedPrompt, /7319/);
    assert.notEqual(requestedImage, data);
    assert.ok(requestedSize.width < 980 && requestedSize.height < 340);
  } finally {
    backend.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

await test("invalid or cancelled image requests never start downloads or a server", async () => {
  const backend = new LocalVisionBackend("unused-test-directory");
  await assert.rejects(
    backend.analyze({ type: "image", data: "x", mimeType: "text/plain" }, "Read"),
    /PNG/,
  );
  await assert.rejects(
    backend.analyze({ type: "image", data: "x".repeat(14_000_001), mimeType: "image/png" }, "Read"),
    /10 MB/,
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    backend.analyze({ type: "image", data: "x", mimeType: "image/png" }, "Read", controller.signal),
  );
  backend.close();
  assert.equal(toolMayChangeSource("analyze_image", undefined), false);
});
