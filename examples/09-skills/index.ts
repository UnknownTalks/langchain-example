// Запрос гостя — «Как вернуть деньги за бронь, если до заезда 4 дня?»
// Пример ответа — За четыре дня до заезда вернётся 100% оплаты. Обратитесь к администратору.

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install @langchain/openai@1.9.0 langchain@1.6.13 @langchain/core@1.5.6 zod@4.6.7
// node 09-skills.ts

import { existsSync } from "node:fs";
import { ChatOpenAI } from "@langchain/openai";
import { classifyRateLimitError } from "@langchain/core/utils/async_caller";
import { AIMessage, createAgent, HumanMessage, tool, type BaseMessage } from "langchain";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { RunnableConfig } from "@langchain/core/runnables";
import { z } from "zod/v3";

// #region Подробный пример
// 1. Готовим две инструкции
// У каждого навыка есть имя, короткое описание и правила для конкретной задачи.
const documents = [
  `---
name: refund
description: Рассчитай долю возврата за отмену брони лагеря по числу дней до заезда.
---

Назови долю возврата по учебным правилам лагеря «Север».

- За 3 полных дня и более вернётся 100% оплаты.
- Позже вернётся 50% оплаты.

Если срок неизвестен, спроси, сколько полных дней осталось до заезда.
Уточни, что заявка на возврат оформляется у администратора.`,
  `---
name: packing
description: Составь список снаряжения для похода по погоде, указанной гостем.
---

Собери короткий список по памятке лагеря «Север».

- При дожде возьми дождевик, гермомешок и запасные носки.
- В жару возьми кепку, воду и солнцезащитный крем.

Если погода неизвестна, уточни прогноз. Напомни, что фонарик выдаёт гид.`,
];

// Поддерживаем два однострочных поля. Полный текст попадёт в чат только по запросу.
function discover() {
  return documents.map(text => {
    const header = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(text);
    if (!header) throw new Error("Проверьте заголовок навыка");
    return { name: header[1], description: header[2], body: text.slice(header[0].length).trim() };
  });
}

export async function useSkill(model: BaseChatModel, question: string, config?: RunnableConfig) {
  // 2. Составляем каталог
  // В первое сообщение берём только имена и описания. Этого достаточно, чтобы выбрать навык.
  const skills = discover();
  const catalog = skills.map(({ name, description }) => ({ name, description }));

  if (import.meta.main) console.table(catalog);

  // 3. Добавляем инструмент загрузки
  // Ищем полную инструкцию по имени только в нашем каталоге.
  function loadSkill(name: string) {
    const skill = skills.find(item => item.name === name);
    if (!skill) return "Нет такого навыка.";
    return skill.body;
  }

  const load = tool(async ({ name }) => {
    if (import.meta.main) console.log("Запрошен навык", name);
    return loadSkill(name);
  }, {
    name: "load_skill", description: "Получить полную инструкцию по имени навыка.",
    schema: z.object({ name: z.string() }),
  });

  // 4. Собираем агента
  // Даём модели каталог и инструмент. Полные правила появятся в диалоге после вызова load_skill.
  const agent = createAgent({
    model, tools: [load],
    systemPrompt: "Выбери подходящий навык и обязательно вызови load_skill один раз. " +
      "Примени полученную инструкцию и дай короткий ответ гостю на русском. " +
      "Если ничего не подходит, скажи об этом. Каталог " + JSON.stringify(catalog),
  });
  // Агент запрашивает инструкцию через load_skill и использует её во втором вызове.
  const result = await agent.invoke(
    { messages: [new HumanMessage(question)] }, { ...config, recursionLimit: 8 },
  );
  return { answer: result.messages.at(-1)!.text, catalog };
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
  const q = messages.find(m => m.type === "human")!.text.toLowerCase();
  const result = messages.find(m => m.type === "tool");
  if (result) {
    if (result.text.includes("100%")) {
      const days = Number(q.match(/(\d+)\s*д/)?.[1]);
      if (!days) return new AIMessage("Сколько дней осталось до заезда?");
      return new AIMessage("Вернётся " + (days >= 3 ? 100 : 50) + "% оплаты. Обратитесь к администратору.");
    }
    return new AIMessage("Возьмите дождевик, гермомешок и запасные носки. Фонарик выдаёт гид.");
  }
  if (/возврат|вернуть|отмен/.test(q)) return request("load_skill", { name: "refund" });
  if (/погод|дожд|поход/.test(q)) return request("load_skill", { name: "packing" });
  return new AIMessage("Подходящего навыка нет.");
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
  const question = process.argv[2] ?? "Как вернуть деньги за бронь, если до заезда 4 дня?";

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

  console.log("Вопрос", question);

  // 5. Проверяем выбор навыка
  // Задайте вопрос о возврате, затем о походе в дождь. Сравните выбранные инструкции и ответы.
  const result = await useSkill(model, question);
  console.log("Ответ по инструкции", result.answer);
}
