import type { Message } from "gigachat/interfaces";
import { ZodError } from "zod";
import { messagesFor } from "../examples/01-model/index.ts";
import { adviceChain } from "../examples/02-chain/index.ts";
import { extract, type Stay, LessonError as InputError } from "../examples/03-structured/index.ts";
import { callTool } from "../examples/04-tools/index.ts";
import { askGuide } from "../examples/05-agent/index.ts";
import { rag, buildStore } from "../examples/06-rag/index.ts";
import { chat } from "../examples/07-memory/index.ts";
import { mcp, readTools, connectCamp } from "../examples/08-mcp/index.ts";
import { useSkill } from "../examples/09-skills/index.ts";
import { agentLoop, LessonError as LoopError } from "../examples/10-agent-loop/index.ts";
import { context } from "../examples/11-context/index.ts";
import { approvals, propose, decide, LessonError as ApprovalError } from "../examples/12-approval/index.ts";
import { guardrails, LessonError as PolicyError } from "../examples/13-guardrails/index.ts";
import { delegate } from "../examples/14-subagents/index.ts";
import { createHarness, LessonError as HarnessError } from "../examples/15-harness/index.ts";
import { evaluate } from "../examples/16-evals/index.ts";
import { loadEnv } from "./env.ts";
import { models } from "./models.ts";
import { Trace, type Run, type Step } from "./trace.ts";
import { LessonError } from "./lesson.ts";

function publicError(error: unknown, provider: string) {
  if (error instanceof LessonError || error instanceof InputError || error instanceof LoopError ||
      error instanceof ApprovalError || error instanceof PolicyError) return error.message;
  if (error instanceof ZodError) {
    return "Проверьте аргументы инструмента. Допустимо от 1 до 30 ночей и от 1 до 1 000 000 ₽ за ночь.";
  }
  const { code, status, response } = (error ?? {}) as {
    code?: string; status?: number; response?: { status: number };
  };
  if (status === 402) return "Cloud.ru · HTTP 402. Недостаточно средств. Для локальных векторов задайте CLOUDRU_EMBEDDINGS=local.";
  if (status === 429) return "Cloud.ru · HTTP 429. Превышен лимит запросов. Повторите запуск позже.";
  if (status || response?.status) return `${provider} · HTTP ${status ?? response?.status}. Проверьте ключ и доступ к модели.`;
  if (/CERT|ISSUER|SELF_SIGNED/.test(code ?? "")) return "Проверьте сертификаты НУЦ и GIGACHAT_CA_FILE.";
  if (code === "ECONNREFUSED" || /^\d{2}/.test(code ?? "")) return "Проверьте подключение к PostgreSQL и наличие pgvector.";
  return "Запрос не выполнен. Проверьте доступность модели и настройки в .env.";
}

type Options = {
  session?: string;
  maxTurns?: number;
  budget?: number;
  count?: number;
  progress?: (steps: Step[]) => void;
};

