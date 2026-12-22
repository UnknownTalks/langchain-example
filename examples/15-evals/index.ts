// Запрос гостя — «Сколько стоит домик на 3 ночи?»
// Пример ответа — Три ночи в домике стоят 9 600 ₽. [cabin]

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install @langchain/openai@1.9.0 langchain@1.6.13 @langchain/core@1.5.6 zod@4.6.7 @electric-sql/pglite@0.6.4 @electric-sql/pglite-pgvector@0.2.0
// node 15-evals.ts

import { existsSync } from "node:fs";
import { ChatOpenAI } from "@langchain/openai";
import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { AIMessage, HumanMessage, SystemMessage, tool, ToolMessage, type BaseMessage } from "langchain";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { z } from "zod/v3";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";

export type Example = {
  question: string;
  expected: string;
  tools: string[];
  source?: string;
};

// 1. Задаём пять эталонов
// Для домика указываем ожидаемую сумму, источник и порядок инструментов. Агент получает только вопрос.
export const cases: Example[] = [
  {
    question: "Сколько стоят 3 ночи по 2400 рублей?",
    expected: "7200", tools: ["calculate_cost"],
  },
  {
    question: "Во сколько отправляется первый автобус до лагеря?",
    expected: "09:30", tools: ["search_guide"], source: "transfer",
  },
  {
    question: "Сколько стоит домик на 3 ночи?",
    expected: "9600", tools: ["search_guide", "calculate_cost"], source: "cabin",
  },
  {
    question: "Сколько стоит место для палатки на 2 ночи?",
    expected: "1600", tools: ["search_guide", "calculate_cost"], source: "tent",
  },
  {
    question: "Есть ли в лагере Wi-Fi?",
    expected: "Нет данных", tools: ["search_guide"],
  },
];

type Source = { id: string; title: string; text: string };
type Hit = Source & { score: number };
type Search = (query: string) => Promise<Hit[]>;

// Каждая короткая памятка уже помещается в один фрагмент (chunk).
const documents: Source[] = [
  { id: "cabin", title: "Проживание в домике",
    text: "Домик в лагере «Север» стоит 3200 рублей за ночь. В цену включён завтрак на двоих." },
  { id: "tent", title: "Место для палатки",
    text: "Место для своей палатки стоит 800 рублей за ночь. Питание оплачивается отдельно." },
  { id: "transfer", title: "Трансфер до лагеря",
    text: "Бесплатный автобус отправляется от вокзала Приозёрска ежедневно в 09:30 и 17:00. В пути 40 минут." },
  { id: "arrival", title: "Заезд и выезд",
    text: "Заселение с 14:00, выезд до 12:00. Рюкзаки до заселения можно оставить у администратора." },
  { id: "rental", title: "Прокат снаряжения",
    text: "В пункте проката можно взять спальник за 350 рублей в сутки. Пункт открыт с 08:00 до 20:00." },
  { id: "trail", title: "Маршрут к водопаду",
    text: "Тропа к водопаду начинается у синего указателя. Длина маршрута туда и обратно — 6 км." },
];

// Вектор отмечает наличие групп слов.
// Последний признак не даёт получить нулевой вектор для незнакомого текста.
const terms = [
  /домик|домк|коттедж|дом[ае]?\s/, /палат|кемпинг/, /трансфер|автобус|вокзал|доехать/,
  /заезд|выезд|засел|высел/, /спальник|прокат|снаряжен/, /водопад|троп|маршрут/,
  /завтрак/, /приоз[ёе]рск/,
];

function encode(text: string) {
  return [...terms.map(term => Number(term.test(text.toLowerCase()))), 0.01];
}

