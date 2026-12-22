// В браузере меняем только значения в начале примера. Вопрос всегда остаётся строкой TypeScript.
export function withInputs(code: string, values: Record<string, string | number>) {
  const end = code.indexOf("\n\n");
  const input = code.slice(0, end).replace(/^const (\w+) = .+;$/gm, (line, name: string) =>
    Object.hasOwn(values, name) ? `const ${name} = ${JSON.stringify(values[name])};` : line);
  return input + code.slice(end);
}

// Для скачивания берём из того же index.ts импорты, подготовку, локальное демо
// и подключение GigaChat. Уроки с MCP сохраняют также ветку запуска сервера.
// Обычный блок запуска заменяем учебным примером из README.
export function shortProgram(source: string, code: string) {
  // Полная версия той же операции не нужна в скачанном примере.
  source = source.replace(/\/\/ #region Подробный пример[\s\S]*?\/\/ #endregion\n\n/, "");
  const main = "if (import.meta.main) {";
  const start = source.indexOf(main);
  const imports = source.indexOf("import ");
  const launcher = source.lastIndexOf("\nif (import.meta.main", start);
  const model = source.indexOf("  // Для GigaChat", start);
  const end = source.indexOf("\n\n", model);
  if (imports < 0 || launcher < imports || start < 0 || model < 0 || end < 0) {
    throw new Error("Проверьте блоки запуска, входных данных и настройки модели");
  }
  const install = source.match(/^\/\/ npm install .+$/m)?.[0];
  const helpers = source.slice(imports, source.lastIndexOf("\n// Запуск", launcher)).trimEnd();
  const indent = (text: string) => text.replace(/^(?=.)/gm, "  ");
  return [
    "// Node.js 22.18+. Сохраните этот файл как example.ts.",
    install,
    "// node example.ts",
    "",
    "async function example() {",
    indent(code),
    "",
    "  function connectModel() {",
    indent(source.slice(model, end)),
    "    return model;",
    "  }",
    "}",
    "",
    "// Подготовка модели и вспомогательных функций.",
    helpers,
    source.slice(launcher, start + main.length),
    "  await example();",
    "}",
    "",
  ].join("\n");
}
