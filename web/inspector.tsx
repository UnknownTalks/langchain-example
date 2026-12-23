import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDownToLine, CodeXml, Terminal, Check, ChevronDown, ChevronLeft, ChevronRight,
  Copy, Database, Expand, Minimize2, Sparkles, Wrench, X } from "lucide-react";
import hljs from "highlight.js/lib/core";
import typescript from "highlight.js/lib/languages/typescript";
import { calculation, samples, walkthrough, type Part } from "./walkthrough.ts";
import { shortProgram, withInputs } from "./short.ts";
import type { Report } from "../examples/16-evals/index.ts";
import type { Run, Step } from "../shared/trace.ts";
import { lessons } from "../shared/catalog.ts";
import type { Basics } from "./notes.ts";

hljs.registerLanguage("typescript", typescript);

export function CopyText({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return <button className="icon" title={copied ? "Скопировано" : "Скопировать"} onClick={async () => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }}>{copied ? <Check /> : <Copy />}</button>;
}

export function Modal({ title, children, close, large }: {
  title: string; children: ReactNode; close: () => void; large?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className={large ? "large" : ""} onCancel={close}
    aria-label={title} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <section>
      <header><h2>{title}</h2><button className="icon" onClick={close} title="Закрыть"><X /></button></header>
      {children}
    </section>
  </dialog>;
}

// Каждый абзац — одно действие. Настройки полей и вспомогательные функции
// можно раскрыть на месте, не теряя вопрос и вызов из виду.
function ExampleBlock({ block }: { block: string }) {
  const [expanded, toggle] = useState(false);
  const setup = block.startsWith("// Готовим ");
  const heading = block.slice(3, block.indexOf("\n"));
  const body = setup ? block.slice(block.indexOf("\n") + 1) : block;
  const html = useMemo(() => hljs.highlight(body, { language: "typescript" }).value, [body]);
  return <span className="example-block">
    {setup && <button className="example-setup" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
      {expanded ? <ChevronDown /> : <ChevronRight />}{heading}
    </button>}
    {(!setup || expanded) && <code dangerouslySetInnerHTML={{ __html: html }} />}
  </span>;
}

function ShortCode({ basics, source, number, run, open, count }: {
  basics: Basics; source: string; number: number; run?: Run; open: () => void; count: number;
}) {
  const sum = run && !run.error && (number === 4 || number === 5) && calculation(run);
  const file = shortProgram(source, basics.code);
  return <div className="short-code">
    <header>
      <h3>{basics.title}</h3>
      <button onClick={open}><CodeXml />Весь файл</button>
    </header>
    <p>{basics.intro}</p>
    <pre>{basics.code.split("\n\n").map((block, i) => <ExampleBlock block={block} key={i} />)}</pre>
    {number === 2 ? <p>При вызове invoke шаблон подставляет «Дай {count} коротких совета. Пронумеруй их.»
      и вопрос из поля выше. Метод pipe передаёт эти сообщения модели.</p> :
    sum ? <p>Калькулятор получил цену и число ночей. <strong>{sum}</strong>.{" "}
      {number === 5 ? "Модель увидела сумму и написала ответ гостю. Метод at(-1) берёт этот ответ из переписки."
        : "Программа вернула результат расчёта. В следующем уроке модель объяснит его гостю."}
    </p> : <p>{basics.explanation}</p>}
    <a className="download-short" download="example.ts" href={"data:text/plain;charset=utf-8," + encodeURIComponent(file)}
      title="Включает импорты, подключение модели и локальное демо">
      <ArrowDownToLine />Скачать пример с настройками
    </a>
  </div>;
}

function Code({ code, folder, parts, current, select, back }: {
  code: string; folder: string; parts: Part[]; current: number; select: (index: number) => void; back: () => void;
}) {
  const source = code.trimEnd();
  const [expanded, toggle] = useState<number[]>([]);
  const lines = useMemo(() => {
    let region = -1;
    return source.split("\n").map((text, i) => {
      if (text.startsWith("// #region Демо") || text.startsWith("// #region Компоненты")) region = i;
      const line = { text, region, html: hljs.highlight(text, { language: "typescript" }).value };
      if (text === "// #endregion") region = -1;
      return line;
    });
  }, [source]);
  const highlight = parts[current]?.line;
  const heading = parts[current]?.heading;
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const area = pre.current;
    if (!area) return;
    const target = area.querySelector<HTMLElement>(".focus-line");
    const title = area.querySelector<HTMLElement>(".chapter.active");
    area.scrollTop = title && target
      ? Math.max(title.offsetTop - 16, target.offsetTop + target.offsetHeight - area.clientHeight + 20) : 0;
  }, [highlight, heading]);
  return <div className="editor" onKeyDown={event => {
    if (event.target instanceof HTMLSelectElement || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const next = current + (event.key === "ArrowRight" ? 1 : -1);
      if (next >= -1 && next < parts.length) select(next);
    }
  }}>
    <div className="filebar">
      <button className="back-to-short" onClick={back}><ChevronLeft />Коротко</button>
      <b>TS</b>
      <span>{folder}/</span>index.ts
      <a className="icon" aria-label="Скачать урок" title="Скачать урок одним файлом"
        download={folder + ".ts"} href={"data:text/plain;charset=utf-8," + encodeURIComponent(code)}>
        <ArrowDownToLine />
      </a>
      <CopyText value={source} />
    </div>
    <div className="code-steps">
      <button className="icon" title="Предыдущий шаг кода" disabled={current < 0}
        onClick={() => select(current - 1)}><ChevronLeft /></button>
      <label className="picker">
        <span>{current < 0 ? "Начало файла" : `${current + 1} / ${parts.length} · ${parts[current].title}`}</span>
        <ChevronDown />
        <select aria-label="Шаг в коде" value={current} onChange={event => select(Number(event.target.value))}>
          <option value={-1}>Начало файла</option>
          {parts.map(({ title }, i) => <option key={i} value={i}>{i + 1}. {title}</option>)}
        </select>
      </label>
      <button className="icon" title="Следующий шаг кода" disabled={current === parts.length - 1}
        onClick={() => select(current + 1)}><ChevronRight /></button>
    </div>
    <pre ref={pre} tabIndex={0} aria-label="Код урока"><code>{lines.map(({ text, html, region }, i) => {
      if (region >= 0) {
        const open = expanded.includes(region);
        if (i === region) return <span className="line" data-number={i + 1} key={i}>
          <button className="fold" aria-expanded={open} onClick={() =>
            toggle(open ? expanded.filter(n => n !== region) : [...expanded, region])}>
            {open ? <ChevronDown /> : <ChevronRight />}{text.slice("// #region ".length)}
          </button>
        </span>;
        if (!open || text === "// #endregion") return null;
      }
      const style = highlight === i ? "focus-line" : heading === i ? "chapter active" :
        /^\s*\/\/ \d+\. /.test(text) ? "chapter" : "";
      return <span className={"line " + style} key={i} data-number={i + 1}
        dangerouslySetInnerHTML={{ __html: html }} />;
    })}</code></pre>
  </div>;
}

