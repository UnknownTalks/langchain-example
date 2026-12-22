import assert from "node:assert/strict";
import { test } from "node:test";
import { workshop } from "../shared/workshop.ts";

test("Cloud.ru: GigaChat 4, локальный поиск и повтор после HTTP 429", async t => {
  const bodies: Record<string, unknown>[] = [];
  const key = "test-cloudru-key";
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    assert.equal(req.url, "https://foundation-models.api.cloud.ru/v1/chat/completions");
    assert.equal(req.headers.get("authorization"), "Bearer " + key);
    bodies.push(await req.json());
    if (bodies.length === 1) return Response.json({ error: { message: "Too Many Requests" } }, { status: 429 });
    return Response.json({
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "09:30 [transfer]" } }],
      usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
    });
  });
  const app = workshop({ CLOUDRU_API_KEY: key });
  t.after(() => app.close());
  const run = await app.run(6, "Когда автобус?");
  assert.equal(run.error, undefined);
  assert.equal(app.info.provider, "Cloud.ru");
  assert.equal(app.info.embeddingModel, "local");
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].model, "GigaChat/GigaChat-4-708B-A41");
  assert.equal(bodies[0].max_tokens, 2500);
  assert.equal(bodies[0].temperature, 0.5);
  assert.equal(bodies[0].presence_penalty, 0);
  assert.equal(bodies[0].top_p, 0.95);
  assert.equal(run.sources[0].id, "transfer");
  assert.equal(run.metrics.tokens, 13);
  assert.ok(!JSON.stringify({ run, info: app.info }).includes(key));
});

test("Cloud.ru: при HTTP 402 для эмбеддингов нет повторов и скрытой подмены", async t => {
  const embeddingModel = "ai-sage/Giga-Embeddings-instruct-480M";
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    calls++;
    const req = new Request(input, init);
    assert.equal(req.url, "https://foundation-models.api.cloud.ru/v1/embeddings");
    const body = await req.json();
    assert.equal(body.model, embeddingModel);
    assert.equal(body.encoding_format, "float");
    return Response.json({ error: { message: "Insufficient balance for this request." } }, { status: 402 });
  });
  const app = workshop({ CLOUDRU_API_KEY: "test-key", CLOUDRU_EMBEDDINGS: embeddingModel });
  t.after(() => app.close());
  const run = await app.run(6, "Когда автобус?");
  assert.equal(calls, 1);
  assert.match(run.error!, /HTTP 402/);
  assert.equal(run.steps[0].failed, true);
  assert.equal(run.metrics.models, 0);
});
