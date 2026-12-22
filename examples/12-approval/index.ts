// Запрос гостя — «Нужен домик на 3 ночи для 2 гостей.»
// Пример ответа — Домик на три ночи для двух гостей обойдётся в 9 600 ₽. Подтвердите создание учебной брони.

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install @langchain/openai@1.9.0 langchain@1.6.13 @langchain/core@1.5.6 zod@4.6.7 @langchain/mcp-adapters@2.0.3 @modelcontextprotocol/server@2.6.0
// node 12-approval.ts

import { existsSync } from "node:fs";
import { ChatOpenAI } from "@langchain/openai";
import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { HumanMessage, SystemMessage } from "langchain";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { RunnableConfig } from "@langchain/core/runnables";
import { JsonOutputParser } from "@langchain/core/output_parsers";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { z } from "zod";
import { MCPAdapter } from "@langchain/mcp-adapters";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

export class LessonError extends Error {}

// 1. Определяем параметры брони
// Берём из сообщения только тип жилья, число ночей и гостей. Тариф хранится в приложении.
export const stay = z.object({
  place: z.enum(["домик", "палатка"]),
  nights: z.number().int().min(1).max(30),
  guests: z.number().int().min(1).max(12),
}).strict();

export type Stay = z.infer<typeof stay>;

export async function extract(model: BaseChatModel, question: string, config?: RunnableConfig): Promise<Stay> {
  // Просим модель превратить русскую фразу в текст JSON.
  const reply = await model.invoke([
    new SystemMessage('Извлеки параметры проживания. Верни только JSON с полями ' +
      'place ("домик" или "палатка"), nights (число ночей), guests (число гостей). ' +
      'Если значения нет, используй null. Сохрани реальные числа из запроса.'),
    new HumanMessage(question),
  ], config);

  // У корректного JSON тоже бывают неверные поля. Проверяем их отдельно.
  const data = await new JsonOutputParser().parse(reply.text).catch(() => null);
  const result = stay.safeParse(data);
  if (!result.success) throw new LessonError(
    "Укажите домик или палатку, от 1 до 30 ночей и от 1 до 12 гостей.");
  return result.data;
}

const rates = {
  домик:   { price: 3200, capacity: 4 },
  палатка: { price: 800,  capacity: 2 },
};

function quote({ place, nights, guests }: Stay) {
  const { price, capacity } = rates[place];
  return { available: guests <= capacity, capacity, total: nights * price };
}

// 2. Готовим запись через MCP
// Локальный сервер создаёт учебную бронь в памяти. Сначала опишем обработчик и клиент.
function startServer() {
  const bookings = new Map<string, Stay>();
  const json = (data: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  });

  serveStdio(() => {
    const server = new McpServer({ name: "camp", version: "1.0.0" });
    server.registerTool("create_booking", {
      description: "Создать учебную бронь в памяти процесса.",
      inputSchema: stay,
    }, async args => {
      const offer = quote(args);
      if (!offer.available) return json({ error: "Недостаточно мест" });
      const id = crypto.randomUUID();
      bookings.set(id, args);
      return json({ id, total: offer.total });
    });
    return server;
  });
}

// Второй экземпляр этого файла работает как сервер. Запросы передаются через stdio.
export function connectCamp() {
  return new MCPAdapter({
    servers: {
      camp: {
        transport: "stdio", command: process.execPath,
        args: [import.meta.filename, "--server"], env: {}, stderr: "pipe",
      },
    },
    prefixToolNameWithServerName: false,
  });
}

async function createBooking(stay: Stay) {
  const client = connectCamp();
  try {
    const tools = await client.listTools();
    const create = tools.find(t => t.name === "create_booking")!;
    console.log("Вызов MCP", create.name, stay);
    return await create.invoke(stay);
  } finally {
    await client.close();
  }
}

