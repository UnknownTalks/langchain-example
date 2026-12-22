import { marked, type Tokens } from "marked";

export type Basics = { title: string; intro: string; code: string; explanation: string };

// Короткое описание и полный конспект берём из одного README.
// Первый абзац каждого раздела показываем над песочницей.
export function lessonNotes(markdown: string) {
  const tokens = marked.lexer(markdown);
  const blocks = tokens.filter(t => t.type !== "space");

  function paragraph(title: string) {
    const index = blocks.findIndex(t => t.type === "heading" && t.text === title);
    const next = blocks[index + 1];
    if (index < 0 || next?.type !== "paragraph") throw new Error(`В README нужен абзац под «${title}»`);
    return marked.parseInline(next.text, { async: false });
  }

  const goal = blocks[1];
  if (goal?.type !== "paragraph" || !goal.text.startsWith("**Цель урока**")) {
    throw new Error("Укажите цель урока после заголовка README");
  }
  // В начале конспекта — один вопрос, короткий фрагмент и объяснение результата.
  const [title, intro, snippet, explanation] = blocks.slice(2, 6);
  if (title?.type !== "heading" || intro?.type !== "paragraph" ||
      snippet?.type !== "code" || snippet.lang !== "ts" || explanation?.type !== "paragraph") {
    throw new Error("После цели нужен короткий пример TypeScript с пояснением");
  }
  const basics: Basics = { title: title.text, intro: intro.text, code: snippet.text, explanation: explanation.text };
  // Тот же диалог читают в конспекте и видят до запуска в песочнице.
  const table = blocks.find((t): t is Tokens.Table =>
    t.type === "table" && t.header[1]?.text === "Пример ответа");
  if (!table?.rows.length) throw new Error("Добавьте примеры вопросов и ответов");
  const examples = table.rows.map(([input, output]) => ({
    question: input.text,
    answer: output.text.replace(/^`(.*)`$/, "$1").replaceAll("<br>", "\n"),
  }));
  const overview = {
    goal: marked.parseInline(goal.text, { async: false }),
    motivation: paragraph("Мотивация"),
    implementation: paragraph("Реализация"),
    check: paragraph("Как проверить"),
  };
  return { overview, basics, examples, notes: marked.parser(tokens) };
}
