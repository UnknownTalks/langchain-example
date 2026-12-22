import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import { BaseChatModel, type BindToolsInput } from "@langchain/core/language_models/chat_models";
import { terms } from "../examples/06-rag/index.ts";
import type { Hit } from "./lesson.ts";

function request(name: string, args: Record<string, unknown>) {
  return new AIMessage({
    content: "",
    tool_calls: [{ type: "tool_call", id: crypto.randomUUID(), name, args }],
  });
}

function reply(messages: BaseMessage[], tools: string[]) {
  const system = messages.find(m => m.type === "system")?.text ?? "";
  const question = messages.findLast(m => m.type === "human")!.text;
  const q = question.toLowerCase();
  const result = messages.find(m => m.type === "tool");
  const stay = {
    place: /домик/.test(q) ? "домик" : /палат/.test(q) ? "палатка" : null,
    nights: Number(q.match(/(\d+)\s*ноч/)?.[1]) || null,
    guests: Number(q.match(/(\d+)\s*гост/)?.[1]) || null,
  };
  if (system.includes("Извлеки параметры")) return new AIMessage(JSON.stringify(stay));
  if (system.includes("историю диалога")) {
    const fact = messages.find(m => m.type === "human" && /меня зовут \p{L}/iu.test(m.text));
    if (!fact) return new AIMessage("Подскажите ваше имя и предпочтения.");
    return new AIMessage(fact.text === question ? "Запомнил. Спросите меня о выборе." :
      fact.text.replace(/меня зовут/i, "Вас зовут").replace("я выбрала", "вы выбрали"));
  }
  if (tools.includes("load_skill")) {
    if (result) {
      if (result.text.includes("100%")) {
        const days = Number(q.match(/(\d+)\s*д/)?.[1]);
        if (!days) return new AIMessage("Сколько дней осталось до заезда?");
        return new AIMessage(`Вернётся ${days >= 3 ? 100 : 50}% оплаты. Обратитесь к администратору.`);
      }
      return new AIMessage("Возьмите дождевик, гермомешок и запасные носки. Фонарик выдаёт гид.");
    }
    if (/возврат|вернуть|отмен/.test(q)) return request("load_skill", { name: "refund" });
    if (/погод|дожд|поход/.test(q)) return request("load_skill", { name: "packing" });
    return new AIMessage("Подходящего навыка нет.");
  }
  if (tools.includes("check_availability") || tools.includes("get_weather")) {
    if (result) {
      const data = JSON.parse(result.text);
      return new AIMessage(data.forecast ? `Завтра ${data.forecast}, +${data.temperatureC} °C.` :
        data.available ? `Есть места. Стоимость — ${data.total} ₽.` : "Не хватает мест.");
    }
    if (!tools.includes("check_availability") || (tools.includes("get_weather") && /погод/.test(q))) {
      return request("get_weather", {});
    }
    if (Object.values(stay).includes(null)) return new AIMessage("Уточните размещение, число ночей и гостей.");
    return request("check_availability", stay);
  }
  if (system.includes("отчёты специалистов")) return new AIMessage(question.split("\n").slice(1).join("\n"));
  if (system.endsWith("Памятки:\n")) return new AIMessage("Нет данных в памятках лагеря.");

  const count = system.match(/Дай ([234]) коротких совета/)?.[1];
  if (count) {
    const tips = /дожд|ливен/.test(q)
      ? ["Наденьте непромокаемую куртку.", "Уберите вещи в гермомешок.",
        "Возьмите запасные носки.", "Накройте рюкзак чехлом."]
      : ["Проверьте прогноз перед выходом.", "Возьмите воду и перекус.",
        "Скачайте карту маршрута для работы без сети.", "Сообщите близким маршрут."];
    return new AIMessage(tips.slice(0, Number(count)).map((tip, i) => (i + 1) + ". " + tip).join("\n"));
  }

  if (!tools.length && !system.includes("Памятки:")) {
    if (/langchain|ленгчейн/.test(q)) return new AIMessage(
      "LangChain — это библиотека для создания приложений с языковыми моделями. Она связывает модель с данными и инструментами. Например, гид может найти тариф в памятке лагеря и посчитать стоимость поездки.");
    if (/агент/.test(q)) return new AIMessage(
      "Агент — это программа, в которой модель выбирает следующий шаг. Например, она может вызвать калькулятор, получить результат и составить ответ.");
    if (/rag|поиск/.test(q)) return new AIMessage(
      "RAG — это поиск документов перед генерацией ответа. Модель получает подходящие отрывки вместе с вопросом и опирается на них.");
    return new AIMessage("В демо есть ответы про LangChain, агента и RAG. Для свободного диалога подключите GigaChat.");
  }

  const search = messages.find(m => m.type === "tool" && m.name === "search_guide");
  const hits: Hit[] = search ? JSON.parse(search.text) : [];
  const first = hits[0];
  const note = first ? `[${first.id}] ${first.text}` : system.split("Памятки:\n")[1]?.split("\n")[0];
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
  if (tools.includes("search_guide") && !search && !(nights && price)) {
    return request("search_guide", { query: question });
  }
  if (note && !terms.some(t => t.test(q) && t.test(note.toLowerCase()))) {
    return new AIMessage("Нет данных в памятках лагеря.");
  }
  if (nights && price && tools.includes("calculate_cost")) {
    return request("calculate_cost", { price, nights });
  }
  return new AIMessage(note ?? "Уточните цену за ночь в рублях и число ночей цифрами.");
}

export class DemoModel extends BaseChatModel {
  private tools: string[];
  constructor(tools: string[] = []) { super({}); this.tools = tools; }
  _llmType() { return "demo"; }

  bindTools(tools: BindToolsInput[]) {
    return new DemoModel(tools.map(t => "name" in t ? String(t.name) : ""));
  }

  async _generate(messages: BaseMessage[]) {
    const message = reply(messages, this.tools);
    return { generations: [{ message, text: message.text }] };
  }
}
