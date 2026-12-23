// Запрос гостя — «Нужен домик на 3 ночи для 2 гостей.»
// Пример ответа — Домик на три ночи для двух гостей обойдётся в 9 600 ₽. Подтвердите создание учебной брони.

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install gigachat@0.0.21 zod@4.6.7 @modelcontextprotocol/client@2.6.0 @modelcontextprotocol/server@2.6.0
// node 12-approval.ts

import GigaChat from "gigachat";
import type { Chat, Message, Function as ChatFunction } from "gigachat/interfaces";
import { readFileSync } from "node:fs";
import { Agent } from "node:https";
import { rootCertificates } from "node:tls";
import { existsSync } from "node:fs";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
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

export async function extract(model: Model, question: string): Promise<Stay> {
  // Указываем формат JSON и просим вернуть null, если гость пропустил поле.
  const reply = await model.chat({ messages: [
    { role: "system", content: 'Извлеки параметры проживания. Верни только JSON с полями ' +
      'place ("домик" или "палатка"), nights (число ночей), guests (число гостей). ' +
      'Если значения нет, используй null. Сохрани реальные числа из запроса.' },
    { role: "user", content: question },
  ] });

  // Снимаем возможное оформление Markdown. Даже корректный JSON может содержать 35 ночей.
  const text = reply.choices[0].message.content ?? "";
  let data: unknown;
  try {
    data = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
  } catch {
    throw new LessonError("В ответе нет корректного JSON. Повторите запрос.");
  }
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
  const client = new Client({ name: "guide", version: "1.0.0" });
  let ready: Promise<void> | undefined;
  async function listTools(): Promise<Tool[]> {
    ready ??= client.connect(new StdioClientTransport({
      command: process.execPath, args: [import.meta.filename, "--server"], env: {}, stderr: "pipe",
    }));
    await ready;
    const { tools } = await client.listTools();
    return tools.map(({ name, description, inputSchema }) => ({
      name, description: description ?? "", parameters: inputSchema as ChatFunction["parameters"],
      async run(args) {
        const result = await client.callTool({ name, arguments: args });
        const first = result.content[0];
        if (result.isError || first?.type !== "text") throw new Error("Ошибка инструмента MCP.");
        return first.text;
      },
    }));
  }
  return { listTools, close: () => client.close() };
}

async function createBooking(stay: Stay) {
  const client = connectCamp();
  try {
    const tools = await client.listTools();
    const create = tools.find(t => t.name === "create_booking")!;
    console.log("Вызов MCP", create.name, stay);
    return await create.run(stay);
  } finally {
    await client.close();
  }
}

// 3. Составляем предложение
// Проверяем вместимость и рассчитываем сумму, чтобы гость мог сверить условия.
export async function propose(model: Model, question: string) {
  // Извлекаем параметры как в уроке 03. Тариф берём из справочника лагеря.
  const stay = await extract(model, question);
  const { available, total } = quote(stay);
  if (!available) throw new LessonError("Недостаточно мест для этой группы.");
  const answer = `Учебная бронь · ${stay.place}\nГостей — ${stay.guests}, ночей — ${stay.nights}. Итого ${total} ₽.\nПодтвердите создание брони.`;
  return { stay, answer };
}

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

// #region Демо без ключа и повтор запроса
// Обновляется командой npm run sync.
// В уроках используем форму запроса и ответа SDK. Для демо достаточно вернуть сообщение.
export type Model = {
  chat(request: Chat): Promise<{ choices: { message: Message }[]; usage?: { total_tokens: number } }>;
};

export type Tool = ChatFunction & {
  description: string;
  run(args: Record<string, unknown>): Promise<string>;
};

export type Observer = {
  model(client: Model, lane?: string): Model;
  tool(action: Tool, lane?: string): Tool;
};

// В Cloud.ru тот же GigaChat принимает формат OpenAI. Сохраняем id для ответа инструмента.
type CloudCall = { id: string; function: { name: string; arguments: string } };

function cloudPayload({ messages, functions }: Chat) {
  return {
    temperature: 0.5, max_tokens: 2500, presence_penalty: 0, top_p: 0.95,
    tools: functions?.map(fn => ({ type: "function", function: fn })),
    messages: messages.map((message, index) => {
      const { role, content, function_call: call } = message;
      if (role === "function") return { role: "tool", content, tool_call_id: messages[index - 1].id };
      if (!call) return { role, content };
      const fn = { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) };
      return { role, content: content || null, tool_calls: [{ id: message.id, type: "function", function: fn }] };
    }),
  };
}

function cloudAnswer(message: Message & { tool_calls?: CloudCall[] }): Message {
  const calls = message.tool_calls ?? [];
  if (!calls.length) return message;
  if (calls.length > 1 || !calls[0].id) throw new Error("Ожидался один вызов с идентификатором.");
  const { id, function: fn } = calls[0];
  const args = JSON.parse(fn.arguments || "{}");
  if (!args || Array.isArray(args) || typeof args !== "object") throw new Error("Ожидались аргументы функции.");
  return { role: "assistant", content: message.content ?? "", id, function_call: { name: fn.name, arguments: args } };
}