// 3. Составляем предложение
// Проверяем вместимость и рассчитываем сумму, чтобы гость мог сверить условия.
export async function propose(model: BaseChatModel, question: string, config?: RunnableConfig) {
  // Извлекаем параметры как в уроке 03. Тариф берём из справочника лагеря.
  const stay = await extract(model, question, config);
  const { available, total } = quote(stay);
  if (!available) throw new LessonError("Недостаточно мест для этой группы.");
  const answer = `Учебная бронь · ${stay.place}\nГостей — ${stay.guests}, ночей — ${stay.nights}. Итого ${total} ₽.\nПодтвердите создание брони.`;
  return { stay, answer };
}

// #region Подробный пример
// В браузере два отдельных HTTP-запроса. Между ними сохраняем предложение.
// Одна заявка на сессию. При повторном запросе старая кнопка теряет силу.
export function approvals<T>() {
  const pending = new Map<string, { id: string; expires: number; data: T }>();
  return {
    save(session: string, data: T) {
      const now = Date.now();
      for (const [key, request] of pending) {
        if (request.expires <= now) pending.delete(key);
      }
      const id = crypto.randomUUID();
      pending.set(session, { id, data, expires: now + 5 * 60_000 });
      return id;
    },
    take(session: string, id: string) {
      const request = pending.get(session);
      if (request?.id !== id) return;
      pending.delete(session); // До первого await, чтобы нельзя было подтвердить дважды.
      if (request.expires > Date.now()) return request.data;
    },
  };
}

export async function decide(stay: Stay, approved: boolean, create: (args: Stay) => Promise<string>) {
  // 4. Ставим проверку перед записью
  // При отказе сразу выходим. При согласии отправляем на сервер сохранённые параметры.
  if (!approved) return "Вы отклонили предложение. Бронь не создана.";
  const result = JSON.parse(await create(stay));
  if (!result.id) throw new LessonError("Не удалось создать учебную бронь.");
  return `Учебная бронь создана на ${result.total} ₽. Номер ${result.id}.`;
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

// Локальная замена модели распознаёт только учебные фразы с числами.
function demo(question: string) {
  const q = question.toLowerCase();
  const stay = {
    place: /домик/.test(q) ? "домик" : /палат/.test(q) ? "палатка" : null,
    nights: Number(q.match(/(\d+)\s*ноч/)?.[1]) || null,
    guests: Number(q.match(/(\d+)\s*гост/)?.[1]) || null,
  };
  return new FakeListChatModel({ responses: [JSON.stringify(stay)] });
}
// #endregion

// Запуск. Сервер общается через stdio, а клиент читает ключ и вызывает модель.
if (import.meta.main && process.argv[2] === "--server") {
  startServer();
} else if (import.meta.main) {
  const question = process.argv.slice(2).find(arg => !arg.startsWith("--")) ?? "Нужен домик на 3 ночи для 2 гостей.";

  // Для GigaChat задайте CLOUDRU_API_KEY. Без ключа работает локальное демо.
  if (existsSync(".env")) process.loadEnvFile();
  const apiKey = process.env.CLOUDRU_API_KEY;
  const model = apiKey ? new ChatOpenAI({
    apiKey,
    configuration: { baseURL: "https://foundation-models.api.cloud.ru/v1" },
    model: process.env.CLOUDRU_MODEL || "GigaChat/GigaChat-4-708B-A41",
    temperature: 0.5, maxTokens: 2500, useResponsesApi: false,
    maxRetries: 4, onFailedAttempt: retryRateLimit,
  }) : demo(question);
  console.log(apiKey ? "GigaChat · Cloud.ru" : "Демо без ключа");

  // 5. Показываем предложение гостю
  // Сначала вызываем propose. До решения человека инструмент создания брони не запускается.
  const proposal = await propose(model, question);
  console.log(proposal.answer);

  // По умолчанию отказываемся. Только явное --approve разрешает учебную запись.
  const approved = process.argv.includes("--approve");

  // 6. Применяем решение
  // Для согласия в терминале нужен флаг --approve. В вебе решение передают кнопки под ответом.
  const answer = await decide(proposal.stay, approved, createBooking);
  console.log(answer);
}
