import { useState } from "react";
import { ArrowDownToLine, Check, Code2, LoaderCircle, Play, X } from "lucide-react";
import type { Report, Example } from "../examples/16-evals/index.ts";
import { Inspector, jsonHref, Modal, Trajectory } from "./inspector.tsx";
import type { Basics } from "./notes.ts";

function Mark({ ok }: { ok: boolean | null }) {
  if (ok === null) return <>—</>;
  return ok ? <Check className="success" aria-label="Зачёт" /> : <X className="error" aria-label="Ошибка" />;
}

export function Evals({ code, basics, examples, cases, report, busy, launch, maxTurns, changeLimit }: {
  code: string; basics: Basics; cases: Example[]; report?: Report; busy: boolean; launch: () => void;
  examples: { question: string; answer: string }[];
  maxTurns: number; changeLimit: (n: number) => void;
}) {
  const [selected, select] = useState<number>();
  const [panel, show] = useState<string>();
  const summary = report?.summary;
  const preview = !busy && !report;
  const row = selected === undefined ? undefined : report?.rows[selected];

  return <section className="card evaluation">
    <header>
      <h2>Проверка агента</h2>
      <button onClick={() => show("Разбор")}>Разбор</button>
      <button onClick={() => show("Код")}><Code2 />Код</button>
      {!busy && report && <a href={jsonHref(report)} download="eval.json"><ArrowDownToLine />JSON</a>}
      <label className="limit">Лимит вызовов в Agent Loop
        <select disabled={busy} value={maxTurns} onChange={event => changeLimit(Number(event.target.value))}>
          {[2, 3, 4].map(n => <option key={n}>{n}</option>)}
        </select>
      </label>
      <button className="primary" onClick={launch} disabled={busy}>
        {busy ? <LoaderCircle className="spin" /> : <Play fill="currentColor" />}{busy ? `Готово ${report?.rows.length ?? 0} из ${cases.length}` : "Запустить evals"}
      </button>
    </header>
    {!busy && summary && <div className="stats">
      <div>Пройдено<b>{summary.passed} / {summary.total}</b></div>
      <div>Ответы<b>{summary.answers}%</b></div>
      <div>Траектории<b>{summary.trajectories}%</b></div>
      <div>Hit@2<b>{summary.hitAt2}%</b></div>
      <div>p95<b>{Math.round(summary.p95)} мс</b></div>
    </div>}
    <div className="tableWrap"><table>
      <thead><tr><th>Вопрос</th><th>Эталон</th>{preview ? <th className="example-cell">Пример ответа</th> :
        <><th>Ответ</th><th>Траектория</th><th>Hit@2</th><th>Итог</th></>}</tr></thead>
      <tbody>{cases.map((item, i) => {
        const result = report?.rows[i];
        return <tr key={i}>
          <td>
            {item.before && <small>{item.before}</small>}
            <button disabled={!result} onClick={() => select(i)}>{item.question}</button>
            {item.approve !== undefined && <small>Гость {item.approve ? "подтверждает" : "отклоняет"} бронь</small>}
          </td>
          <td>{item.expected}</td>
          {preview ? <td className="example-cell">{examples.find(e => e.question === item.question)?.answer}</td> :
            result ? <><td><Mark ok={result.answer} /></td><td><Mark ok={result.trajectory} /></td>
            <td><Mark ok={result.hit} /></td><td><Mark ok={result.pass} /></td></> :
            <td colSpan={4}>{busy && i === (report?.rows.length ?? 0) ? "Выполняется…" : "Ожидает запуска"}</td>}
        </tr>;
      })}</tbody>
    </table></div>
    <p>{report ? "Выберите вопрос для разбора траектории. Прочерк означает, что источник не проверялся." :
      "Проверяем агента урока 15. У каждой задачи своя история. С ключом GigaChat запросы расходуют токены."}</p>
    {panel && <Modal title="Как проверяем агента" close={() => show(undefined)} large>
      <Inspector number={16} code={code} basics={basics} maxTurns={maxTurns} steps={[]} initialTab={panel} report={report} />
    </Modal>}
    {row && <Modal title="Результат проверки" close={() => select(undefined)}>
      <article>
        {row.example.before && <p>Сначала гость спрашивает «{row.example.before}»</p>}
        <h3>{row.example.question}</h3>
        <p>{row.run.answer || row.run.error}</p>
        <p>Ожидали «{row.example.expected}» {row.example.source && <>из [{row.example.source}]</>}</p>
        <p>Ожидаемый путь <code>{row.example.tools.join(" → ") || "без инструментов"}</code></p>
        {row.example.approve !== undefined && <p>Ожидаем {row.example.approve ?
          "подтверждение перед записью" : "отказ гостя без записи"}.</p>}
        <h3>Фактическая траектория · {row.run.metrics.ms} мс</h3>
        <p>Вызовов модели — {row.run.metrics.models}, инструментов — {row.run.metrics.tools}.
          Токены чата — {row.run.metrics.tokens ?? "нет данных"}.</p>
        <Trajectory run={row.run} />
      </article>
    </Modal>}
  </section>;
}