// Ошибка SDK может содержать объект HTTP-запроса. Наружу отдаём только код и безопасный текст.
export async function send<T>(request: () => Promise<T>, cloud: boolean): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      const { code, response } = error as { code?: string; response?: { status: number; headers?: Record<string, string> } };
      const status = response?.status;
      const wait = Number(response?.headers?.["retry-after"] ?? 2 ** attempt);
      if (cloud && status === 429 && attempt < 4 && wait >= 0 && wait <= 60) {
        await new Promise(resolve => setTimeout(resolve, wait * 1000));
        continue;
      }
      const provider = cloud ? "Cloud.ru" : "GigaChat API";
      const reason = status ? "HTTP " + status : "проверьте подключение и ключ";
      throw Object.assign(new Error(provider + " · " + reason), { status, code });
    }
  }
}

export function createSDK(env: NodeJS.ProcessEnv) {
  const key = env.CLOUDRU_API_KEY?.trim();
  const cloud = !!key;
  const name = cloud ? env.CLOUDRU_MODEL || "GigaChat/GigaChat-4-708B-A41" : env.GIGACHAT_MODEL || "GigaChat-2";
  const ca = !cloud && env.GIGACHAT_CA_FILE && readFileSync(env.GIGACHAT_CA_FILE, "utf8");
  if (!cloud && env.GIGACHAT_CA_FILE && (!ca || !ca.includes("BEGIN CERTIFICATE"))) {
    throw new Error("Для GIGACHAT_CA_FILE нужен сертификат в формате PEM.");
  }
  // Передаём только ключ выбранного провайдера. У Cloud.ru свой Bearer, у Сбера OAuth.
  const sdk = new GigaChat({
    model: name, timeout: 90, verbose: false, user: undefined, password: undefined,
    baseUrl: cloud ? "https://foundation-models.api.cloud.ru/v1" : env.GIGACHAT_BASE_URL || "https://api.giga.chat/v1",
    credentials: cloud ? undefined : env.GIGACHAT_CREDENTIALS?.trim(),
    accessToken: key || undefined, scope: env.GIGACHAT_SCOPE || "GIGACHAT_API_PERS",
    authUrl: env.GIGACHAT_AUTH_URL || "https://ngw.devices.sberbank.ru:9443/api/v2/oauth",
    profanityCheck: undefined, flags: undefined,
    httpsAgent: ca ? new Agent({ ca: [...rootCertificates, ca] }) : undefined,
  });
  const model: Model = {
    async chat(request) {
      const payload = cloud ? cloudPayload(request) : { temperature: 0.1, max_tokens: 512, ...request };
      const response = await send(() => sdk.chat(payload), cloud);
      const message = response.choices[0].message;
      return { choices: [{ message: cloud ? cloudAnswer(message) : message }], usage: response.usage };
    },
  };
  return { model, name, sdk, cloud };
}

const terms = [
  /домик|домк|коттедж|дом[ае]?\s/, /палат|кемпинг/, /трансфер|автобус|вокзал|доехать/,
  /заезд|выезд|засел|высел/, /спальник|прокат|снаряжен/, /водопад|троп|маршрут/,
  /завтрак/, /приоз[ёе]рск/,
];

// Локальный сценарий повторяет формат сообщения GigaChat, сетевых запросов нет.
function say(content: string): Message {
  return { role: "assistant", content };
}

function request(name: string, args: Record<string, unknown>): Message {
  return { role: "assistant", content: "", function_call: { name, arguments: args } };
}