export function workshop(env = loadEnv()) {
  const { name, live, provider, model: client, embeddings } = models(env);
  const histories = new Map<string, Message[]>();
  const pending = approvals<{ question: string; stay: Stay; proposal: Run }>();
  const camp = connectCamp();
  let tools: ReturnType<typeof camp.listTools> | undefined;
  let store: ReturnType<typeof buildStore> | undefined;

  async function search(query: string) {
    // Один индекс на процесс. После ошибки инициализацию можно повторить.
    store ??= buildStore(embeddings, env.DATABASE_URL).catch(error => {
      store = undefined;
      throw error;
    });
    return (await store).search(query);
  }

  // В песочнице и в evals работает один агент. Каждый тест получает отдельную сессию.
  const agent = createHarness(client, { name, search, errorMessage: error => publicError(error, provider) });

  async function connect(trace: Trace, allowed: string[]) {
    const start = performance.now();
    const operation = tools ? "MCP · каталог из памяти" : "MCP · tools/list";
    tools ??= camp.listTools().catch(error => {
      tools = undefined;
      throw error;
    });
    const all = await tools;
    const catalog = all.map(({ name, description }) => ({ name, description, allowed: allowed.includes(name) }));
    trace.record(operation, "camp · stdio", catalog.map(t => t.name).join(", "), start);
    return { catalog, available: all.filter(t => allowed.includes(t.name)) };
  }

  async function run(lesson: number, question: string, options: Options = {}): Promise<Run> {
    const { session = "cli", maxTurns, budget, progress } = options;
    if (lesson === 15) return agent.ask(question, { ...options, session });
    const trace = new Trace(name, progress);
    // Большинству примеров нужны только модель и вопрос. Для веба добавляем запись вызовов.
    const model = trace.model(client);
    const find = trace.trackSearch(search);
    const finish = (answer: string) => {
      if (!answer.trim()) throw new LessonError("Модель вернула пустой ответ.");
      return trace.finish(question, answer);
    };

    try {
      switch (lesson) {
        case 1: {
          const reply = await model.chat({ messages: messagesFor(question) });
          return finish(reply.choices[0].message.content ?? "");
        }
        case 2: {
          const values = { topic: question, count: options.count ?? 3 };
          const advice = await adviceChain(model, values.topic, values.count);
          return { ...finish(advice), variables: values };
        }
        case 3: return finish(JSON.stringify(await extract(model, question), null, 2));
        case 4: return finish(await callTool(model, question, trace));
        case 5: return finish(await askGuide(model, question, trace));
        case 6: return finish(await rag(model, question, find));
        case 7: {
          const history = histories.get(session) ?? [];
          histories.set(session, history);
          const { answer, memory } = await chat(model, history, question);
          return { ...finish(answer), memory };
        }
        case 8:
        case 14: {
          const { catalog, available } = await connect(trace, readTools);
          const answer = lesson === 8 ? await mcp(model, question, available, trace)
            : await delegate(client, question, available, trace);
          return { ...finish(answer), mcp: catalog };
        }
        case 9: {
          const { answer, catalog } = await useSkill(model, question, trace);
          return { ...finish(answer), skills: catalog };
        }
        case 10: return finish(await agentLoop(model, question, find, maxTurns, trace));
        case 11: {
          const result = await context(model, question, find, budget);
          return { ...finish(result.answer), context: result.context };
        }
        case 12: {
          const { answer, stay } = await propose(model, question);
          trace.record("Запрос подтверждения", JSON.stringify(stay), answer);
          const proposal = finish(answer);
          return { ...proposal, approval: pending.save(session, { question, stay, proposal }) };
        }
        case 13: return finish(await guardrails(model, question, decision => trace.record("Правила", question, decision), trace));
        default: throw new LessonError("Укажите номер урока от 1 до 15.");
      }
    } catch (error) {
      return trace.finish(question, "", publicError(error, provider));
    }
  }

  async function resolve(session: string, id: string, approved: boolean): Promise<Run> {
    const request = pending.take(session, id);
    if (!request) {
      try { return await agent.resolve(id, approved, session); }
      catch (error) {
        if (error instanceof HarnessError) throw new LessonError(error.message);
        throw error;
      }
    }
    const { question, stay, proposal } = request;
    const trace = new Trace(name);
    trace.steps = [...proposal.steps];
    trace.record("Решение человека", JSON.stringify(stay), approved ? "Подтверждено" : "Отклонено");
    let catalog: Run["mcp"];
    let result: Run;
    try {
      const answer = await decide(stay, approved, async args => {
        const { available, catalog: tools } = await connect(trace, ["create_booking"]);
        catalog = tools;
        return trace.tool(available[0]).run(args);
      });
      result = trace.finish(question, answer);
    } catch (error) {
      result = trace.finish(question, "", publicError(error, provider));
    }
    result.metrics.ms += proposal.metrics.ms; // Время ожидания человека исключаем.
    return { ...result, mcp: catalog };
  }

  return {
    info: {
      name, live, provider, db: env.DATABASE_URL ? "PostgreSQL" : "PGlite",
      embeddingModel: "model" in embeddings ? embeddings.model : "local",
    },
    run, resolve, reset(session: string, lesson?: number) {
      if (!lesson || lesson === 7) histories.delete(session);
      if (!lesson || lesson === 15) agent.reset(session);
    },
    evaluate: async (maxTurns = 4, progress?: Parameters<typeof evaluate>[2]) => ({
      model: name, maxTurns, ...await evaluate(agent, maxTurns, progress),
    }),
    async close() {
      await agent.close();
      await camp.close();
      if (store) await (await store).close();
    },
  };
}