// Для самостоятельного запуска держим таблицу pgvector в памяти процесса.
async function buildStore() {
  const db = new PGlite({ extensions: { vector } });
  await db.query("CREATE EXTENSION IF NOT EXISTS vector");
  await db.query("CREATE TEMP TABLE notes (id text, title text, body text, embedding vector)");
  for (const { id, title, text } of documents) {
    const embedding = JSON.stringify(encode(title + ". " + text));
    await db.query("INSERT INTO notes VALUES ($1, $2, $3, $4::vector)", [id, title, text, embedding]);
  }
  async function search(question: string) {
    const result = await db.query<Hit>(`
      SELECT id, title, body AS text, 1 - (embedding <=> $1::vector) AS score
      FROM notes ORDER BY embedding <=> $1::vector, id LIMIT 2`, [JSON.stringify(encode(question))]);
    return result.rows;
  }
  return { search, close: () => db.close() };
}

// Первый аргумент — код функции. В описании ниже задаём контракт для модели.
const calculateCost = tool(
  ({ price, nights }) => JSON.stringify({ total: price * nights }),
  {
    name: "calculate_cost",
    description: "Рассчитать стоимость проживания в рублях. Нужны цена за ночь и число ночей.",
    // LangChain проверит оба числа перед вызовом функции.
    schema: z.object({
      price: z.number().int().positive().max(1_000_000).describe("Цена одной ночи в рублях"),
      nights: z.number().int().min(1).max(30).describe("Число ночей от 1 до 30"),
    }),
  },
);

type Step = { kind: "model" | "tool" | "retrieval" | "policy"; name: string; input: string; output: string; ms: number };
type Run = {
  question: string; answer: string; error?: string;
  steps: Step[]; sources: Hit[];
  metrics: { ms: number; models: number; tools: number; tokens: number | null };
};

// 2. Записываем действия агента
// Для каждого вопроса заводим новую историю. Запоминаем вызовы, результаты поиска, время и токены.
async function harness(model: BaseChatModel, question: string, search: Search, maxTurns: number) {
  const start = performance.now();
  const run: Run = {
    question, answer: "", steps: [], sources: [],
    metrics: { ms: 0, models: 0, tools: 0, tokens: 0 },
  };
  const findGuide = tool(async ({ query }) => {
    const hits = await search(query);
    run.sources.push(...hits);
    return JSON.stringify(hits);
  }, {
    name: "search_guide", description: "Поиск фактов и цен в памятках лагеря «Север».",
    schema: z.object({ query: z.string().trim().min(1).max(500) }),
  });
  const tools: StructuredToolInterface[] = [findGuide, calculateCost];
  const planner = model.bindTools!(tools);
  const messages: BaseMessage[] = [
    new SystemMessage(
      "Ты гид лагеря «Север». Факты бери из search_guide, указывай источник [id]. " +
      "Если цены нет в вопросе, сначала найди её. Итог считай через calculate_cost. " +
      "Если гость уже назвал цену, считай без поиска. Если в найденных памятках нет ответа, " +
      "не повторяй поиск и скажи «Нет данных». Не выдумывай факты.",
    ),
    new HumanMessage(question),
  ];

  try {
    for (let turn = 0; turn < maxTurns; turn++) {
      const before = performance.now();
      const reply = await planner.invoke(messages);
      const calls = reply.tool_calls ?? [];
      run.metrics.models++;
      const tokens = reply.usage_metadata?.total_tokens;
      run.metrics.tokens = tokens == null || run.metrics.tokens == null ? null : run.metrics.tokens + tokens;
      run.steps.push({
        kind: "model", name: "Модель", input: messages.at(-1)!.text,
        output: calls.length ? JSON.stringify(calls) : reply.text, ms: performance.now() - before,
      });
      if (!calls.length) {
        run.answer = reply.text;
        break;
      }
      // Считаем только выполненные действия. Последний запрос к модели оставлен для ответа.
      if (turn + 1 === maxTurns) {
        run.error = "Исчерпан лимит обращений к модели.";
        break;
      }
      const [call] = calls;
      const selected = tools.find(t => t.name === call.name);
      if (!selected || !call.id || calls.length !== 1) throw new Error("Неизвестный вызов");
      const actionStart = performance.now();
      const output = await selected.invoke(call.args);
      run.metrics.tools++;
      run.steps.push({
        kind: "tool", name: call.name, input: JSON.stringify(call.args),
        output, ms: performance.now() - actionStart,
      });
      messages.push(reply, new ToolMessage({ tool_call_id: call.id, name: call.name, content: output }));
    }
  } catch (error) {
    // Учитываем и неудачные запуски. Для сбоя API достаточно показать код ответа.
    const status = (error as { status?: number })?.status;
    run.error = typeof status === "number" ? `Cloud.ru · HTTP ${status}` : "Ошибка при выполнении задачи";
  }
  run.metrics.ms = Math.round(performance.now() - start);
  return run;
}

