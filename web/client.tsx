import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowLeft, ArrowRight, BookOpen, ChevronDown, Clock3, CodeXml, Database, FileText, Layers,
  Lightbulb, ListChecks, LoaderCircle, Menu, MessageSquareText, Play, Sparkles, Terminal, X } from "lucide-react";
import { lessons } from "../shared/catalog.ts";
import { decide, execute, reset } from "./api.ts";
import type { Run, Step } from "../shared/trace.ts";
import type { Source } from "../shared/lesson.ts";
import type { Report, Example } from "../examples/16-evals/index.ts";
import { landscape } from "./landscape.ts";
import { CopyText, Inspector, Modal } from "./inspector.tsx";
import { Evals } from "./evals.tsx";
import type { lessonNotes } from "./notes.ts";
import "@fontsource-variable/golos-text";
import "@fontsource-variable/jetbrains-mono";
import "./style.css";

type Course = {
  name: string; live: boolean; db: string; documents: Source[];
  provider: string; embeddingModel: string;
  cases: Example[];
  source: ({ code: string } & ReturnType<typeof lessonNotes>)[];
};
type Popup = "Конспект шага" | "База знаний" | "Режим работы";
const pad = (i: number) => String(i).padStart(2, "0");
const initialStep = () => lessons[Number(location.hash.slice(1)) - 1] ? Number(location.hash.slice(1)) : 1;

