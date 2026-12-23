import { mkdir, writeFile } from "node:fs/promises";
import { lessons } from "../shared/catalog.ts";
import { workshop } from "../shared/workshop.ts";
import type { Run } from "../shared/trace.ts";

const app = workshop();
if (!app.info.live || !/gigachat/i.test(app.info.name)) {
  throw new Error("Для проверки нужен ключ и модель GigaChat в .env.");
}

const results: { lesson: number; pass: boolean; run: Run }[] = [];
function check(lesson: number, run: Run, valid: boolean) {
  const pass = !run.error && !!run.answer && run.metrics.models > 0 && valid;
  results.push({ lesson, pass, run });
  console.log(lesson, pass ? "✓" : "×", run.error ?? run.answer.slice(0, 100).replaceAll("\n", " "),
    run.steps.filter(s => s.kind === "tool").map(s => s.name).join(" → "));
  if (!pass) process.exitCode = 1;
}

async function example(lesson: number, pattern: RegExp, tools: string[] = [], index = 0) {
  const run = await app.run(lesson, lessons[lesson - 1].questions[index]);
  const actual = run.steps.filter(step => step.kind === "tool").map(step => step.name);
  check(lesson, run, pattern.test(run.answer.replace(/(\d)\s+(?=\d)/g, "$1")) &&
    actual.join() === tools.join() && run.steps.every(step => !step.failed));
  return run;
}

try {
  console.log(app.info.name, app.info.provider, app.info.embeddingModel);
  await example(1, /gigachain/i);
  await example(2, /[а-я]/i);
  await example(3, /"place": "домик"[\s\S]*"nights": 3[\s\S]*"guests": 2/);
  await example(4, /7200/, ["calculate_cost"]);
  await example(5, /7200/, ["calculate_cost"]);
  await example(6, /0?9:30/);
  await example(7, /[а-я]/i);
  await example(7, /(?=.*мир[аы])(?=.*домик)/is, [], 1);
  await example(8, /9600/, ["check_availability"]);
  await example(8, /дожд|16/i, ["get_weather"], 2);
  await example(9, /100\s*%|полн/i, ["load_skill"]);
  await example(9, /гермомеш|дождевик/i, ["load_skill"], 1);
  await example(10, /9600/, ["search_guide", "calculate_cost"]);
  await example(11, /0?9:30/);
  for (const approved of [false, true]) {
    const proposal = await example(12, /9600/);
    if (!proposal.approval) { process.exitCode = 1; continue; }
    const result = await app.resolve("cli", proposal.approval, approved);
    check(12, result, approved ? result.steps.some(s => s.name === "create_booking") :
      result.metrics.tools === 0 && result.answer.includes("отклонили"));
  }
  await example(13, /превышает/);
  await example(13, /мест/, [], 1);
  await example(13, /9600/, ["prepare_offer"], 2);
  await example(14, /(?=.*9600)(?=.*дожд)/is, ["check_availability", "get_weather"]);
  await example(15, /9600/, ["search_guide", "calculate_cost"]);
  const proposal = await example(15, /9600/, ["check_availability"], 1);
  if (proposal.approval) {
    const result = await app.resolve("cli", proposal.approval, true);
    check(15, result, result.steps.at(-1)?.name === "create_booking" && result.answer.includes("9600"));
  } else process.exitCode = 1;
  await example(15, /дожд|16/i, ["get_weather"], 6);
  await example(15, /недостаточно|не хватает|мест|вместим|нельзя|невозмож|недоступ/i, ["check_availability"], 7);

  const report = await app.evaluate();
  console.log(16, report.summary);
  if (report.summary.passed !== report.summary.total) process.exitCode = 1;
  await mkdir("reports", { recursive: true });
  const path = `reports/gigachat-${Date.now()}.json`;
  await writeFile(path, JSON.stringify({ ...app.info, results, report }, null, 2));
  console.log(path);
} finally {
  await app.close();
}
