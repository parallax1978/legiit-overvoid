"use client";
/** One measure over time: a line with an area, a crosshair that follows the pointer or the arrow keys, and the same numbers as a table. */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export interface Point {
  at: string;
  value: number | null;
}

function ticks(max: number): number[] {
  if (max <= 4) return Array.from({ length: Math.max(1, Math.ceil(max)) + 1 }, (_, n) => n);
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((x) => x >= raw && Number.isInteger(x)) ?? Math.ceil(raw);
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, n) => n * step);
}

export function LineChart({ points, step, zone, unit, title, legend, height = 250 }: { points: Point[]; step: "hour" | "day"; zone: string; unit: string; title: string; legend?: ReactNode; height?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(760);
  const [hover, setHover] = useState<number | null>(null);
  const grad = useId();
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const o = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e!.contentRect.width))));
    o.observe(el);
    return () => o.disconnect();
  }, []);
  const fmt = (iso: string, long = false) =>
    new Intl.DateTimeFormat("en-US", step === "hour" ? { timeZone: zone, hour: "numeric", ...(long ? { month: "short", day: "numeric", timeZoneName: "short" } : {}) } : { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(iso));
  const n = (v: number) => v.toLocaleString("en-US");
  const max = Math.max(1, ...points.map((p) => p.value ?? 0));
  const ys = ticks(max);
  const top = ys.at(-1)!;
  const m = { l: 14 + String(n(top)).length * 8, r: 14, t: 12, b: 26 };
  const x = (i: number) => m.l + (points.length < 2 ? 0.5 : i / (points.length - 1)) * (w - m.l - m.r);
  const y = (v: number) => m.t + (1 - v / top) * (height - m.t - m.b);
  // Breaks where nothing was measured stay breaks.
  const runs: number[][] = [];
  points.forEach((p, i) => (p.value === null ? runs.push([]) : ((runs.at(-1) ?? runs[runs.push([]) - 1]!).push(i))));
  const segs = runs.filter((r) => r.length);
  const path = (r: number[]) => r.map((i, k) => `${k ? "L" : "M"}${x(i).toFixed(1)},${y(points[i]!.value!).toFixed(1)}`).join("");
  const every = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor((w - m.l) / 78))));
  const last = points.findLastIndex((p) => p.value !== null);
  const dots = points.length <= 34;
  const h = hover === null ? null : points[hover];
  const move = (cx: number) => {
    const b = box.current!.getBoundingClientRect();
    setHover(Math.max(0, Math.min(points.length - 1, Math.round(((cx - b.left - m.l) / (w - m.l - m.r)) * (points.length - 1)))));
  };
  return (
    <>
      <div
        className="chart"
        ref={box}
        tabIndex={0}
        role="group"
        aria-label={`${title}. Use the left and right arrow keys to read each ${step}. The same numbers are in the table below.`}
        onPointerMove={(e) => move(e.clientX)}
        onPointerLeave={() => setHover(null)}
        onBlur={() => setHover(null)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          setHover((v) => Math.max(0, Math.min(points.length - 1, (v ?? last) + (e.key === "ArrowLeft" ? -1 : 1))));
        }}
      >
        <svg viewBox={`0 0 ${w} ${height}`} width={w} height={height} aria-hidden="true">
          <defs>
            <linearGradient id={grad} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="#8A12DC" stopOpacity=".2" />
              <stop offset="1" stopColor="#8A12DC" stopOpacity=".01" />
            </linearGradient>
          </defs>
          {ys.map((v) => (
            <g key={v}>
              <line className={v === 0 ? "axis" : "gridline"} x1={m.l} x2={w - m.r} y1={y(v)} y2={y(v)} />
              <text x={m.l - 8} y={y(v) + 4} textAnchor="end">
                {n(v)}
              </text>
            </g>
          ))}
          {points.map((p, i) => ((points.length - 1 - i) % every === 0 ? <text key={p.at} x={x(i)} y={height - 6} textAnchor={i === points.length - 1 ? "end" : "middle"}>{fmt(p.at)}</text> : null))}
          {segs.map((r) => (
            <g key={r[0]}>
              {r.length > 1 && <path d={`${path(r)}L${x(r.at(-1)!)},${y(0)}L${x(r[0]!)},${y(0)}Z`} fill={`url(#${grad})`} />}
              <path className="series" d={path(r)} />
            </g>
          ))}
          {hover !== null && <line className="cross" x1={x(hover)} x2={x(hover)} y1={m.t} y2={y(0)} />}
          {points.map((p, i) => (p.value !== null && (dots || i === last || i === hover) ? <circle key={p.at} className={i === last || i === hover ? "point point-last" : "point"} cx={x(i)} cy={y(p.value)} r={i === hover ? 5.5 : 4} /> : null))}
        </svg>
        {h && (
          <div className="chart-tip" role="status" style={{ left: Math.max(74, Math.min(w - 74, x(hover!))), top: h.value === null ? m.t + 40 : y(h.value) }}>
            <b>{h.value === null ? "Not measured" : `${n(h.value)} ${unit}`}</b> · {fmt(h.at, true)}
          </div>
        )}
      </div>
      <div className="chart-foot">
      {legend && <p className="key"><span>{legend}</span></p>}
      <details className="fold small">
        <summary>Show as a table</summary>
        <div className="table-wrap" style={{ maxHeight: 280 }} tabIndex={0} role="group" aria-label={`${title}, as a table`}>
          <table>
            <caption>{title}</caption>
            <thead>
              <tr>
                <th scope="col">{step === "hour" ? "Hour" : "Day (UTC)"}</th>
                <th scope="col" className="num">
                  {unit.replace(/^./, (c) => c.toUpperCase())}
                </th>
              </tr>
            </thead>
            <tbody>
              {points.map((p) => (
                <tr key={p.at}>
                  <td>{fmt(p.at, true)}</td>
                  <td className="num">{p.value === null ? "not measured" : n(p.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      </div>
    </>
  );
}