// 3. Проверяем ответ и путь
// Сравниваем факт и порядок инструментов с эталоном. Если задан источник, ищем его в первой паре документов.
export function grade(example: Example, run: Run) {
  const tools = run.steps.filter(s => s.kind === "tool").map(s => s.name);
  // Пробелы в суммах допустимы. Границы числа отличают 9 600 от 19 600.
  const normalized = run.answer.toLowerCase().replace(/(\d)\s+(?=\d)/g, "$1");
  const expected = example.expected.toLowerCase();

  const answer = /^\d/.test(expected)
    ? new RegExp(`(?<!\\d)${expected}(?!\\d)`).test(normalized)
    : normalized.includes(expected);
  // Даже при правильном ответе проверяем порядок вызовов и наличие нужной памятки.
  const trajectory = tools.join(",") === example.tools.join(",");
  const hit = example.source
    ? run.sources.slice(0, 2).some(doc => doc.id === example.source)
    : null;

  const pass = !run.error && answer && trajectory && hit !== false;
  return { example, run, answer, trajectory, hit, pass };
}

export type Row = ReturnType<typeof grade>;

// #region Подробный пример
// 4. Определяем метрики
// Считаем долю верных ответов и траекторий, Hit@2 и p95. На пяти задачах p95 равен максимальному времени.
export function summarize(rows: Row[]) {
  const timed = rows.map(r => r.run.metrics.ms).sort((a, b) => a - b);
  // В знаменатель Hit@2 входят только задачи, для которых указан документ.
  const retrieval = rows.filter(r => r.hit !== null);
  const percent = (n: number, total: number) => Math.round(100 * n / total);
  return {
    passed: rows.filter(r => r.pass).length,
    total: rows.length,
    answers: percent(rows.filter(r => r.answer).length, rows.length),
    trajectories: percent(rows.filter(r => r.trajectory).length, rows.length),
    hitAt2: retrieval.length ? percent(retrieval.filter(r => r.hit).length, retrieval.length) : null,
    // Для пяти задач ближайший ранг p95 совпадает с самым долгим запуском.
    p95: timed[Math.ceil(0.95 * timed.length) - 1],
  };
}

export type Report = { rows: Row[]; summary: ReturnType<typeof summarize> };

export async function evaluate(
  runHarness: (input: string) => Promise<Run>,
  progress?: (report: Report) => void,
): Promise<Report> {
  const rows: Row[] = [];
  for (const example of cases) {
    const run = await runHarness(example.question);
    rows.push(grade(example, run));
    progress?.({ rows: [...rows], summary: summarize(rows) });
  }
  return { summary: summarize(rows), rows };
}
// #endregion

// #region Демо без ключа и повтор запроса
// При временном лимите Cloud.ru (HTTP 429) LangChain повторит запрос с паузой.
// Ошибку авторизации или исчерпанную квоту сразу передаём вызывающему коду.
function retryRateLimit(error: Error) {
  const rate = classifyRateLimitError(error);
  if (!rate || rate.action === "stop" || rate.reason === "retry_after_too_large") throw error;
  if (rate.retryAfterMs) Object.assign(error, { retryAfterMs: rate.retryAfterMs });
}

