import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createServer } from "node:http";
import GigaChat from "gigachat";
import type { Chat } from "gigachat/interfaces";
import { workshop } from "../shared/workshop.ts";

// Меняем только адрес доставки в тесте. Заголовки, сериализация и разбор ошибок остаются у SDK.
async function localCloud(t: TestContext, replies: [number, unknown][]) {
  const calls: { path?: string; authorization?: string; body: Record<string, unknown> }[] = [];
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    calls.push({ path: req.url, authorization: req.headers.authorization, body: JSON.parse(text) });
    const [status, payload] = replies.shift() ?? [500, {}];
    res.writeHead(status, { "Content-Type": "application/json", "Retry-After": "0" });
    res.end(JSON.stringify(payload));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const base = `http://127.0.0.1:${addr.port}/v1`;
  function redirect(client: GigaChat) {
    assert.equal(client._settings.baseUrl, "https://foundation-models.api.cloud.ru/v1");
    client._client.defaults.baseURL = base;
  }
  const { chat, embeddings } = GigaChat.prototype;
  t.mock.method(GigaChat.prototype, "chat", function (this: GigaChat, input: Chat) {
    redirect(this);
    return chat.call(this, input);
  });
  t.mock.method(GigaChat.prototype, "embeddings", function (this: GigaChat, texts: string[], model: string) {
    redirect(this);
    return embeddings.call(this, texts, model);
  });
  return calls;
}

const completion = (content: string) => ({
  choices: [{ message: { role: "assistant", content } }], usage: { total_tokens: 13 },
});

test("Cloud.ru — GigaChat 4, локальный поиск и повтор после HTTP 429", async t => {
  const calls = await localCloud(t, [[429, {}], [200, completion("09:30 [transfer]")]]);
  const key = "test-cloudru-key";
  const app = workshop({ CLOUDRU_API_KEY: key, GIGACHAT_CREDENTIALS: "other" });
  t.after(() => app.close());
  const run = await app.run(6, "Когда автобус?");
  assert.equal(run.error, undefined);
  assert.equal(app.info.provider, "Cloud.ru");
  assert.equal(app.info.embeddingModel, "local");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].path, "/v1/chat/completions");
  assert.equal(calls[0].authorization, "Bearer " + key);
  assert.deepEqual(calls[0], calls[1]);
  const { body } = calls[0];
  assert.equal(body.model, "GigaChat/GigaChat-4-708B-A41");
  assert.equal(body.max_tokens, 2500);
  assert.equal(body.temperature, 0.5);
  assert.equal(body.presence_penalty, 0);
  assert.equal(body.top_p, 0.95);
  assert.equal(run.sources[0].id, "transfer");
  assert.equal(run.metrics.tokens, 13);
  assert.ok(!JSON.stringify({ run, info: app.info }).includes(key));
});

test("Cloud.ru — вызов инструмента сохраняет id и аргументы при продолжении диалога", async t => {
  const call = { type: "function", id: "call_42",
    function: { name: "calculate_cost", arguments: '{"price":2400,"nights":3}' } };
  const message = { role: "assistant", content: null, tool_calls: [call] };
  const calls = await localCloud(t, [[200, { choices: [{ message }] }], [200, completion("7200 ₽")]]);
  const app = workshop({ CLOUDRU_API_KEY: "test-key" });
  t.after(() => app.close());
  const run = await app.run(5, "3 ночи по 2400 рублей");
  assert.equal(run.answer, "7200 ₽");
  assert.equal(run.metrics.tools, 1);
  assert.equal(calls[0].body.functions, undefined);
  assert.match(JSON.stringify(calls[0].body.tools), /calculate_cost/);
  const history = calls[1].body.messages as unknown[];
  assert.deepEqual(history.slice(-2), [message, { role: "tool", tool_call_id: "call_42", content: '{"total":7200}' }]);
});

test("Cloud.ru — при HTTP 402 для эмбеддингов нет повторов и скрытой подмены", async t => {
  const embeddingModel = "ai-sage/Giga-Embeddings-instruct-480M";
  const calls = await localCloud(t, [[402, { error: "Insufficient balance" }]]);
  const app = workshop({ CLOUDRU_API_KEY: "test-key", CLOUDRU_EMBEDDINGS: embeddingModel });
  t.after(() => app.close());
  const run = await app.run(6, "Когда автобус?");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/v1/embeddings");
  assert.equal(calls[0].body.model, embeddingModel);
  assert.match(run.error!, /HTTP 402/);
  assert.equal(run.steps[0].failed, true);
  assert.equal(run.metrics.models, 0);
});
