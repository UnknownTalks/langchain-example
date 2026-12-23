// Ученику достаточно одного index.ts. Поддерживаем общие фрагменты в месте их первого появления.
// npm run sync обновляет только сворачиваемые разделы в автономных уроках.
import { readFileSync, writeFileSync } from "node:fs";
import { lessons } from "../shared/catalog.ts";

const read = (file: string) => readFileSync(file, "utf8");
const path = (n: number) => "examples/" + lessons[n - 1].folder + "/index.ts";
const lesson = (n: number) => read(path(n));

function between(text: string, from: string, to: string) {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error("Проверьте границы раздела " + from);
  return text.slice(start, end).trimEnd();
}

function region(source: string, name: string, parts: string[]) {
  const heading = "// #region " + name;
  const old = between(source, heading, "// #endregion");
  // Главы и печать в терминал у каждого урока свои.
  const body = parts.join("\n\n")
    .replace(/^\s*\/\/ #(?:end)?region.*$/gm, "")
    .replace(/^(\s*\/\/ )\d+\. /gm, "$1")
    .replace(/^ +if \(import.meta.main\) console\..+\n/gm, "");
  return source.replace(old, () => heading + "\n// Обновляется командой npm run sync.\n" + body);
}

export function standaloneLessons() {
  const loop = lesson(10);
  const booking = lesson(12);
  const skills = lesson(9);
  const components = "Компоненты из предыдущих уроков";
  const demo = "Демо без ключа и повтор запроса";
  const trace = read("shared/trace.ts");
  const support = [
    between(loop, "export class LessonError", "// #region Демо"),
    between(lesson(8), "export const stay", "// #region Демо"),
    between(booking, "export async function extract", "const rates"),
    between(booking, "export async function decide", "// #region Демо"),
    between(skills, "const documents", "// #region Демо").replaceAll("documents", "instructions"),
    between(lesson(14), "export async function delegate", "// #region Демо"),
    trace.slice(trace.indexOf("export type Step")).trimEnd(),
  ];
  const sdk = read("shared/sdk.ts").split("\n\n").slice(1).join("\n\n").trimEnd();
  const offline = read("shared/demo.ts");
  const terms = between(lesson(6), "const terms", "function encode");
  const core = between(lesson(15), "// 1. Собираем", "// #region " + components);
  const files = new Map<string, string>();
  for (let n = 1; n <= lessons.length; n++) {
    let source = lesson(n);
    if (n === 15) source = region(source, components, support);
    if (n === 16) source = region(source, components, [core, ...support]);
    const setup = [
      sdk,
      ...(source.slice(0, source.indexOf("// #region " + demo)).includes("const terms =") ? [] : [terms]),
      offline.slice(offline.indexOf("// Локальный сценарий")).trimEnd(),
      `function connectModel(): Model {
  if (existsSync(".env")) process.loadEnvFile();
  const env = process.env;
  if (!env.CLOUDRU_API_KEY?.trim() && !env.GIGACHAT_CREDENTIALS?.trim()) {
    console.log("Демо без ключа");
    return new DemoModel();
  }
  const { model, name, cloud } = createSDK(env);
  console.log(name, cloud ? "Cloud.ru" : "GigaChat API");
  return model;
}`,
    ];
    files.set(path(n), region(source, demo, setup));
  }
  return files;
}

if (import.meta.main) {
  for (const [file, text] of standaloneLessons()) writeFileSync(file, text);
}