export function Trajectory({ run }: { run: Run }) {
  return <div className="timeline">
    {run.steps.map((step, i) => {
      const Icon = { model: Sparkles, tool: Wrench, retrieval: Database, policy: Check }[step.kind];
      return <details key={i} className={step.kind}>
        <summary><i><Icon /></i>
          <strong>{step.kind === "model" ? "Модель · " : ""}{step.name}</strong>
          <small>{step.ms} мс</small><ChevronDown />
        </summary>
        <div className="stepData">Вход<pre>{step.input}</pre>Выход<pre>{step.output}</pre></div>
      </details>;
    })}
    <div className={run.error ? "error" : "done"}>{run.error ? <X /> : <Check />}
      {run.error || (run.approval ? "Ожидает подтверждения" : "Выполнено")}</div>
  </div>;
}

function Metrics({ run }: { run: Run }) {
  const m = run.metrics;
  return <div className="metrics">
    <div className="stats">
      <div>Общее время<b>{m.ms} мс</b></div>
      <div>Вызовы модели<b>{m.models}</b></div>
      <div>Инструменты<b>{m.tools}</b></div>
      <div>Токены чата<b>{m.tokens ?? "—"}</b></div>
    </div>
    {m.tokens === null && <p>Модель не передала расход токенов.</p>}
    {run.sources.length > 0 && <p>Первый поиск включает загрузку памяток. Время поиска внутри инструмента входит в его длительность.</p>}
    <a download="trajectory.json" href={jsonHref(run)}>Скачать траекторию в JSON</a>
  </div>;
}

export function jsonHref(value: unknown) {
  return "data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(value, null, 2));
}

