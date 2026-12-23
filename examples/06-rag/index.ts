// Запрос гостя — «Во сколько отправляется автобус до лагеря?»
// Пример ответа — Автобус от вокзала Приозёрска отправляется каждый день в 09:30 и 17:00. [transfer]

// Запуск скачанного урока в пустой папке с Node.js 22.18+
// npm install gigachat@0.0.21 @electric-sql/pglite@0.6.4 @electric-sql/pglite-pgvector@0.2.0 pg@8.23.1
// node 06-rag.ts

import GigaChat from "gigachat";
import type { Chat, Message, Function as ChatFunction } from "gigachat/interfaces";
import { readFileSync } from "node:fs";
import { Agent } from "node:https";
import { rootCertificates } from "node:tls";
import { existsSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { Client } from "pg";

type EmbeddingsInterface = {
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
};

type Source = { id: string; title: string; text: string };
type Hit = Source & { score: number };
type Search = (query: string) => Promise<Hit[]>;

// 1. Собираем справочник
// Каждая памятка — отдельный фрагмент. По его id гость сможет проверить источник.
export const documents: Source[] = [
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
export const terms = [
  /домик|домк|коттедж|дом[ае]?\s/, /палат|кемпинг/, /трансфер|автобус|вокзал|доехать/,
  /заезд|выезд|засел|высел/, /спальник|прокат|снаряжен/, /водопад|троп|маршрут/,
  /завтрак/, /приоз[ёе]рск/,
];

function encode(text: string) {
  return [...terms.map(term => Number(term.test(text.toLowerCase()))), 0.01];
}

// 2. Определяем вектор текста
// В этом примере признаки отмечают группы слов. Для вопроса и памяток используем одну функцию.
export const localEmbeddings: EmbeddingsInterface = {
  embedDocuments: async texts => texts.map(encode),
  embedQuery: async text => encode(text),
};

async function connect(url?: string) {
  if (url) {
    const db = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
    await db.connect();
    return {
      query: (sql: string, params?: unknown[]) => db.query<Hit>(sql, params),
      close: () => db.end(),
    };
  }
  const db = new PGlite({ extensions: { vector } });
  return {
    query: (sql: string, params?: unknown[]) => db.query<Hit>(sql, params),
    close: () => db.close(),
  };
}

// 3. Готовим таблицу pgvector
// Создаём временную таблицу и сохраняем для каждой памятки текст и вектор.
export async function buildStore(embeddings: EmbeddingsInterface, url?: string) {
  const db = await connect(url);
  try {
    await db.query("CREATE EXTENSION IF NOT EXISTS vector");
    // У каждой сессии своя таблица. Размерность задаёт выбранная модель.
    await db.query(`CREATE TEMP TABLE camp_docs (
      id text PRIMARY KEY, title text, text text, embedding vector
    )`);

    // Один документ даёт одну строку таблицы и один вектор для сравнения.
    const texts = documents.map(doc => doc.title + ". " + doc.text);
    const vectors = await embeddings.embedDocuments(texts);
    for (const [i, doc] of documents.entries()) {
      await db.query("INSERT INTO camp_docs VALUES ($1, $2, $3, $4::vector)",
        [doc.id, doc.title, doc.text, JSON.stringify(vectors[i])]);
    }

    // 4. Находим два ближайших текста
    // Сортируем по косинусному расстоянию. Оператор <=> сравнивает векторы в SQL.
    async function search(query: string) {
      // Используем тот же способ представления текста, что и при загрузке документов.
      const vector = await embeddings.embedQuery(query);
      // <=> даёт косинусное расстояние. Чем оно меньше, тем ближе текст.
      const result = await db.query(`
        SELECT id, title, text, 1 - (embedding <=> $1::vector) AS score
        FROM camp_docs
        ORDER BY embedding <=> $1::vector, id
        LIMIT 2`, [JSON.stringify(vector)]);
      return result.rows;
    }

    return { search, close: db.close };
  } catch (error) {
    await db.close();
    throw error;
  }
}

// 5. Добавляем памятки к вопросу
// Передаём модели найденные фрагменты с метками источников. Просим сообщить, если данных мало.
export async function rag(model: Model, question: string, search: Search) {
  const hits = await search(question);
  const context = hits.map(doc => `[${doc.id}] ${doc.text}`).join("\n");
  if (import.meta.main) console.log("Передаём модели\n" + context);

  const answer = await model.chat({ messages: [
    { role: "system", content: "Отвечай только по памяткам лагеря «Север». Укажи источник в [скобках]. " +
      "Если ответа нет, скажи «Нет данных».\nПамятки:\n" + context },
    { role: "user", content: question },
  ] });
  return answer.choices[0].message.content ?? "";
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

// Запуск из терминала. Веб импортирует функции выше и пропускает этот блок.
if (import.meta.main) {
  const question = process.argv[2] ?? "Во сколько отправляется автобус до лагеря?";

  const model = connectModel();

  // Загружаем шесть памяток в pgvector. Без DATABASE_URL база работает в памяти.
  const store = await buildStore(localEmbeddings, process.env.DATABASE_URL);
  try {
    console.log("Вопрос", question);

    // 6. Запускаем поиск и проверяем ответ
    // Сверьте время автобуса с памяткой [transfer]. Затем попробуйте вопрос про Wi-Fi.
    const answer = await rag(model, question, store.search);
    console.log("Ответ", answer);
  } finally {
    await store.close();
  }
}
