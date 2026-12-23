import type { Run, Step } from "../shared/trace.ts";
import type { Report } from "../examples/16-evals/index.ts";

export type Part = {
  title: string;
  why: string;
  heading: number;
  line: number;
  value?: string;
};

// Показываем только фактический расчёт. Модель может вместо него уточнить цену.
export function calculation(run: Run) {
  const step = run.steps.find(s => s.kind === "tool" && s.name === "calculate_cost");
  if (!step || step.pending || step.failed) return;
  try {
    const { price, nights } = JSON.parse(step.input);
    const { total } = JSON.parse(step.output);
    if (![price, nights, total].every(Number.isFinite)) return;
    const rubles = new Intl.NumberFormat("ru-RU");
    return `${rubles.format(price)} ₽ × ${nights} = ${rubles.format(total)} ₽`;
  } catch {
    return;
  }
}

// Порядок рассказа задаёт сам index.ts. После заголовка идут пояснение и строка кода.
// Считаем строки исходного файла, в том числе внутри свёрнутого блока демо.
export function walkthrough(code: string, values: (string | undefined)[] = []): Part[] {
  const lines = code.split("\n");
  const parts: Part[] = [];
  for (const [index, text] of lines.entries()) {
    const heading = text.trim().match(/^\/\/ (\d+)\. (.+)$/);
    if (!heading) continue;
    const [, number, title] = heading;
    let line = index + 1;
    const comments: string[] = [];
    while (lines[line]?.trim().startsWith("//")) {
      comments.push(lines[line].trim().slice(2).trim());
      line++;
    }
    parts.push({ title, why: comments.join(" "), heading: index, line, value: values[Number(number) - 1] });
  }
  return parts;
}

// У каждого шага есть своё место для данных запуска. Оставляем его пустым,
// если шаг только объявляет функцию или до него ещё не дошли.
export function samples(number: number, question: string, count: number, steps: Step[], run?: Run, report?: Report): (string | undefined)[] {
  const calls = steps.filter(s => s.kind === "model");
  const tool = (name: string) => steps.find(s => s.kind === "tool" && s.name === name);
  const event = (name: string) => steps.find(s => s.name === name)?.output;
  const search = steps.find(s => s.kind === "retrieval");
  const first = calls[0];
  const answer = run?.error || run?.answer;

  switch (number) {
    case 1: return [undefined, question, first?.input, first?.output, answer];
    case 2: return [
      JSON.stringify(run?.variables ?? { topic: question, count }, null, 2),
      undefined, first?.input,
      first?.output && !first.failed ? "choices[0].message.content → " + first.output : undefined,
      run?.answer && "string → " + run.answer,
    ];
    case 3: return [question, first?.output, answer, undefined];
    case 4: return [undefined, first?.input, first?.output, tool("calculate_cost")?.output, answer];
    case 5: return [
      undefined, tool("calculate_cost")?.input, first?.input,
      calls[1]?.input ?? first?.output, answer,
    ];
    case 6: return [undefined, undefined, undefined, search?.output, first?.input, answer];
    case 7: return [
      undefined, first?.input, run?.memory?.map(m => m.role + " · " + m.text).join("\n"),
      undefined, answer,
    ];
    case 8: return [
      undefined, undefined, run?.mcp?.filter(t => t.allowed).map(t => t.name).join(", "),
      steps[0]?.output, steps.find(s => s.kind === "tool")?.output ?? answer,
    ];
    case 9: return [undefined, first?.input, tool("load_skill")?.output, calls[1]?.input, answer];
    case 10: return [
      undefined, undefined, search?.output, first?.output,
      steps.filter(s => s.kind === "tool").map(s => s.name + " → " + s.output).join("\n"), answer,
    ];
    case 11: return [
      undefined, search?.output, run?.context?.parts.map(p => (p.included ? "✓ " : "× ") + p.text).join("\n"),
      first?.input, answer,
    ];
    case 12: return [
      first?.output, undefined, undefined, event("Решение человека"),
      event("Запрос подтверждения"), tool("create_booking")?.output ?? (run?.approval ? undefined : answer),
    ];
    case 13: return [first?.output, undefined, undefined, event("Правила"), answer];
    case 14: return [
      undefined, question, tool("check_availability")?.output, tool("get_weather")?.output,
      calls.find(s => s.lane === "Координатор")?.input, answer,
    ];
    case 15: return [
      question, event("Память"), steps.filter(s => s.kind === "tool").map(s => s.name).join(" → "),
      event("Правила"), event("Запрос подтверждения"), event("Решение человека"), answer,
    ];
    case 16: {
      const row = report?.rows.find(r => r.example.source === "cabin");
      return [
        row?.example.tools.join(" → "), row?.run.steps.map(s => s.name).join(" → "),
        row && JSON.stringify({ answer: row.answer, trajectory: row.trajectory, hit: row.hit }),
        undefined, row?.run.answer || row?.run.error, report && JSON.stringify(report.summary, null, 2),
      ];
    }
    default: return [];
  }
}