function Workspace({ course, number, open }: {
  course: Course; number: number; open: (popup: Popup) => void;
}) {
  const { questions } = lessons[number - 1];
  const { code, basics, examples } = course.source[number - 1];
  const [question, setQuestion] = useState(questions[0] ?? "");
  const [run, setRun] = useState<Run>();
  const [report, setReport] = useState<Report>();
  const [count, setCount] = useState(3);
  const [maxTurns, setLimit] = useState(4);
  const [busy, setBusy] = useState(false);
  const [error, showError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);

  const [steps, setSteps] = useState<Step[]>([]);
  const [budget, setBudget] = useState(150);
  const evals = number === lessons.length;
  const harness = number === 15;
  const sessionLesson = number === 7 || harness;
  const [previous, remember] = useState("");
  const [followup, suggest] = useState(false);
  const [introduced, setIntroduced] = useState(false);

  async function launch(approved?: boolean) {
    if (busy) return;
    setBusy(true);
    setRun(undefined);
    setReport(undefined);
    setSteps([]);
    showError("");
    try {
      if (approved !== undefined && run?.approval) {
        setRun(await decide(run.approval, approved));
        return;
      }
      const payload = evals ? { lesson: number, maxTurns } : { lesson: number, question, budget, maxTurns, count };
      await execute(payload, event => {
        if (event.steps) setSteps(event.steps);
        if (event.report) setReport(event.report);
        if (event.result) {
          if ("rows" in event.result) setReport(event.result);
          else {
            setRun(event.result);
            if (sessionLesson && !event.result.error) {
              suggest(harness ? [questions[0], questions[2]].includes(question) : question !== questions[1]);
              remember(question);
              setIntroduced(!!event.result.memory?.some(m => m.role === "human" && m.text === questions[0]));
            }
          }
        }
      });
    } catch (error) {
      showError(error instanceof Error && !(error instanceof TypeError)
        ? error.message : "Нет ответа от сервера. Проверьте, работает ли npm start.");
    } finally { setBusy(false); }
  }

  useEffect(() => {
    if (!course.live && !evals) void launch();
  }, []);

  useEffect(() => {
    const keyboard = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !document.querySelector("dialog")) {
        e.preventDefault();
        if (question.trim() || evals) void launch();
      }
    };
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  });

  function change(text: string) {
    setQuestion(text);
    setRun(undefined);
    setSteps([]);
    showError("");
    suggest(false);
  }

  async function clearHistory() {
    setBusy(true);
    try {
      await reset(number);
      remember("");
      setIntroduced(false);
      change(questions[0]);
    } catch { showError("Не удалось очистить историю."); }
    finally { setBusy(false); }
  }

  if (evals) return <>
    {error && <p className="error">{error}</p>}
    <Evals code={code} basics={basics} examples={examples} cases={course.cases} report={report} launch={() => void launch()} busy={busy} maxTurns={maxTurns}
      changeLimit={n => { setReport(undefined); setLimit(n); }} />
  </>;

  // Пример из README не отправляем модели и не записываем в историю запуска.
  function previewAnswer() {
    const sample = examples.find(item => item.question === question.trim());
    if (!sample) return;
    if (number === 2) return sample.answer.split("\n").slice(0, count).join("\n");
    if (number === 7 && sample.question === questions[1] && !introduced) {
      return "Подскажите, как вас зовут и что вы выбрали?";
    }
    if (harness && sample.question === questions[1]) {
      if (!previous || previous.length > budget) return "Уточните вариант, число ночей и гостей.";
      if (![questions[0], questions[2]].includes(previous)) return;
    }
    if ((number === 10 || harness) && maxTurns === 2 && sample.answer.includes("[")) {
      return "Исчерпан лимит обращений к модели. Агент успел найти тариф, но не успел посчитать сумму.";
    }
    if (number === 11) {
      const source = course.documents.find(doc => sample.answer.includes(`[${doc.id}]`));
      if (source && `[${source.id}] ${source.text}`.length > budget) return "Нет данных в памятках лагеря.";
    }
    return sample.answer;
  }
  const preview = !busy && !run && !error ? previewAnswer() : undefined;
  const current = steps.findLast(step => step.pending);
  return <div className="workspace">
    <div className="interaction">
      <section className="card prompt">
        <header><h2><MessageSquareText />Запрос</h2>
          <label className="picker">Примеры<ChevronDown />
            <select aria-label="Примеры запросов" disabled={busy} value="" onChange={event => {
              change(event.target.value);
              input.current?.focus();
            }}>
              <option value="" disabled>Выберите вопрос</option>
              {questions.map(q => <option key={q}>{q}</option>)}
            </select>
          </label>
        </header>
        <textarea value={question} aria-label="Запрос" ref={input} disabled={busy} maxLength={500}
          placeholder="Введите вопрос…" onChange={e => change(e.target.value)} />
        {number === 2 && <div className="controls advice">
          <span>Сколько советов дать?</span>
          <div>{[2, 3, 4].map(n => <button key={n} disabled={busy} aria-pressed={count === n}
            onClick={() => { if (n !== count) { change(question); setCount(n); } }}>{n}</button>)}</div>
        </div>}
        {sessionLesson && <div className="controls">
          {followup && <button disabled={busy} onClick={() => change(questions[1])}>
            {harness ? "Забронировать вариант" : "Второй вопрос"} <ArrowRight />
          </button>}
          <button disabled={busy} onClick={clearHistory}>Очистить память</button>
        </div>}
        {(number === 10 || (harness && question === questions[0])) && <label className="limit controls">Лимит вызовов модели
          <select disabled={busy} value={maxTurns} onChange={event => {
            change(question);
            setLimit(Number(event.target.value));
          }}>{[2, 3, 4].map(n => <option key={n}>{n}</option>)}</select>
        </label>}
        {(number === 11 || (harness && question.includes("этот вариант"))) && <label className="controls budget">
          <span>{harness ? "Бюджет памяти" : "Бюджет контекста"} <b>{budget} симв.</b></span>
          <input type="range" min="0" max="350" step="10" value={budget} disabled={busy}
            onChange={event => { change(question); setBudget(Number(event.target.value)); }} />
        </label>}
        <button className="primary" onClick={() => void launch()} disabled={busy || !question.trim()}>
          {busy ? <><LoaderCircle className="spin" />Выполняется…</> :
            <><Play fill="currentColor" />Запустить<kbd>{/Mac/.test(navigator.platform) ? "⌘" : "Ctrl"} ↵</kbd></>}
        </button>
      </section>
      <section className="card response" aria-live="polite">
        <header>
          <h2>{preview ? <><BookOpen />Пример ответа</> : <><Sparkles />Ответ</>}</h2>
          {run?.answer && <CopyText value={run.answer} />}
        </header>
        {busy ? <p className="muted">
          {current ? (current.kind === "model" ? "Модель формирует ответ" : current.name) + "…" : "Выполняется запрос…"}
          {steps.length > 0 && <span className="activity">Шаг {steps.length} · Подробности во вкладке «Граф»</span>}
        </p> :
          error || run?.error ? <p className="error">{error || run?.error}</p> :
          run ? <p>{run.answer.split(/\*\*([^*\n]+)\*\*/g).map((text, i) =>
            i % 2 ? <strong key={i}>{text}</strong> : text)}</p> :
          preview ? <><p className="preview">{preview}</p>
            <small>Нажмите «Запустить», чтобы увидеть результат. Формулировка может отличаться.</small>
          </> : <p className="muted">Нажмите «Запустить», чтобы получить ответ.</p>}
        {run?.approval && <div className="choices">
          <button className="primary" disabled={busy} onClick={() => void launch(true)}>Подтвердить</button>
          <button disabled={busy} onClick={() => void launch(false)}>Отклонить</button>
        </div>}
        {run && run.sources.length > 0 && <div className="sources">
          {run.sources.map((s, i) => <button key={i} title={s.text} onClick={() => open("База знаний")}>
            <FileText />[{s.id}] · {s.score.toFixed(2)}
          </button>)}
        </div>}
        {run && <footer><span><Clock3 />{run.metrics.ms} мс</span>
          <span>{course.live ? course.provider : "Демо-модель"}</span></footer>}
      </section>
    </div>
    <Inspector code={code} basics={basics} number={number} question={question} count={count} maxTurns={maxTurns}
      budget={budget} run={run} steps={busy ? steps : []} />
  </div>;
}

