import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Chat } from "gigachat/interfaces";
import { workshop } from "../shared/workshop.ts";

// Проверяем HTTP-запросы реального SDK без ключа, сети за пределами localhost и платных вызовов.
test("GigaChat: OAuth, эмбеддинги, вызов функции, продолжение диалога и usage", async t => {
  const chats: Chat[] = [];
  const batches: string[][] = [];
  const scopes: string[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/oauth" && req.headers.authorization === "Basic dGVzdA==") {
      scopes.push(new URLSearchParams(body).get("scope")!);
      return res.end(JSON.stringify({ access_token: "offline-token", expires_at: Date.now() + 60_000 }));
    }
    if (req.headers.authorization !== "Bearer offline-token") {
      res.writeHead(401);
      return res.end("{}");
    }
    if (req.url === "/v1/embeddings") {
      const { input } = JSON.parse(body);
      batches.push(input);
      const data = input.map((s: string, index: number) => ({
        index, embedding: s.includes("автобус") ? [1, 0] : [0, 1],
      }));
      return res.end(JSON.stringify({ data }));
    }
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404);
      return res.end("{}");
    }
    const chat: Chat = JSON.parse(body);
    chats.push(chat);
    const requested = chat.functions?.length && chat.messages.at(-1)?.role === "user";
    const mcp = chat.functions?.some(f => f.name === "check_availability");
    const call = mcp
      ? { name: "check_availability", arguments: { place: "домик", guests: 2, nights: 3 } }
      : { name: "calculate_cost", arguments: { price: 2400, nights: 3 } };
    res.end(JSON.stringify({
      model: chat.model, usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
      choices: [{ index: 0, finish_reason: requested ? "function_call" : "stop",
        message: requested
          ? { role: "assistant", content: "", function_call: call, functions_state_id: "state-1" }
          : { role: "assistant", content: mcp ? "9600 ₽" : chat.functions?.length ? "Итого 7200 ₽" : "09:30 [transfer]" } }],
    }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const app = workshop({
    GIGACHAT_CREDENTIALS: "dGVzdA==", GIGACHAT_BASE_URL: base + "/v1", GIGACHAT_AUTH_URL: base + "/oauth",
  });
  t.after(() => app.close());

  for (const step of [5, 10]) {
    const run = await app.run(step, "Сколько стоят 3 ночи по 2400 рублей?");
    assert.equal(run.error, undefined);
    assert.equal(run.answer, "Итого 7200 ₽");
    assert.equal(run.metrics.tokens, 20);
    assert.equal(run.metrics.tools, 1);
    const [plan, answer] = chats.slice(-2);
    assert.equal(plan.model, "GigaChat-2");
    const calculator = plan.functions?.find(f => f.name === "calculate_cost");
    assert.deepEqual(calculator?.parameters?.required, ["price", "nights"]);
    assert.equal(answer.messages.at(-2)?.functions_state_id, "state-1");
    assert.deepEqual(answer.messages.at(-1), {
      role: "function", name: "calculate_cost", content: '{"total":7200}',
    });
    assert.doesNotMatch(JSON.stringify(run), /dGVzdA==|offline-token/);
  }

  const mcp = await app.run(8, "Есть ли домик на 3 ночи для 2 гостей?");
  assert.equal(mcp.error, undefined);
  assert.equal(mcp.answer, "9600 ₽");
  const availability = chats.at(-2)?.functions?.find(f => f.name === "check_availability");
  assert.deepEqual(availability?.parameters?.required, ["place", "nights", "guests"]);
  assert.match(chats.at(-1)!.messages.at(-1)!.content!, /9600/);

  const run = await app.run(6, "Когда автобус?");
  assert.equal(run.error, undefined);
  assert.equal(run.sources[0].id, "transfer");
  assert.match(chats.at(-1)!.messages[0].content!, /\[transfer\]/);
  assert.deepEqual(batches.map(batch => batch.length), [6, 1]);
  // Чат и эмбеддинги используют одну сессию SDK.
  assert.deepEqual(scopes, ["GIGACHAT_API_PERS"]);
});
