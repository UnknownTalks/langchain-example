import assert from "node:assert/strict";
import { test } from "node:test";
import { lessons } from "../shared/catalog.ts";
import { workshop } from "../shared/workshop.ts";
import { agentLoop } from "../examples/10-agent-loop/index.ts";
import { grade, summarize } from "../examples/16-evals/index.ts";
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
  assert.equal(summary.passed, 10);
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
  assert.equal(limited.summary.passed, 8);
  assert.equal(limited.summary.trajectories, 80);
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

  await assert.rejects(agentLoop(new DemoModel(), "Сколько стоит домик на 3 ночи?",
    async () => assert.fail("Последний шаг не должен запускать поиск"), 1), /лимит/);
});

test("harness ведёт диалог от тарифа до одноразовой записи с согласия гостя", async t => {
  const app = workshop({});
  t.after(() => app.close());
  const [price, book, team, refund, expensive, tent] = lessons[14].questions;
  const ask = (text: string, session = "А", budget = 150) => app.run(15, text, { session, budget });
  const result = await ask(price);
  assert.deepEqual(result.steps.filter(s => s.kind === "tool").map(s => s.name), ["search_guide", "calculate_cost"]);
  assert.equal(result.sources[0].id, "cabin");
  assert.doesNotMatch((await ask(book, "Б")).answer, /9600/);
  const offer = await ask(book);
  assert.equal(offer.context?.used, price.length);
  assert.ok(offer.steps.find(s => s.kind === "model")?.input.includes(price));
  assert.deepEqual(offer.mcp?.filter(t => t.allowed).map(t => t.name), ["check_availability"]);
  assert.equal(offer.metrics.tools, 1);
  assert.ok(offer.approval);
  await assert.rejects(app.resolve("Б", offer.approval, true));
  const accept = () => app.resolve("А", offer.approval!, true);
  const [yes, repeat] = await Promise.allSettled([accept(), accept()]);
  assert.equal(yes.status, "fulfilled");
  assert.equal(repeat.status, "rejected");
  assert.equal(yes.value.approval, undefined);
  assert.match(yes.value.memory!.at(-1)!.text, /бронь создана на 9600/);
  assert.deepEqual(yes.value.steps.slice(-2).map(s => s.name), ["Решение человека", "create_booking"]);
  const branch = await ask(team);
  assert.ok(branch.steps.some(s => s.lane === "Координатор"));
  const rejected = await ask(book);
  const no = await app.resolve("А", rejected.approval!, false);
  assert.equal(no.metrics.tools, 1);
  assert.equal(no.memory?.length, 6);
  assert.match(no.answer, /отклонили/);
  assert.equal((await ask(refund)).skills?.length, 2);
  assert.equal((await ask(expensive)).metrics.tools, 0);
  const pending = await ask(tent);
  await ask(price);
  await assert.rejects(app.resolve("А", pending.approval!, true));
  const missing = await ask(book, "А", 0);
  assert.equal(missing.context?.used, 0);
  assert.equal(missing.metrics.models, 0);
  assert.equal(missing.approval, undefined);
  const fresh = await ask(tent);
  app.reset("А", 15);
  await assert.rejects(app.resolve("А", fresh.approval!, true));
  assert.equal((await ask(book)).approval, undefined);
  for (const [index, name] of [[6, "get_weather"], [7, "check_availability"]] as const) {
    const simple = await ask(lessons[14].questions[index]);
    assert.deepEqual(simple.mcp?.filter(t => t.allowed).map(t => t.name), [name]);
    assert.deepEqual(simple.steps.filter(s => s.kind === "tool").map(s => s.name), [name]);
    assert.equal(simple.steps.some(s => s.lane), false);
  }
});

test("evals не меняют память демонстрации и отклоняют запись без согласия", async t => {
  const app = workshop({});
  t.after(() => app.close());
  const [price, book] = lessons[14].questions;
  await app.run(15, price);
  const { rows } = await app.evaluate();
  const offer = await app.run(15, book);
  assert.ok(offer.approval);
  assert.equal(offer.context?.used, price.length);
  const row = rows.find(row => row.example.approve)!;
  assert.equal(row.run.memory?.length, 4);
  assert.equal(row.run.metrics.tools, 4);
  const steps = row.run.steps.filter(s => s.name !== "Решение человека");
  const invalid = grade(row.example, { ...row.run, steps });
  assert.equal(invalid.answer, true);
  assert.equal(invalid.trajectory, false);
  assert.equal(invalid.pass, false);
});
