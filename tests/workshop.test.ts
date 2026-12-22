import assert from "node:assert/strict";
import { test } from "node:test";
import { lessons } from "../shared/catalog.ts";
import { workshop } from "../shared/workshop.ts";
import { harness } from "../examples/10-harness/index.ts";
import { grade, summarize } from "../examples/15-evals/index.ts";
import { DemoModel } from "../shared/demo.ts";
import { calculation } from "../web/walkthrough.ts";

test("пояснение под кодом показывает только выполненный расчёт", async t => {
  const app = workshop({});
  t.after(() => app.close());
  for (const n of [4, 5]) {
    const questions = lessons[n - 1].questions;
    const first = await app.run(n, questions[0]);
    const next = await app.run(n, questions[1]);
    const missingPrice = await app.run(n, questions[2]);
    assert.equal(calculation(first)?.replaceAll(/\s/g, ""), "2400₽×3=7200₽");
    assert.equal(calculation(next)?.replaceAll(/\s/g, ""), n === 4 ? "800₽×5=4000₽" : "1500₽×4=6000₽");
    assert.equal(calculation(missingPrice), undefined);
  }
});

test("от сообщения до harness и evals на встроенном pgvector", async t => {
  const app = workshop({});
  t.after(() => app.close());
  const run = (step: number) => app.run(step, lessons[step - 1].questions[0]);

  const first = await run(1);
  assert.match(first.answer, /LangChain/);
  assert.equal(first.metrics.tokens, null);
  const chain = await run(2);
  assert.match(chain.steps[0].input, /3 коротких совета/);
  const tool = await run(4);
  assert.deepEqual(JSON.parse(tool.answer), { total: 7200 });
  assert.equal(tool.metrics.models, 1);
  const agent = await run(5);
  assert.deepEqual(agent.steps.map(s => s.kind), ["model", "tool", "model"]);
  assert.match(agent.answer, /7200/);

  const [rag, combined] = await Promise.all([run(6), run(10)]);
  assert.equal(rag.sources.length, 2);
  assert.equal(rag.sources[0].id, "transfer");
  assert.ok(rag.sources[0].score > rag.sources[1].score);
  assert.match(rag.answer, /09:30/);
  assert.match(combined.answer, /9600/);
  assert.deepEqual(combined.steps.map(s => s.name),
    ["Демо", "search_guide", "pgvector", "Демо", "calculate_cost", "Демо"]);
  const unknown = await app.run(10, "Сколько стоит сауна?");
  assert.match(unknown.answer, /Нет данных/);

  const { rows, summary } = await app.evaluate();
  assert.equal(summary.passed, 5);
  assert.equal(summary.hitAt2, 100);
  assert.equal(summary.trajectories, 100);
  assert.equal(rows.filter(row => row.hit !== null).length, 3);

  // Правильный факт, но неверный маршрут, не должен проходить проверку.
  const { example, run: actual } = rows[2];
  const reversed = grade(example, { ...actual, answer: "9 600 ₽", steps: actual.steps.toReversed() });
  assert.equal(reversed.answer, true);
  assert.equal(reversed.trajectory, false);
  assert.equal(reversed.pass, false);
  const wrong = grade(example, { ...actual, answer: "19600 ₽", sources: [] });
  assert.equal(wrong.answer, false);
  assert.equal(wrong.hit, false);
  assert.equal(summarize([reversed, wrong]).hitAt2, 50);

  const limited = await app.evaluate(2);
  assert.equal(limited.summary.passed, 3);
  assert.equal(limited.summary.trajectories, 60);
  assert.equal(limited.summary.hitAt2, 100);
  assert.match(limited.rows[2].run.error!, /лимит/);
});

test("невалидные аргументы и лимит цикла", async () => {
  const app = workshop({});
  const invalid = await app.run(4, "Сколько стоят 31 ночь по 500 рублей?");
  assert.match(invalid.error!, /от 1 до 30/);
  assert.equal(invalid.metrics.tools, 0);
  const corrected = await app.run(5, "31 ночь по 3200 рублей");
  assert.match(corrected.answer, /от 1 до 30/);
  assert.doesNotMatch(JSON.stringify(corrected), /node_modules/);

  await assert.rejects(harness(new DemoModel(), "Сколько стоит домик на 3 ночи?",
    async () => assert.fail("Последний шаг не должен запускать поиск"), 1), /лимит/);
});