function App({ course }: { course: Course }) {
  const [number, select] = useState(initialStep);
  const [popup, open] = useState<Popup>();
  const [menu, toggle] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const lesson = lessons[number - 1];
  const { overview, notes } = course.source[number - 1];
  const vectors = course.embeddingModel === "local" ? "локальные, по группам слов" : course.embeddingModel;
  const command = number === lessons.length ? "npm run eval" : `npm run lesson -- ${number}`;
  useEffect(() => {
    function navigate() {
      select(initialStep());
      toggle(false);
      open(undefined);
      window.scrollTo(0, 0);
    }
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);

  return <>
    <header className="top">
      <button className="mobile icon" title="Открыть шаги" onClick={() => toggle(!menu)}>{menu ? <X /> : <Menu />}</button>
      <a className="brand" href="#1"><i><Layers /></i>GigaChain<span>Lab</span></a>
      <div className="actions">
        <button aria-label="База знаний" onClick={() => open("База знаний")}><Database /><span>База знаний</span></button>
        <button className="mode" onClick={() => open("Режим работы")}>
          <i /><b>{course.live ? course.name.split("/").at(-1) : "Демо-режим"}</b><ChevronDown />
        </button>
      </div>
    </header>
    <div className="layout">
      {menu && <button className="shade" aria-label="Закрыть меню" onClick={() => toggle(false)} />}
      <aside className={menu ? "visible" : ""}>
        <nav>{lessons.map(({ label }, i) => <div key={i}>
          {[0, 5, 10].includes(i) && <h3>{["Основы", "Сборка агента", "Контроль и оценка"][i / 5]}</h3>}
          <a href={`#${i + 1}`}
          onClick={() => toggle(false)} aria-current={number === i + 1 ? "step" : undefined}>
          <b>{pad(i + 1)}</b>{label}
        </a></div>)}</nav>
        <div className="terminal">
          <h3><Terminal />В терминале</h3>
          <div><code>{command}</code><CopyText value={command} /></div>
        </div>
      </aside>
      <main>
        <section className="overview" aria-label="Описание урока">
          <div className="hero">
            <canvas aria-hidden="true" ref={landscape} />
            <div className="intro">
              <div className="progress">Шаг {pad(number)} из {lessons.length}</div>
              <h1>{lesson.title}</h1>
              <p dangerouslySetInnerHTML={{ __html: overview.goal }} />
            </div>
          </div>
          <div id="lesson-plan" hidden={!expanded}>
            <div>
              <h2><Lightbulb />Мотивация</h2>
              <p dangerouslySetInnerHTML={{ __html: overview.motivation }} />
            </div>
            <div>
              <h2><CodeXml />Реализация</h2>
              <p dangerouslySetInnerHTML={{ __html: overview.implementation }} />
            </div>
            <div>
              <h2><ListChecks />Как проверить</h2>
              <p dangerouslySetInnerHTML={{ __html: overview.check }} />
            </div>
          </div>
        </section>
        <div className="subnav">
          <h2>Песочница</h2>
          <button aria-controls="lesson-plan" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <ChevronDown />{expanded ? "Скрыть описание" : "Показать описание"}
          </button>
          <button onClick={() => open("Конспект шага")}><BookOpen />Конспект шага</button>
        </div>
        <Workspace course={course} number={number} key={number} open={open} />
        <footer className="navigation">
          {number > 1 && <a href={`#${number - 1}`}><ArrowLeft />Назад</a>}
          <a href={`#${number % lessons.length + 1}`}>{number === lessons.length ? "В начало" : <>Далее<span>·</span>{lessons[number].label}</>}<ArrowRight /></a>
        </footer>
      </main>
    </div>
    {popup && <Modal title={popup} close={() => open(undefined)}>
      {popup === "Конспект шага" && <article dangerouslySetInnerHTML={{ __html: notes }} />}
      {popup === "База знаний" && <article>
        <p>Лагерь «Север» · {course.db} + pgvector · 6 памяток</p>
        <p>Векторы — {vectors}.</p>
        {course.documents.map(doc => <div key={doc.id}><h3>{doc.title} <code>[{doc.id}]</code></h3><p>{doc.text}</p></div>)}
      </article>}
      {popup === "Режим работы" && <article>
        <h3>{course.live ? course.name : "Демо без ключа"}</h3>
        {course.live ? <>
          <p>Вопросы и найденные фрагменты отправляются в {course.provider}. Векторы — {vectors}.</p>
          <p>Для перехода в демо уберите ключи из .env и перезапустите сервер.</p>
        </> :
          <>
            <p>Ответы строятся по локальным правилам. Попробуйте готовые запросы. Инструменты и поиск в pgvector выполняются на вашем компьютере.</p>
            <h3>Подключение GigaChat</h3>
            <p>Скопируйте <code>.env.example</code> в <code>.env</code>. Для Cloud.ru задайте <code>CLOUDRU_API_KEY</code>, для прямого доступа через Сбер — <code>GIGACHAT_CREDENTIALS</code>. Перезапустите сервер через <code>npm start</code>.</p>
          </>}
      </article>}
    </Modal>}
  </>;
}

const root = createRoot(document.getElementById("root")!);
fetch("/api/course").then(r => r.json()).then(course => root.render(<App course={course} />))
  .catch(() => root.render(<p>Не удалось загрузить примеры. Перезапустите npm start.</p>));
