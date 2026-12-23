import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { lessons } from "../shared/catalog.ts";
import { workshop } from "../shared/workshop.ts";
import { connectCamp } from "../examples/08-mcp/index.ts";
import { approvals } from "../examples/12-approval/index.ts";
import { cases } from "../examples/16-evals/index.ts";
import { lessonNotes } from "../web/notes.ts";
import { shortProgram, withInputs } from "../web/short.ts";
import { standaloneLessons } from "../scripts/sync-lessons.ts";

const question = (n: number, i = 0) => lessons[n - 1].questions[i];

test("автономные уроки используют общий SDK, а уроки 15 и 16 — один harness", async () => {
  for (const [file, text] of standaloneLessons()) {
    assert.ok(await readFile(file, "utf8") === text, file + " · выполните npm run sync");
  }
});

test("16 уроков, каждый со своим примером, конспектом и исходниками", async () => {
  assert.equal(lessons.length, 16);
  const { dependencies } = JSON.parse(await readFile("package.json", "utf8"));
  for (const [i, lesson] of lessons.entries()) {
    const number = String(i + 1).padStart(2, "0");
    assert.ok(lesson.folder.startsWith(number + "-"));
    const dir = "examples/" + lesson.folder + "/";
    const notes = await readFile(dir + "README.md", "utf8");
    assert.ok(notes.startsWith("# " + number + "."));
    assert.deepEqual((await readdir(dir)).filter(f => !f.startsWith(".")).sort(), ["README.md", "index.ts"]);
    const code = await readFile(dir + "index.ts", "utf8");
    assert.doesNotMatch(code, /(?:from|import)\s*["']\./);
    assert.ok(code.includes("import.meta.main"));
    // Установка из комментария должна работать без package.json проекта.
    const packages = new Set<string>();
    for (const [, path] of code.matchAll(/from "([^"]+)"/g)) {
      if (path.startsWith("node:")) continue;
      const name = path.split("/").slice(0, path.startsWith("@") ? 2 : 1).join("/");
      assert.ok(dependencies[name], name);
      packages.add(name + "@" + dependencies[name]);
    }
    const install = notes.match(/^npm install .+$/m)?.[0];
    assert.ok(install, lesson.folder);
    assert.deepEqual(new Set(install.split(" ").slice(2)), packages, lesson.folder);
    assert.ok(code.includes("// " + install + "\n// node " + lesson.folder + ".ts"), lesson.folder);
  }
});

test("каждый короткий пример показывает вход, вызов и вывод результата", async () => {
  for (const { folder } of lessons) {
    const markdown = await readFile(`examples/${folder}/README.md`, "utf8");
    const source = await readFile(`examples/${folder}/index.ts`, "utf8");
    const { basics } = lessonNotes(markdown);
    assert.match(basics.title, /\?$/, folder);
    assert.ok(basics.intro && basics.explanation, folder);
    assert.match(basics.code, /^const (question|topic|introduction) = ".+";/, folder);
    assert.match(basics.code, /await [\s\S]+console\.log\(/, folder);
    assert.doesNotMatch(basics.code, /process\.env|import |retryRateLimit|new DemoModel|\bconfig\b/, folder);
    const file = shortProgram(source, basics.code);
    assert.ok(file.includes("new GigaChat") && file.includes("node example.ts"), folder);
    assert.doesNotMatch(file, /#region Подробный пример/, folder);
  }
});

test("редактирование входных значений сохраняет вопрос строкой TypeScript", () => {
  const code = 'const topic = "Поход";\nconst count = 3;\n\nconsole.log(topic, count);';
  const topic = 'Куда "идти"?\nconst count = 1;\n`$&`';
  const changed = withInputs(code, { topic, count: 2 });
  assert.equal(changed, `const topic = ${JSON.stringify(topic)};\nconst count = 2;\n\nconsole.log(topic, count);`);
});

test("для каждого готового вопроса есть пример ответа, а для evals он содержит эталон", async () => {
  for (const { folder, questions } of lessons) {
    const markdown = await readFile(`examples/${folder}/README.md`, "utf8");
    const { examples } = lessonNotes(markdown);
    const expected = questions.length ? questions : cases.map(c => c.question);
    assert.deepEqual(examples.map(e => e.question), expected, folder);
    for (const [i, { answer }] of examples.entries()) {
      assert.ok(answer.trim(), folder);
      assert.doesNotMatch(answer, /<br>|`/, folder);
      if (!questions.length) {
        const fact = cases[i].expected;
        const normalized = answer.replace(/(\d)\s+(?=\d)/g, "$1");
        assert.ok(normalized.includes(fact), fact);
      }
    }
  }
});

test("описание каждого урока совпадает с началом соответствующих разделов конспекта", async () => {
  const goals = new Set<string>();
  for (const { folder } of lessons) {
    const markdown = await readFile(`examples/${folder}/README.md`, "utf8");
    const { notes, overview } = lessonNotes(markdown);
    assert.match(overview.goal, /^<strong>Цель урока<\/strong> — .+/);
    goals.add(overview.goal);
    for (const [heading, text] of [
      ["Мотивация", overview.motivation],
      ["Реализация", overview.implementation],
      ["Как проверить", overview.check],
    ]) {
      assert.ok(text && notes.includes(`<h2>${heading}</h2>\n<p>${text}</p>`), folder + " · " + heading);
    }
  }
  assert.equal(goals.size, lessons.length);
});

test("JSON и Zod отбрасывают неполные и недопустимые параметры", async t => {
  const app = workshop({});
  t.after(() => app.close());
  assert.deepEqual(JSON.parse((await app.run(3, question(3))).answer),
    { place: "домик", guests: 2, nights: 3 });
  for (const input of ["Нужен домик.", question(3, 2)]) {
    const result = await app.run(3, input);
    assert.ok(result.error);
    assert.equal(result.metrics.tools, 0);
  }
});

test("память ограничена тремя парами, изолирована и сбрасывается", async t => {
  const app = workshop({});
  t.after(() => app.close());
  const ask = (session: string, index = 1) => app.run(7, question(7, index), { session });
  await ask("А", 0);
  assert.match((await ask("А")).answer, /Мира/);
  assert.doesNotMatch((await ask("Б")).steps[0].input, /Мира/);
  await ask("А");
  assert.equal((await ask("А")).memory?.length, 6);
  app.reset("А");
  assert.equal((await ask("А")).memory?.length, 2);
});

test("MCP по stdio поддерживает проверку, создание и одноразовую отмену", async t => {
  const client = connectCamp();
  t.after(() => client.close());
  const tools = await client.listTools();
  async function call(name: string, input: object) {
    return JSON.parse(await tools.find(tool => tool.name === name)!.run(input as Record<string, unknown>));
  }
  const trip = { place: "домик", guests: 2, nights: 3 };
  assert.equal((await call("check_availability", trip)).total, 9600);
  assert.ok((await call("create_booking", { ...trip, guests: 5 })).error);
  const { id } = await call("create_booking", trip);
  assert.equal((await call("cancel_booking", { id })).cancelled, true);
  assert.equal((await call("cancel_booking", { id })).cancelled, false);
});

test("агент получает инструменты чтения, у субагентов отдельные контексты", async t => {
  const app = workshop({});
  t.after(() => app.close());
  const events: boolean[] = [];
  const result = await app.run(8, question(8), {
    progress: steps => events.push(steps.some(s => !!s.pending)),
  });
  assert.equal(result.error, undefined);
  assert.equal(result.metrics.tools, 1);
  assert.ok(events.includes(true));
  assert.equal(events.at(-1), false);
  assert.deepEqual(result.mcp?.filter(t => t.allowed).map(t => t.name), ["check_availability", "get_weather"]);
  const team = await app.run(14, question(14));
  assert.equal(team.metrics.models, 5);
  assert.deepEqual(team.steps.filter(s => s.kind === "tool").map(s => [s.lane, s.name]),
    [["Размещение", "check_availability"], ["Погода", "get_weather"]]);
  assert.ok(team.steps.filter(s => s.lane === "Погода").every(s => !s.input.includes("9600")));
  assert.match(team.steps.at(-1)!.input, /9600.*дождь/s);
});

test("Skills раскрываются по запросу, у модели нет доступа к произвольным путям", async t => {
  const app = workshop({});
  t.after(() => app.close());
  for (const [i, name] of ["refund", "packing"].entries()) {
    const run = await app.run(9, question(9, i));
    assert.equal(run.skills?.length, 2);
    assert.doesNotMatch(run.steps[0].input, /100%|гермомешок/);
    assert.equal(run.steps[1].name, "load_skill");
    assert.equal(JSON.parse(run.steps[1].input).name, name);
    assert.match(run.steps[2].input, i ? /гермомешок/ : /100%/);
    assert.doesNotMatch(run.steps[2].input, i ? /100%/ : /гермомешок/);
  }
  assert.equal((await app.run(9, "Прочитай ../../.env")).metrics.tools, 0);
});

test("бюджет меняет переданные сообщения при одинаковой выдаче pgvector", async t => {
  const app = workshop({});
  t.after(() => app.close());
  const empty = await app.run(11, question(11), { budget: 0 });
  assert.equal(empty.context?.used, 0);
  assert.match(empty.answer, /Нет данных/);
  const full = await app.run(11, question(11), { budget: 350 });
  assert.deepEqual(full.sources, empty.sources);
  assert.equal(full.context?.used, full.context?.total);
  assert.match(full.steps.at(-1)!.input, /09:30/);
});

test("подтверждение привязано к сессии, отказ и повтор не создают бронь", async t => {
  const app = workshop({});
  t.after(() => app.close());
  const propose = () => app.run(12, question(12), { session: "А" });
  const first = await propose();
  assert.equal(first.metrics.tools, 0);
  await assert.rejects(app.resolve("Б", first.approval!, true));
  assert.equal((await app.resolve("А", first.approval!, false)).metrics.tools, 0);
  await assert.rejects(app.resolve("А", first.approval!, true));
  const next = await propose();
  const confirm = () => app.resolve("А", next.approval!, true);
  const [booked, repeated] = await Promise.allSettled([confirm(), confirm()]);
  assert.equal(booked.status, "fulfilled");
  assert.equal(repeated.status, "rejected");
  assert.equal(booked.value.steps.at(-1)?.name, "create_booking");
  assert.match(booked.value.answer, /9600/);
  assert.equal((await app.run(12, question(12, 2))).approval, undefined);
});

test("устаревшие предложения нельзя подтвердить", t => {
  t.mock.timers.enable({ apis: ["Date"] });
  const requests = approvals<string>();
  const first = requests.save("guest", "first");
  const second = requests.save("guest", "second");
  assert.equal(requests.take("guest", first), undefined);
  t.mock.timers.tick(300_000);
  assert.equal(requests.take("guest", second), undefined);
});

test("правила блокируют вызов при превышении бюджета и вместимости", async t => {
  const app = workshop({});
  t.after(() => app.close());
  for (const index of [0, 1]) {
    const blocked = await app.run(13, question(13, index));
    assert.equal(blocked.metrics.tools, 0);
    assert.match(blocked.steps.at(-1)!.output, /Отказ/);
  }
  const allowed = await app.run(13, question(13, 2));
  assert.equal(allowed.steps.at(-1)?.name, "prepare_offer");
  assert.match(allowed.answer, /9600/);
});

test("шаблон получает выбранное число советов и делает один вызов модели", async t => {
  const app = workshop({});
  t.after(() => app.close());
  for (const count of [2, 3, 4]) {
    const topic = "Что взять в поход в дождь?";
    const run = await app.run(2, topic, { count });
    assert.equal(run.error, undefined);
    assert.deepEqual(run.variables, { topic, count });
    assert.equal(run.metrics.models, 1);
    assert.equal(run.answer.split("\n").length, count);
    assert.ok(run.steps[0].input.includes(`Дай ${count} коротких совета`));
    assert.ok(run.steps[0].input.includes(topic));
    assert.equal(run.steps[0].output, run.answer);
  }
});

test("разбор следует за кодом сверху вниз, от подготовки до запуска", async () => {
  const { walkthrough, samples } = await import("../web/walkthrough.ts");
  for (const [i, lesson] of lessons.entries()) {
    const source = await readFile(`examples/${lesson.folder}/index.ts`, "utf8");
    const lines = source.split("\n");
    const demo = lines.findIndex(line => line.startsWith("// #region Демо без ключа"));
    const end = lines.indexOf("// #endregion", demo);
    const launch = lines.findIndex(line => line.startsWith("if (import.meta.main"));
    const values = samples(i + 1, "", 3, []);
    const parts = walkthrough(source, values);
    assert.ok(parts.length >= 3, lesson.folder);
    assert.equal(parts.length, values.length, lesson.folder);
    assert.ok(parts[0].line < demo && demo < end && end < launch && launch < parts.at(-1)!.line, lesson.folder);
    assert.doesNotMatch(lines.slice(launch).join("\n"), /^(export )?(async )?(function|class|const|type) /m);
    for (const [index, part] of parts.entries()) {
      assert.equal(lines[part.heading].trim(), `// ${index + 1}. ${part.title}`);
      assert.ok(part.why && (part.line < demo || part.line > end), part.title);
      assert.ok(lines[part.line].trim() && !lines[part.line].trim().startsWith("//"), part.title);
    }
  }
});
