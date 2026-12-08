import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Gauge,
  Play,
  X,
  RotateCcw,
  Trash2,
  CheckCircle2,
  ArrowDown,
  ArrowUp,
  Activity,
  Waves,
  Cloud,
  Server,
  FlaskConical,
  ChevronRight,
} from 'lucide-react';
import {
  runSpeedTest,
  loadSpeedHistory,
  saveSpeedResult,
  clearSpeedHistory,
  formatMbps,
  speedVerdict,
  type SpeedPhase,
  type SpeedProgress,
  type SpeedTestResult,
} from '../lib/speedtest';

/* ---------- геометрия шкалы ---------- */
const CX = 160;
const CY = 132;
const R = 100;
const START = -120;
const SWEEP = 240;
const MAX_MBPS = 1000;

const fracFor = (mbps: number) =>
  Math.max(0, Math.min(1, Math.log10(1 + Math.max(0, mbps)) / Math.log10(1 + MAX_MBPS)));

const angleFor = (frac: number) => START + SWEEP * frac;
const rad = (deg: number) => (deg * Math.PI) / 180;
const point = (angleDeg: number, radius: number) => ({
  x: CX + radius * Math.sin(rad(angleDeg)),
  y: CY - radius * Math.cos(rad(angleDeg)),
});

function arcPath(fromDeg: number, toDeg: number, radius: number): string {
  const a = point(fromDeg, radius);
  const b = point(toDeg, radius);
  const large = Math.abs(toDeg - fromDeg) > 180 ? 1 : 0;
  return `M ${a.x.toFixed(2)} ${a.y.toFixed(2)} A ${radius} ${radius} 0 ${large} 1 ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
}

const TICKS: Array<{ v: number; label: string }> = [
  { v: 1, label: '1' },
  { v: 5, label: '5' },
  { v: 10, label: '10' },
  { v: 50, label: '50' },
  { v: 100, label: '100' },
  { v: 500, label: '500' },
  { v: 1000, label: '1 Гбит' },
];

const SOURCE_META = {
  cloudflare: { label: 'Cloudflare', icon: Cloud },
  relay: { label: 'Релей сервера', icon: Server },
  demo: { label: 'Демо', icon: FlaskConical },
} as const;

const PHASE_LABEL: Record<SpeedPhase, string> = {
  idle: 'Готов к замеру',
  ping: 'Измеряем пинг…',
  download: 'Скачивание…',
  upload: 'Отдача…',
  done: 'Замер завершён',
  error: 'Ошибка замера',
};

interface SpeedTestViewProps {
  showToast: (type: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}

export const SpeedTestView: React.FC<SpeedTestViewProps> = ({ showToast }) => {
  const [phase, setPhase] = useState<SpeedPhase>('idle');
  const [progress, setProgress] = useState<SpeedProgress>({
    phase: 'idle',
    instantMbps: 0,
    phaseProgress: 0,
    pingMs: null,
    jitterMs: null,
    downloadMbps: null,
    uploadMbps: null,
  });
  const [result, setResult] = useState<SpeedTestResult | null>(null);
  const [history, setHistory] = useState<SpeedTestResult[]>(() => loadSpeedHistory());
  const handleRef = useRef<{ cancel: () => void } | null>(null);

  const running = phase === 'ping' || phase === 'download' || phase === 'upload';

  const handleStart = () => {
    if (running) return;
    setResult(null);
    setPhase('ping');
    setProgress({
      phase: 'ping',
      instantMbps: 0,
      phaseProgress: 0,
      pingMs: null,
      jitterMs: null,
      downloadMbps: null,
      uploadMbps: null,
    });
    const handle = runSpeedTest((p) => {
      setProgress(p);
      setPhase(p.phase);
    });
    handleRef.current = handle;
    handle.done
      .then((res) => {
        saveSpeedResult(res);
        setHistory(loadSpeedHistory());
        setResult(res);
        setPhase('done');
        showToast(
          'success',
          `Замер завершён: ↓ ${formatMbps(res.downloadMbps)} Мбит/с · ↑ ${formatMbps(res.uploadMbps)} Мбит/с`
        );
      })
      .catch((err: unknown) => {
        const aborted = err instanceof DOMException && err.name === 'AbortError';
        if (aborted) {
          setPhase('idle');
          setProgress((p) => ({ ...p, phase: 'idle', phaseProgress: 0, instantMbps: 0 }));
          return;
        }
        setPhase('error');
        showToast('error', err instanceof Error ? err.message : 'Не удалось выполнить замер');
      })
      .finally(() => {
        handleRef.current = null;
      });
  };

  const handleCancel = () => {
    handleRef.current?.cancel();
  };

  useEffect(() => () => handleRef.current?.cancel(), []);

  // Отображаемое значение и угол стрелки
  const display = useMemo(() => {
    if (phase === 'ping') {
      const ping = progress.pingMs ?? 0;
      return { value: progress.pingMs == null ? '—' : String(Math.round(ping)), unit: 'мс', frac: Math.min(1, ping / 200) };
    }
    if (phase === 'download' || phase === 'upload') {
      const v = progress.instantMbps;
      return { value: formatMbps(v), unit: 'Мбит/с', frac: fracFor(v) };
    }
    if (phase === 'done' && result) {
      return { value: formatMbps(result.downloadMbps), unit: 'Мбит/с', frac: fracFor(result.downloadMbps) };
    }
    return { value: '—', unit: 'Мбит/с', frac: 0 };
  }, [phase, progress, result]);

  const needleDeg = angleFor(display.frac);
  const progressPath = display.frac > 0.002 ? arcPath(START, angleFor(display.frac), R) : null;
  const trackPath = arcPath(START, START + SWEEP, R);

  const ping = phase === 'done' && result ? result.pingMs : progress.pingMs;
  const jitter = phase === 'done' && result ? result.jitterMs : progress.jitterMs;
  const down = phase === 'done' && result ? result.downloadMbps : progress.downloadMbps;
  const up = phase === 'done' && result ? result.uploadMbps : progress.uploadMbps;
  const verdict = result ? speedVerdict(result.downloadMbps) : null;

  return (
    <div className="space-y-5">
      {/* Шапка */}
      <div>
        <h1 className="text-2xl font-black tracking-tight">Скорость интернета</h1>
        <p className="text-sm text-tertiary mt-0.5">
          Замер пинга, скорости скачивания и отдачи. Результаты сохраняются локально.
        </p>
      </div>

      <div className="grid lg:grid-cols-5 gap-5 items-start">
        {/* ─────────── ИЗМЕРИТЕЛЬ ─────────── */}
        <div className="lg:col-span-3 surface rounded-3xl p-5 sm:p-7 flex flex-col items-center relative overflow-hidden">
          {/* мягкое свечение за шкалой */}
          <div
            aria-hidden
            className="pointer-events-none absolute left-1/2 top-24 -translate-x-1/2 w-72 h-72 rounded-full"
            style={{ background: 'radial-gradient(circle, rgb(var(--accent) / 0.16) 0%, transparent 70%)' }}
          />

          {/* Фаза */}
          <div
            className="relative chip mb-1"
            role="status"
            aria-live="polite"
          >
            {running && (
              <span className="w-2 h-2 rounded-full bg-accent animate-pulse" aria-hidden />
            )}
            {phase === 'done' && <CheckCircle2 className="w-3.5 h-3.5 text-success" aria-hidden />}
            {PHASE_LABEL[phase]}
          </div>

          {/* Шкала */}
          <svg
            viewBox="0 0 320 190"
            className="w-full max-w-[360px] select-none"
            role="img"
            aria-label={`Шкала скорости, текущее значение ${display.value} ${display.unit}`}
          >
            <defs>
              <linearGradient id="speedArc" x1="0%" y1="100%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="rgb(var(--accent))" stopOpacity="0.35" />
                <stop offset="55%" stopColor="rgb(var(--accent))" />
                <stop offset="100%" stopColor="rgb(var(--accent-2))" />
              </linearGradient>
              <filter id="arcGlow" x="-30%" y="-30%" width="160%" height="160%">
                <feDropShadow dx="0" dy="0" stdDeviation="6" floodColor="rgb(var(--accent))" floodOpacity="0.55" />
              </filter>
            </defs>

            {/* Дорожка */}
            <path d={trackPath} fill="none" stroke="rgb(var(--track) / var(--track-alpha))" strokeWidth="15" strokeLinecap="round" />
            {/* Прогресс */}
            {progressPath && (
              <path
                d={progressPath}
                fill="none"
                stroke="url(#speedArc)"
                strokeWidth="15"
                strokeLinecap="round"
                filter="url(#arcGlow)"
                style={{ transition: 'd 160ms linear' }}
              />
            )}

            {/* Деления */}
            {TICKS.map((t) => {
              const a = angleFor(fracFor(t.v));
              const p1 = point(a, R - 14);
              const p2 = point(a, R - 22);
              const pt = point(a, R - 34);
              return (
                <g key={t.v}>
                  <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="rgb(var(--text-3))" strokeWidth="1.4" strokeLinecap="round" opacity="0.7" />
                  <text
                    x={pt.x}
                    y={pt.y}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    fontSize="9.5"
                    fill="rgb(var(--text-3))"
                    className="tnum"
                  >
                    {t.label}
                  </text>
                </g>
              );
            })}

            {/* Стрелка */}
            <g
              style={{
                transform: `rotate(${needleDeg}deg)`,
                transformOrigin: `${CX}px ${CY}px`,
                transition: 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
            >
              <polygon
                points={`${CX},${CY - 80} ${CX + 3.2},${CY - 16} ${CX},${CY - 9} ${CX - 3.2},${CY - 16}`}
                fill="rgb(var(--text))"
                opacity="0.95"
              />
              <line x1={CX} y1={CY - 10} x2={CX} y2={CY + 12} stroke="rgb(var(--text))" strokeWidth="3" strokeLinecap="round" opacity="0.9" />
            </g>
            {/* Втулка */}
            <circle cx={CX} cy={CY} r="11" fill="rgb(var(--surface-3))" stroke="rgb(var(--border-strong-alpha))" strokeWidth="1.5" />
            <circle cx={CX} cy={CY} r="4.5" fill="rgb(var(--accent))" />
          </svg>

          {/* Цифры внутри дуги, под осью стрелки */}
          <div className="relative -mt-[86px] sm:-mt-[92px] flex flex-col items-center pointer-events-none select-none">
            <div className="text-6xl sm:text-7xl font-black tnum tracking-tight leading-none tabular-nums">
              {display.value}
            </div>
            <div className="text-xs font-semibold uppercase tracking-[0.18em] text-tertiary mt-1.5">
              {display.unit}
            </div>
          </div>

          {/* Детальные метрики */}
          <div className="grid grid-cols-4 gap-2 sm:gap-3 w-full mt-6">
            {[
              { icon: Activity, label: 'Пинг', value: ping != null ? `${Math.round(ping)}` : '—', unit: 'мс' },
              { icon: Waves, label: 'Джиттер', value: jitter != null ? jitter.toFixed(1) : '—', unit: 'мс' },
              { icon: ArrowDown, label: 'Скачивание', value: down != null ? formatMbps(down) : '—', unit: 'Мбит/с' },
              { icon: ArrowUp, label: 'Отдача', value: up != null ? formatMbps(up) : '—', unit: 'Мбит/с' },
            ].map(({ icon: Icon, label, value, unit }) => (
              <div key={label} className="surface-2 rounded-2xl px-2 py-2.5 text-center">
                <div className="flex items-center justify-center gap-1 text-tertiary">
                  <Icon className="w-3.5 h-3.5" aria-hidden />
                  <span className="text-[10px] font-semibold uppercase tracking-wider">{label}</span>
                </div>
                <div className="mt-1 text-base sm:text-lg font-bold tnum leading-none">{value}</div>
                <div className="text-[9px] text-tertiary mt-0.5">{unit}</div>
              </div>
            ))}
          </div>

          {/* Действие */}
          <div className="mt-6 flex items-center gap-3">
            {!running ? (
              <button onClick={handleStart} className="btn btn-primary !px-8 text-base">
                {phase === 'done' ? <RotateCcw className="w-5 h-5" /> : <Play className="w-5 h-5" />}
                {phase === 'done' ? 'Повторить замер' : 'Начать замер'}
              </button>
            ) : (
              <button onClick={handleCancel} className="btn btn-ghost">
                <X className="w-4 h-4" />
                Отменить
              </button>
            )}
          </div>

          {/* Итог */}
          {phase === 'done' && result && verdict && (
            <div className="rise mt-5 w-full rounded-2xl border border-success/30 bg-success/10 px-4 py-3 flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-success shrink-0 mt-0.5" aria-hidden />
              <div className="min-w-0">
                <div className="text-sm font-bold text-success">Проверка завершена</div>
                <p className="text-xs text-secondary mt-0.5 leading-snug">{verdict.label}</p>
                <div className="mt-1.5 flex items-center gap-2 text-[10px] text-tertiary">
                  {(() => {
                    const Src = SOURCE_META[result.source].icon;
                    return (
                      <span className="inline-flex items-center gap-1">
                        <Src className="w-3 h-3" /> Источник: {SOURCE_META[result.source].label}
                      </span>
                    );
                  })()}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* ─────────── ИСТОРИЯ ─────────── */}
        <div className="lg:col-span-2 surface rounded-3xl p-5 flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-bold uppercase tracking-wider text-secondary flex items-center gap-2">
              <Gauge className="w-4 h-4 text-accent" />
              История замеров
            </h2>
            {history.length > 0 && (
              <button
                onClick={() => {
                  clearSpeedHistory();
                  setHistory([]);
                  showToast('info', 'История замеров очищена');
                }}
                className="p-2 rounded-xl text-tertiary hover:text-danger hover:bg-danger/10 transition-colors"
                title="Очистить историю"
                aria-label="Очистить историю замеров"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>

          {history.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 gap-3">
              <div className="w-14 h-14 rounded-2xl bg-surface-2 flex items-center justify-center">
                <Gauge className="w-7 h-7 text-tertiary" />
              </div>
              <p className="text-sm text-tertiary max-w-[220px]">
                Замеров пока нет. Нажмите «Начать замер» — результат появится здесь.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-line -mx-1">
              {history.map((h) => {
                const date = new Date(h.date);
                const Src = SOURCE_META[h.source].icon;
                return (
                  <li key={h.id} className="px-1 py-3 flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-primary tnum">
                        {date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}
                        {' · '}
                        {date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-[11px] text-tertiary tnum">
                        <span>↓ {formatMbps(h.downloadMbps)}</span>
                        <span>↑ {formatMbps(h.uploadMbps)}</span>
                        <span>· {Math.round(h.pingMs)} мс</span>
                        <Src className="w-3 h-3 opacity-70" aria-hidden />
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-tertiary shrink-0" aria-hidden />
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
};

export default SpeedTestView;