function request(name: string, args: Record<string, unknown>) {
  return new AIMessage({
    content: "",
    tool_calls: [{ type: "tool_call", id: crypto.randomUUID(), name, args }],
  });
}

function reply(messages: BaseMessage[]) {
  const question = messages.find(m => m.type === "human")!.text;
  const q = question.toLowerCase();
  const search = messages.find(m => m.type === "tool" && m.name === "search_guide");
  const hits: Hit[] = search ? JSON.parse(search.text) : [];
  const first = hits[0];
  const note = first ? `[${first.id}] ${first.text}` : undefined;
  const nights = Number(q.match(/(\d+)\s*ноч/)?.[1]);
  const rate = (text: string) => Number(text.match(/(\d+)\s*(?:₽|руб|р\.)/)?.[1]);
  const price = rate(q) || rate(note ?? "");
  const cost = messages.find(m => m.type === "tool" && m.name === "calculate_cost");
  if (cost) {
    const { error, total } = JSON.parse(cost.text);
    if (error) return new AIMessage(error);
    return new AIMessage(`Стоимость проживания — ${total} ₽ (${price} ₽ × ${nights}).` +
      (first ? ` [${first.id}]` : ""));
  }
  if (!search && !(nights && price)) {
    return request("search_guide", { query: question });
  }
  if (note && !terms.some(t => t.test(q) && t.test(note.toLowerCase()))) {
    return new AIMessage("Нет данных в памятках лагеря.");
  }
  if (nights && price) {
    return request("calculate_cost", { price, nights });
  }
  return new AIMessage(note ?? "Уточните цену за ночь в рублях и число ночей цифрами.");
}

class DemoModel extends BaseChatModel {
  _llmType() { return "demo"; }
  bindTools() { return this; }

  async _generate(messages: BaseMessage[]) {
    const message = reply(messages);
    return { generations: [{ message, text: message.text }] };
  }
}
// #endregion

// Запуск из терминала. Веб импортирует функции выше и пропускает этот блок.
if (import.meta.main) {
  // Для GigaChat задайте CLOUDRU_API_KEY. Без ключа работает локальное демо.
  if (existsSync(".env")) process.loadEnvFile();
  const apiKey = process.env.CLOUDRU_API_KEY;
  const model = apiKey ? new ChatOpenAI({
    apiKey,
    configuration: { baseURL: "https://foundation-models.api.cloud.ru/v1" },
    model: process.env.CLOUDRU_MODEL || "GigaChat/GigaChat-4-708B-A41",
    temperature: 0.5, maxTokens: 2500, useResponsesApi: false,
    maxRetries: 4, onFailedAttempt: retryRateLimit,
  }) : new DemoModel({});
  console.log(apiKey ? "GigaChat · Cloud.ru" : "Демо без ключа");

  const maxTurns = Number(process.argv[2] ?? 4);
  if (![2, 3, 4].includes(maxTurns)) throw new Error("Выберите лимит 2, 3 или 4.");
  const store = await buildStore();
  try {
    // 5. Запускаем все задачи
    // Передаём в evaluate функцию запуска агента. Меняйте только лимит вызовов, чтобы сравнить результаты.
    const report = await evaluate(async question => {
      const run = await harness(model, question, store.search, maxTurns);
      console.log(question, run.steps.map(s => s.name).join(" → "), run.error || run.answer);
      return run;
    });

    // 6. Читаем отчёт
    // В демо при лимите 2 вместо 4 результат падает с 5/5 до 3/5. Посмотрите, какая проверка выявила ошибку.
    console.table(report.rows.map(({ run, answer, trajectory, hit, pass }) => ({
      вопрос: run.question, ответ: answer, путь: trajectory, источник: hit, зачёт: pass,
      мс: run.metrics.ms, токены: run.metrics.tokens,
    })));
    console.log("Итог", report.summary);
    if (report.summary.passed < report.summary.total) process.exitCode = 1;
  } finally {
    await store.close();
  }
}