function Graph({ steps, run }: { steps: Step[]; run?: Run }) {
  const branching = steps.some(s => s.lane);
  function node(step: Step) {
    const index = steps.indexOf(step);
    const Icon = { model: Sparkles, tool: Wrench, retrieval: Database, policy: Check }[step.kind];
    const label = step.kind === "model" ? step.lane === "Координатор" ? step.lane : "Модель" : step.name;
    return <details key={index} className={`node ${step.kind} ${step.pending ? "active" : ""}`}>
      <summary>
        <Icon /><strong>{label}</strong>
        <small>{step.pending ? "…" : step.failed ? "Ошибка" : `${step.ms} мс`}</small>
      </summary>
      <pre>{step.output || step.input}</pre>
    </details>;
  }
  return <div className="graph">
    <div className="endpoint">Запрос</div>
    {steps.filter(s => !s.lane).map(node)}
    {branching && <>
      <div className="branches">
        {["Размещение", "Погода"].map(role => <div key={role}>
          <div className="endpoint">{role}</div>
          {steps.filter(s => s.lane === role).map(node)}
        </div>)}
      </div>
      {steps.filter(s => s.lane === "Координатор").map(node)}
    </>}
    {run && <div className={run.error ? "endpoint error" : "endpoint final"}>
      {run.error ? "Остановка" : run.approval ? "Решение человека" : "Ответ"}
    </div>}
  </div>;
}

function Context({ run, steps }: { run?: Run; steps: Step[] }) {
  const budget = run?.context;
  return <div className="reading">
    {budget && <>
      <h3>Отобрано {budget.used} из {budget.total} символов</h3>
      <p>{run.memory ? "Бюджет прошлого вопроса" : "Лимит фрагментов"} — {budget.limit} символов.
        Инструкция и текущий вопрос в лимит не входят.</p>
      {budget.parts.map(({ text, included }) => <p key={text}>
        <b className={included ? "success" : "muted"}>{included ? "Включён" : "Пропущен"}</b> {text}
      </p>)}
    </>}
    {steps.filter(s => s.kind === "model").map((step, i) => <details key={i} open={!i}>
      <summary>Сообщения модели · {i + 1}{step.lane && " · " + step.lane}</summary>
      <pre>{step.input}</pre>
    </details>)}
  </div>;
}

function Catalog({ run, harness }: { run: Run; harness: boolean }) {
  const has = (name: string) => run.steps.some(s => s.name === name);
  return <div className="reading">
    {harness && <>
      <h3>Что сработало в этом запросе</h3>
      <p>{run.context?.used ? "Взяли предыдущий вопрос из памяти." : "Использовали только текущий вопрос."}</p>
      {run.sources.length > 0 && <p>Поиск в pgvector → {run.sources.map(hit => "[" + hit.id + "]").join(", ")}</p>}
      {calculation(run) && <p>Калькулятор → {calculation(run)}</p>}
      {run.steps.some(step => step.lane) && <p>Размещение и погода → координатор</p>}
      {has("Правила") && <p>{run.steps.find(s => s.name === "Правила")?.output}</p>}
      {run.approval && <p>Ждём решения гостя. Записи пока нет.</p>}
      {has("Решение человека") && <p>{has("create_booking") ? "Гость согласился. Вызвали create_booking." : "Гость отказался. Записи нет."}</p>}
    </>}
    {run.memory && <>
      <h3>Память этой сессии · {run.memory.length} / 6</h3>
      {run.memory.map(({ role, text }, i) => <div key={i}>
        <b>{role === "human" ? "Гость" : "Ассистент"}</b>
        <p>{text}</p>
      </div>)}
    </>}
    {run.skills && <>
      <h3>Каталог навыков</h3>
      {run.skills.map(skill => {
        const call = run.steps.find(step => step.name === "load_skill" && step.input.includes(skill.name));
        return <div key={skill.name}>
          <b>{skill.name}</b> · {call ? "Загружен" : "Только описание"}
          <p>{skill.description}</p>
          {call && <pre>{call.output}</pre>}
        </div>;
      })}
    </>}
    {run.mcp && <>
      <h3>Сервер camp · stdio</h3>
      {run.mcp.map(t => {
        const calls = run.steps.filter(step => step.kind === "tool" && step.name === t.name);
        return <div key={t.name}>
          <b>{t.name}</b> · {calls.length ? `Вызовов — ${calls.length}` : t.allowed ? "Доступен" : "Закрыт"}
          <p>{t.description}</p>
          {calls.map((call, i) => <pre key={i}>{call.input} → {call.output}</pre>)}
        </div>;
      })}
    </>}
    {!run.memory && !run.mcp && !run.skills && <p>{run.approval
      ? "Сервер получит запрос только после подтверждения." : "Каталог не использовался."}</p>}
  </div>;
}

