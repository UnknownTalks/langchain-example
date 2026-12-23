import { execFile } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { lessons } from "../shared/catalog.ts";
import { lessonNotes } from "../web/notes.ts";
import { shortProgram, withInputs } from "../web/short.ts";

const execute = promisify(execFile);
const env = { ...process.env, CLOUDRU_API_KEY: "", GIGACHAT_CREDENTIALS: "", DATABASE_URL: "" };
const expected = [
  /LangChain/, /3\. Возьмите запасные носки/, /nights: 3/, /7200/, /Ответ.*7200/,
  /09:30/, /Вас зовут Мира/, /9600/, /100%/, /calculate_cost[\s\S]*9600/,
  /09:30/, /отклонили/, /12800/, /9600[\s\S]*дождь/, /calculate_cost[\s\S]*9600[\s\S]*check_availability[\s\S]*отклонили/, /passed: 10/,
];
const shortExpected = [...expected];
shortExpected[4] = /7200/;
shortExpected[14] = /9600[\s\S]*Подтвердите[\s\S]*отклонили/;
shortExpected[15] = /9600[\s\S]*Сумма верна true[\s\S]*Путь верен true[\s\S]*Источник найден true[\s\S]*Задача пройдена true/;

// За пределами репозитория доступны только пакеты npm и один файл с произвольным именем.
const cwd = await mkdtemp(join(tmpdir(), "langchain-lesson-"));
try {
  await symlink(resolve("node_modules"), join(cwd, "node_modules"), "junction");
  async function check(args: string[], pattern: RegExp) {
    const { stdout } = await execute(process.execPath, ["lesson.ts", ...args], { cwd, env, timeout: 45_000 });
    assert.match(stdout, pattern);
    return stdout;
  }

  for (const [i, { folder }] of lessons.entries()) {
    const source = await readFile(`examples/${folder}/index.ts`, "utf8");
    const file = join(cwd, "lesson.ts");
    await writeFile(file, source);
    await check([], expected[i]);
    if (i === 1) {
      const steps = await check(["--steps", "Что взять в поход в дождь?", "2"], /Результат string/);
      assert.match(steps, /Дай 2 коротких совета/);
      assert.doesNotMatch(steps, /3\. Возьмите запасные носки/);
    }
    if (i === 4) await check(["--steps"], /Гость[\s\S]*calculate_cost[\s\S]*Калькулятор.*7200[\s\S]*Ответ.*7200/);
    if (i === 11) await check(["--approve"], /create_booking[\s\S]*создана/);
    if (i === 14) await check(["--approve"], /check_availability[\s\S]*бронь создана на 9600/);
    const { basics } = lessonNotes(await readFile(`examples/${folder}/README.md`, "utf8"));
    await writeFile(file, shortProgram(source, basics.code));
    await check([], shortExpected[i]);
    if (i === 4) {
      const code = withInputs(basics.code, { question: lessons[i].questions[1] });
      await writeFile(file, shortProgram(source, code));
      await check([], /6000/);
    }
    if (i === 11) await check(["--approve"], /create_booking[\s\S]*Бронь создана/);
    if (i === 14) await check(["--approve"], /Подтвердите[\s\S]*бронь создана на 9600/);
    console.log("✓", folder, "· полный и короткий пример");
  }
} finally {
  await rm(cwd, { recursive: true, force: true });
}
