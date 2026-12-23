// Ученику достаточно одного index.ts. Поддерживаем общие фрагменты в месте их первого появления.
// npm run sync обновляет только сворачиваемые разделы в двух последних уроках.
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
    between(loop, "export class LessonError", "// #region Демо").replaceAll("z.", "schema."),
    between(lesson(8), "export const stay", "// #endregion"),
    between(booking, "export async function extract", "const rates"),
    between(booking, "export async function decide", "// #endregion"),
    between(skills, "const documents", "// #endregion").replaceAll("documents", "instructions").replaceAll("z.", "schema."),
    between(lesson(14), "export async function delegate", "// #endregion"),
    trace.slice(trace.indexOf("export type Step")).trimEnd(),
  ];
  const offline = read("shared/demo.ts");
  const fallback = [
    between(loop, "function retryRateLimit", "function request"),
    offline.slice(offline.indexOf("function request")).trimEnd(),
  ];
  const agent = region(region(lesson(15), components, support), demo, fallback);
  const core = between(agent, "// 1. Собираем", "// #region " + components);
  const evaluation = region(region(lesson(16), components, [core, ...support]), demo, fallback);
  return new Map([[path(15), agent], [path(16), evaluation]]);
}

if (import.meta.main) {
  for (const [file, text] of standaloneLessons()) writeFileSync(file, text);
}