function Guide({ number, parts, openCode }: {
  number: number; parts: Part[]; openCode: (index: number) => void;
}) {
  const { folder } = lessons[number - 1];
  const command = `node examples/${folder}/index.ts` + (number === 2 ? " --steps" : "");
  return <div className="walk">
    <div className="start-command"><Terminal /><code>{command}</code><CopyText value={command} /></div>
    <ol>{parts.map(({ title, line, why, value }, i) => {
      return <li key={title}>
        <span className="stage">{i + 1}</span>
        <div>
          <div className="stage-title">
            <h3>{title}</h3>
            {line >= 0 && <button className="jump" title={`Открыть index.ts, строка ${line + 1}`}
              onClick={() => openCode(i)}><CodeXml />index.ts · {line + 1}</button>}
          </div>
          <p>{why}</p>
          {value && <details className="sample">
            <summary><ChevronDown /><span>{value.replace(/\s+/g, " ")}</span></summary>
            <pre>{value}</pre>
          </details>}
        </div>
      </li>;
    })}</ol>
  </div>;
}

export function Inspector({ number, code, basics, run, steps, question = "", count = 3, maxTurns = 4, budget = 150,
  report, initialTab = "Код" }: {
  number: number; code: string; basics: Basics; run?: Run; steps: Step[];
  question?: string; count?: number; maxTurns?: number; budget?: number; report?: Report; initialTab?: string;
}) {
  const [tab, setTab] = useState(initialTab);
  const [full, showFull] = useState(false);
  const [current, select] = useState(-1);
  const [large, expand] = useState(false);
  const lesson = lessons[number - 1];
  const extra = number === 15 ? "Harness" : number === 7 ? "Память" : number === 9 ? "Skills" : [8, 12, 14].includes(number) ? "MCP" : "";
  const tabs = number === 16 ? ["Код", "Разбор"] : ["Код", "Разбор", "Граф", "Контекст", extra, "Траектория", "Метрики"].filter(Boolean);
  const visible = run?.steps ?? steps;
  const parts = walkthrough(code, samples(number, question, count, visible, run, report));
  function content() {
    if (tab === "Разбор") return <Guide number={number} parts={parts}
      openCode={index => { select(index); showFull(true); setTab("Код"); }} />;
    if (tab === "Код" && !full) {
      // Память показывает весь диалог, а evals разбирает одну фиксированную задачу.
      const inputs: Record<string, string | number> = {};
      if (number === 2) Object.assign(inputs, { topic: question, count });
      else if (![7, 15, 16].includes(number)) inputs.question = question;
      if ([10, 15, 16].includes(number)) inputs.maxTurns = maxTurns;
      if (number === 15) inputs.budget = budget;
      if (number === 11) inputs.limit = budget;
      const example = { ...basics, code: withInputs(basics.code, inputs) };
      return <ShortCode basics={example} source={code} number={number} count={count} run={run} open={() => showFull(true)} />;
    }
    if (tab === "Код") return <Code folder={lesson.folder} code={code} parts={parts} current={current}
      select={select} back={() => showFull(false)} />;
    if (visible.length && tab === "Граф") return <Graph run={run} steps={visible} />;
    if (visible.length && tab === "Контекст") return <Context run={run} steps={visible} />;
    if (!run) return <p className="empty">{visible.length
      ? "Выполнение можно наблюдать во вкладке «Граф»." : "Запустите пример, чтобы увидеть результат."}</p>;
    if (tab === "Траектория") return <Trajectory run={run} />;
    if (tab === "Метрики") return <Metrics run={run} />;
    return <Catalog run={run} harness={number === 15} />;
  }

  const view = <section className="card inspect">
    <div className="tabs">
      {tabs.map(title => <button key={title} aria-pressed={tab === title} onClick={() => setTab(title)}>
        {title}
      </button>)}
      {number !== 16 && <button className="icon" title={large ? "Свернуть" : "На весь экран"} onClick={() => expand(!large)}>
        {large ? <Minimize2 /> : <Expand />}
      </button>}
    </div>
    {content()}
  </section>;
  return <>
    {view}
    {large && <Modal title={lesson.title} close={() => expand(false)} large>{view}</Modal>}
  </>;
}
