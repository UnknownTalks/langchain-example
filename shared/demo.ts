import type { Chat, Message } from "gigachat/interfaces";
import { terms } from "../examples/06-rag/index.ts";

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