function reply(messages: Message[], tools: string[]) {
  const system = messages.find(m => m.role === "system")?.content ?? "";
  const question = messages.findLast(m => m.role === "user")!.content!;
  const q = question.toLowerCase();
  const result = messages.find(m => m.role === "function");
  const stay = {
    place: /домик/.test(q) ? "домик" : /палат/.test(q) ? "палатка" : null,
    nights: Number(q.match(/(\d+)\s*ноч/)?.[1]) || null,
    guests: Number(q.match(/(\d+)\s*гост/)?.[1]) || null,
  };
  if (system.includes("Извлеки параметры")) return say(JSON.stringify(stay));
  if (system.includes("историю диалога")) {
    const fact = messages.find(m => m.role === "user" && /меня зовут \p{L}/iu.test(m.content!));
    if (!fact) return say("Подскажите ваше имя и предпочтения.");
    return say(fact.content! === question ? "Запомнил. Спросите меня о выборе." :
      fact.content!.replace(/меня зовут/i, "Вас зовут").replace("я выбрала", "вы выбрали"));
  }
  if (tools.includes("load_skill")) {
    if (result) {
      if (result.content!.includes("100%")) {
        const days = Number(q.match(/(\d+)\s*д/)?.[1]);
        if (!days) return say("Сколько дней осталось до заезда?");
        return say(`Вернётся ${days >= 3 ? 100 : 50}% оплаты. Обратитесь к администратору.`);
      }
      return say("Возьмите дождевик, гермомешок и запасные носки. Фонарик выдаёт гид.");
    }
    if (/возврат|вернуть|отмен/.test(q)) return request("load_skill", { name: "refund" });
    if (/погод|дожд|поход/.test(q)) return request("load_skill", { name: "packing" });
    return say("Подходящего навыка нет.");
  }
  if (tools.includes("check_availability") || tools.includes("get_weather")) {
    if (result) {
      const data = JSON.parse(result.content!);
      return say(data.forecast ? `Завтра ${data.forecast}, +${data.temperatureC} °C.` :
        data.available ? `Есть места. Стоимость — ${data.total} ₽.` : "Не хватает мест.");
    }
    if (!tools.includes("check_availability") || (tools.includes("get_weather") && /погод/.test(q))) {
      return request("get_weather", {});
    }
    if (Object.values(stay).includes(null)) return say("Уточните размещение, число ночей и гостей.");
    return request("check_availability", stay);
  }
  if (system.includes("отчёты специалистов")) return say(question.split("\n").slice(1).join("\n"));
  if (system.endsWith("Памятки:\n")) return say("Нет данных в памятках лагеря.");

  const count = system.match(/Дай ([234]) коротких совета/)?.[1];
  if (count) {
    const tips = /дожд|ливен/.test(q)
      ? ["Наденьте непромокаемую куртку.", "Уберите вещи в гермомешок.",
        "Возьмите запасные носки.", "Накройте рюкзак чехлом."]
      : ["Проверьте прогноз перед выходом.", "Возьмите воду и перекус.",
        "Скачайте карту маршрута для работы без сети.", "Сообщите близким маршрут."];
    return say(tips.slice(0, Number(count)).map((tip, i) => (i + 1) + ". " + tip).join("\n"));
  }

  if (!tools.length && !system.includes("Памятки:")) {
    if (/gigachain|гигачейн/.test(q)) return say(
      "GigaChain — набор инструментов для создания приложений с GigaChat. Например, через SDK гид может передать модели вопрос и описание калькулятора, а программа выполнит расчёт.");
    if (/агент/.test(q)) return say(
      "Агент — это программа, в которой модель выбирает следующий шаг. Например, она может вызвать калькулятор, получить результат и составить ответ.");
    if (/rag|поиск/.test(q)) return say(
      "RAG — это поиск документов перед генерацией ответа. Модель получает подходящие отрывки вместе с вопросом и опирается на них.");
    return say("В демо есть ответы про GigaChain, агента и RAG. Для свободного диалога подключите GigaChat.");
  }

  const search = messages.find(m => m.role === "function" && m.name === "search_guide");
  const hits: { id: string; text: string }[] = search ? JSON.parse(search.content!) : [];
  const first = hits[0];
  const note = first ? `[${first.id}] ${first.text}` : system.split("Памятки:\n")[1]?.split("\n")[0];
  const nights = Number(q.match(/(\d+)\s*ноч/)?.[1]);
  const rate = (text: string) => Number(text.match(/(\d+)\s*(?:₽|руб|р\.)/)?.[1]);
  const price = rate(q) || rate(note ?? "");
  const cost = messages.find(m => m.role === "function" && m.name === "calculate_cost");
  if (cost) {
    const { error, total } = JSON.parse(cost.content!);
    if (error) return say(error);
    return say(`Стоимость проживания — ${total} ₽ (${price} ₽ × ${nights}).` +
      (first ? ` [${first.id}]` : ""));
  }
  if (tools.includes("search_guide") && !search && !(nights && price)) {
    return request("search_guide", { query: question });
  }
  if (note && !terms.some((t: RegExp) => t.test(q) && t.test(note.toLowerCase()))) {
    return say("Нет данных в памятках лагеря.");
  }
  if (nights && price && tools.includes("calculate_cost")) {
    return request("calculate_cost", { price, nights });
  }
  return say(note ?? "Уточните цену за ночь в рублях и число ночей цифрами.");
}

export class DemoModel {
  async chat({ messages, functions }: Chat) {
    const message = reply(messages, functions?.map(fn => fn.name) ?? []);
    return { choices: [{ message }] };
  }
}

function connectModel(): Model {
  if (existsSync(".env")) process.loadEnvFile();
  const env = process.env;
  if (!env.CLOUDRU_API_KEY?.trim() && !env.GIGACHAT_CREDENTIALS?.trim()) {
    console.log("Демо без ключа");
    return new DemoModel();
  }
  const { model, name, cloud } = createSDK(env);
  console.log(name, cloud ? "Cloud.ru" : "GigaChat API");
  return model;
}
// #endregion

// Запуск. Сервер общается через stdio, а клиент читает ключ и вызывает модель.
if (import.meta.main && process.argv[2] === "--server") {
  startServer();
} else if (import.meta.main) {
  const question = process.argv.slice(2).find(arg => !arg.startsWith("--")) ?? "Нужен домик на 3 ночи для 2 гостей.";

  const model = connectModel();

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
