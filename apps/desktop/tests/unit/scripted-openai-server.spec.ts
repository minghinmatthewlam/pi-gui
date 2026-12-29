import { expect, test } from "@playwright/test";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

test("scripted provider handles discovery and invalid bodies without crashing", async () => {
  const server = await startScriptedOpenAiServer(() => ({ text: "ok" }));
  try {
    expect((await fetch(`${server.baseUrl}/models`)).status).toBe(200);
    expect(
      (await fetch(`${server.baseUrl}/chat/completions`, { method: "POST", body: "" })).status,
    ).toBe(400);
    expect(server.requests).toHaveLength(0);
    expect(
      (
        await fetch(`${server.baseUrl}/chat/completions`, {
          method: "POST",
          body: '{"messages":[]}',
        })
      ).status,
    ).toBe(200);
    expect(server.requests).toHaveLength(1);
  } finally {
    await server.close();
  }
});
