// Запрос гостя — «Есть ли домик на 3 ночи для 2 гостей и сколько он стоит?»
// Пример ответа — Да, домик свободен. За три ночи вы заплатите 9 600 ₽.

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install @langchain/openai@1.9.0 langchain@1.6.13 @langchain/core@1.5.6 @langchain/mcp-adapters@2.0.3 @modelcontextprotocol/server@2.6.0 zod@4.6.7
// node 08-mcp.ts

import { existsSync } from "node:fs";
import { ChatOpenAI } from "@langchain/openai";
import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { AIMessage, createAgent, HumanMessage, type BaseMessage } from "langchain";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { RunnableConfig } from "@langchain/core/runnables";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { MCPAdapter } from "@langchain/mcp-adapters";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

export const stay = z.object({
  place: z.enum(["домик", "палатка"]),
  nights: z.number().int().min(1).max(30),
  guests: z.number().int().min(1).max(12),
}).strict();

export type Stay = z.infer<typeof stay>;

const rates = {
  домик:   { price: 3200, capacity: 4 },
  палатка: { price: 800,  capacity: 2 },
};

function quote({ place, nights, guests }: Stay) {
  const { price, capacity } = rates[place];
  return { available: guests <= capacity, capacity, total: nights * price };
}

// 1. Описываем инструменты сервера
// Регистрируем четыре операции лагеря. У каждой есть имя, схема входных данных и обработчик.
function startServer() {
  const bookings = new Map<string, Stay>();
  const json = (data: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  });

  serveStdio(() => {
    const server = new McpServer({ name: "camp", version: "1.0.0" });
    server.registerTool("check_availability", {
      description: "Проверить размещение по вместимости и получить полную стоимость в рублях.",
      inputSchema: stay,
    }, async args => json(quote(args)));

    server.registerTool("get_weather", {
      description: "Получить учебный прогноз погоды в лагере на завтра.",
      inputSchema: z.object({}),
    }, async () => json({ temperatureC: 16, forecast: "дождь" }));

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

    server.registerTool("cancel_booking", {
      description: "Отменить учебную бронь по её идентификатору.",
      inputSchema: z.object({ id: z.uuid() }),
    }, async ({ id }) => json({ cancelled: bookings.delete(id) }));
    return server;
  });
}

// 2. Подключаем MCP-клиент
// Клиент запустит этот же файл с флагом --server. Два процесса общаются через stdio.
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

// #region Подробный пример
// 3. Ограничиваем доступ агента
// Из каталога передаём агенту только проверку размещения и прогноз погоды.
export const readTools = ["check_availability", "get_weather"];

export async function mcp(
  model: BaseChatModel, question: string, tools: StructuredToolInterface[], config?: RunnableConfig,
) {
  // Сервер умеет создавать брони. В этом уроке модель может только читать данные.
  const agent = createAgent({
    model, tools: tools.filter(t => readTools.includes(t.name)),
    systemPrompt: "Всегда проверяй сведения через инструменты. Для размещения вызови " +
      "check_availability (place, nights, guests), для погоды get_weather. " +
      "Ответь по-русски кратко, укажи доступность и итоговую стоимость для размещения.",
  });

  // createAgent передаст аргументы серверу и вернёт модели сообщение с результатом.
  const result = await agent.invoke(
    { messages: [new HumanMessage(question)] }, { ...config, recursionLimit: 8 },
  );
  return result.messages.at(-1)!.text;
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
  const result = messages.find(m => m.type === "tool");
  if (result) {
    const data = JSON.parse(result.text);
    return new AIMessage(data.forecast ? "Завтра " + data.forecast + ", +" + data.temperatureC + " °C." :
      data.available ? "Есть места. Стоимость — " + data.total + " ₽." : "Не хватает мест.");
  }
  if (/погод|прогноз/.test(q)) return request("get_weather", {});
  const stay = {
    place: /домик/.test(q) ? "домик" : /палат/.test(q) ? "палатка" : null,
    nights: Number(q.match(/(\d+)\s*ноч/)?.[1]) || null,
    guests: Number(q.match(/(\d+)\s*гост/)?.[1]) || null,
  };
  if (Object.values(stay).includes(null)) return new AIMessage("Уточните размещение, число ночей и гостей.");
  return request("check_availability", stay);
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

// Запуск. Сервер общается через stdio, а клиент читает ключ и вызывает модель.
if (import.meta.main && process.argv[2] === "--server") {
  startServer();
} else if (import.meta.main) {
  const question = process.argv[2] ?? "Есть ли домик на 3 ночи для 2 гостей и сколько он стоит?";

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

  const client = connectCamp();
  try {
    // 4. Запрашиваем каталог
    // Вызов listTools получает от сервера описания и схемы всех четырёх инструментов.
    const tools = await client.listTools();
    console.log("На сервере", tools.map(t => t.name));
    console.log("Доступны агенту", readTools);
    console.log("Вопрос", question);

    // 5. Задаём вопрос агенту
    // Агент выберет доступную функцию. MCP доставит аргументы серверу и вернёт результат.
    const answer = await mcp(model, question, tools);
    console.log("Ответ", answer);
  } finally {
    await client.close(); // Иначе процесс сервера остался бы ждать следующий запрос.
  }
}
