// Запрос гостя — «Ночь стоит 2400 ₽. Сколько стоят 3 ночи?»
// Пример ответа — Три ночи по 2 400 ₽ обойдутся в 7 200 ₽.

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install @langchain/openai@1.9.0 langchain@1.6.13 zod@4.6.7 @langchain/core@1.5.6
// node 05-agent.ts

import { existsSync } from "node:fs";
import { ChatOpenAI } from "@langchain/openai";
import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { AIMessage, createAgent, createMiddleware, HumanMessage, tool, ToolMessage, type BaseMessage } from "langchain";
import { z } from "zod/v3";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { RunnableConfig } from "@langchain/core/runnables";

// #region Подробный пример
// 1. Готовим калькулятор
// Задаём имя, схему аргументов и сам расчёт. Модель передаст цену и число ночей.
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

// 2. Проверяем аргументы
// Перед расчётом сверяем числа со схемой. При ошибке возвращаем модели подсказку.
const validateCost = createMiddleware({
  name: "validate_cost",
  async wrapToolCall(request, next) {
    const call = request.toolCall;
    if (call.name === calculateCost.name && calculateCost.schema.safeParse(call.args).success) {
      return next(request);
    }
    return new ToolMessage({
      name: call.name, tool_call_id: call.id!, status: "error",
      content: JSON.stringify({ error: "Уточните число ночей от 1 до 30 и цену от 1 до 1 000 000 ₽." }),
    });
  },
});

export async function askGuide(model: BaseChatModel, question: string, config?: RunnableConfig) {
  // 3. Даём агенту калькулятор
  // Модель читает вопрос гостя. Если нужно посчитать сумму, у неё есть функция calculateCost.
  const agent = createAgent({
    model,
    tools: [calculateCost],
    middleware: [validateCost],
    systemPrompt: "Ты гид лагеря «Север». Используй calculate_cost для расчётов. " +
      "Если цены или числа ночей нет, задай уточняющий вопрос.",
  });

  // 4. Задаём вопрос
  // LangChain передаёт числа калькулятору, затем показывает модели результат.
  const messages = [new HumanMessage(question)];
  const result = await agent.invoke({ messages }, { ...config, recursionLimit: 8 });
  const lastMessage = result.messages.at(-1);
  if (!lastMessage) throw new Error("Агент не вернул ответ.");
  if (import.meta.main && process.argv.includes("--steps")) printSteps(result.messages);
  return lastMessage.text;
}

// Флаг --steps показывает, откуда взялась сумма в ответе.
function printSteps(messages: BaseMessage[]) {
  for (const message of messages) {
    if (message instanceof HumanMessage) console.log("Гость:", message.text);
    if (message instanceof AIMessage) {
      for (const call of message.tool_calls ?? []) console.log("Модель просит вызвать", call.name, call.args);
    }
    if (message instanceof ToolMessage) console.log("Калькулятор вернул", message.text);
  }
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
  // Числа извлекаем по простым шаблонам. Считает инструмент в обоих режимах.
  const q = messages.find(m => m.type === "human")!.text.toLowerCase();
  const price = Number(q.match(/(\d+)\s*(?:₽|руб)/)?.[1]);
  const nights = Number(q.match(/(\d+)\s*ноч/)?.[1]);
  const result = messages.find(m => m.type === "tool");
  if (result) {
    const data = JSON.parse(result.text);
    return new AIMessage(data.error ?? "Стоимость проживания — " + data.total + " ₽.");
  }
  if (!price || !nights) return new AIMessage("Уточните цену за ночь и число ночей.");
  return request("calculate_cost", { price, nights });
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
  const question = process.argv.slice(2).find(arg => arg !== "--steps") ?? "Ночь стоит 2400 ₽. Сколько стоят 3 ночи?";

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

  // 5. Читаем ответ гостю
  // Последнее сообщение содержит ответ. Для разбора всей переписки добавьте --steps.
  const answer = await askGuide(model, question);
  console.log("Ответ", answer);
}
