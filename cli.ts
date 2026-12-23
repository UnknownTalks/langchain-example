import { createInterface } from "node:readline/promises";
import type { Run } from "./shared/trace.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { lessons } from "./shared/catalog.ts";
import { workshop } from "./shared/workshop.ts";

const [, , step, ...words] = process.argv;
const number = Number(step);
const lesson = lessons[number - 1];
if (!lesson) {
  console.error("Укажите номер шага, например npm run lesson -- 1");
  process.exit(1);
}
// В уроке 02 можно передать число советов последним аргументом.
const count = number === 2 && /^\d+$/.test(words.at(-1) ?? "") ? Number(words.pop()) : 3;
if (![2, 3, 4].includes(count)) {
  console.error("Выберите 2, 3 или 4 совета.");
  process.exit(1);
}
const maxTurns = Number(words[0] ?? 4);
if (number === 16 && ![2, 3, 4].includes(maxTurns)) {
  console.error("Лимит обращений к модели должен быть 2, 3 или 4.");
  process.exit(1);
}

const app = workshop();
console.log(`\n${lesson.title} · ${app.info.name} · ${app.info.db} + pgvector\n`);
try {
  if (number === 16) {
    const report = await app.evaluate(maxTurns);
    console.table(report.rows.map(({ run, answer, trajectory, hit, pass }) => ({
      вопрос: run.question, ответ: answer, траектория: trajectory, "hit@2": hit ?? "—",
      мс: run.metrics.ms, итог: run.error || (pass ? "✓" : "×"),
    })));
    console.log(report.summary);
    await mkdir("reports", { recursive: true });
    const path = `reports/eval-${Date.now()}.json`;
    await writeFile(path, JSON.stringify({ ...app.info, ...report }, null, 2));
    console.log(`Полный отчёт и траектории → ${path}`);
    if (report.summary.passed !== report.summary.total) process.exitCode = 1;
  } else {
    const question = words.filter(w => !["--approve", "--reject"].includes(w)).join(" ").trim();
    console.log("Запускаем", `examples/${lesson.folder}/index.ts`);
    let result = await app.run(number, question || lesson.questions[0], { count });
    print(result);
    if ((number === 7 || number === 15) && !question && !result.error) {
      result = await app.run(number, lesson.questions[1]);
      print(result);
    }
    if (result.approval) {
      let approve = words.includes("--approve");
      if (!approve && !words.includes("--reject") && process.stdin.isTTY) {
        const terminal = createInterface({ input: process.stdin, output: process.stdout });
        const answer = await terminal.question("Подтвердить учебную бронь? [да/нет] ");
        terminal.close();
        approve = answer.trim().toLowerCase() === "да";
      }
      print(await app.resolve("cli", result.approval, approve), result.steps.length);
    }
  }
} finally {
  await app.close();
}

function print(result: Run, skip = 0) {
  if (!skip) console.log("Вход", result.variables ?? result.question);
  for (const [i, step] of result.steps.entries()) {
    if (i < skip) continue;
    console.log(`\n${i + 1}. ${step.name} (${step.ms} мс)`);
    console.log("→", step.input);
    console.log("←", step.output);
  }
  if (result.error) {
    console.error(result.error);
    process.exitCode = 1;
  } else if (result.variables) {
    console.log("\nStringOutputParser →", typeof result.answer, "\n" + result.answer);
  } else if (result.steps.at(-1)?.output !== result.answer) console.log("\n" + result.answer);
  console.log("\nМетрики", result.metrics, "\n");
}
