// Запрос гостя — «Нужен домик на 3 ночи для 2 гостей. Есть места? Что с погодой завтра?»
// Пример ответа — Домик свободен. Три ночи стоят 9 600 ₽. Завтра дождь, +16 °C.

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install @langchain/openai@1.9.0 langchain@1.6.13 @langchain/core@1.5.6 @langchain/mcp-adapters@2.0.3 @modelcontextprotocol/server@2.6.0 zod@4.6.7
// node 14-subagents.ts

import { existsSync } from "node:fs";
import { ChatOpenAI } from "@langchain/openai";
import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { AIMessage, createAgent, HumanMessage, SystemMessage, type BaseMessage } from "langchain";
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

// 1. Готовим функции лагеря
// Один сервер отвечает за проверку размещения и прогноз погоды. У каждой операции своя схема.
function startServer() {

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

// #region Подробный пример
export async function delegate(
  model: BaseChatModel, question: string, tools: StructuredToolInterface[], config?: RunnableConfig,
) {
  // 2. Описываем работу специалиста
  // Каждый агент получает свой инструмент и отдельную историю. Оба увидят вопрос гостя.
  async function specialist(role: string, tool: string) {
    const agent = createAgent({
      model, tools: tools.filter(t => t.name === tool),
      systemPrompt: `Твоя задача — ${role}. Обязательно вызови ${tool} и кратко сообщи ` +
        "результат по своей задаче, сохрани все числа. Остальные вопросы пропусти.",
    });
    const result = await agent.invoke(
      { messages: [new HumanMessage(question)] },
      { ...config, recursionLimit: 8, tags: [role] },
    );
    return result.messages.at(-1)!.text;
  }

  // 3. Поручаем проверку жилья
  // Первый агент узнаёт цену и наличие мест. Вызываем агентов по очереди из-за лимитов API.
  const stay = await specialist("Размещение", "check_availability");

  // 4. Отдельно узнаём погоду
  // Второй агент запрашивает прогноз. Расчёты первого агента остаются в его истории.
  const weather = await specialist("Погода", "get_weather");
  if (import.meta.main) console.log("Отчёты", { stay, weather });

  // 5. Объединяем отчёты
  // Координатор получает исходный вопрос и два отчёта. Дополнительных инструментов у него нет.
  const result = await model.invoke([
    new SystemMessage("Объедини отчёты специалистов в короткий ответ гостю на русском. " +
      "Укажи наличие мест, цену и прогноз. Используй только сведения из отчётов."),
    new HumanMessage(`${question}\nРазмещение: ${stay}\nПогода: ${weather}`),
  ], { ...config, tags: ["Координатор"] });
  return result.text;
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
  const system = messages[0].text;
  const question = messages.find(m => m.type === "human")!.text;
  const q = question.toLowerCase();
  const result = messages.find(m => m.type === "tool");
  if (result) {
    const data = JSON.parse(result.text);
    return new AIMessage(data.forecast ? "Завтра " + data.forecast + ", +" + data.temperatureC + " °C." :
      data.available ? "Есть места. Стоимость — " + data.total + " ₽." : "Не хватает мест.");
  }
  if (system.includes("отчёты специалистов")) {
    return new AIMessage(question.split("\n").slice(1).join("\n"));
  }
  if (system.includes("задача — Погода") || (!system.includes("задача — Размещение") && /погод|прогноз/.test(q))) {
    return request("get_weather", {});
  }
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
  const question = process.argv[2] ?? "Нужен домик на 3 ночи для 2 гостей. Есть места? Что с погодой завтра?";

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
    const tools = await client.listTools();
    console.log("Задача", question);

    // 6. Запускаем всю команду
    // Передаём в delegate вопрос и каталог инструментов. Проверяем, что в ответе есть и цена, и погода.
    const answer = await delegate(model, question, tools);
    console.log("Координатор", answer);
  } finally {
    await client.close();
  }
}
