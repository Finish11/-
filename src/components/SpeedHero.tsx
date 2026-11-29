import React from 'react';
import { ArrowDown, ArrowUp, Activity } from 'lucide-react';
import {
  formatSpeedIn, speedUnitLabel, speedGaugeFraction, gaugeAutoCeiling, type GaugeCeiling, type SpeedDisplayUnit,
} from '../lib/speedTest';

/**
 * Главный блок замера в стиле Speedtest (Ookla):
 * кольцо с делениями и стрелкой, крупная цифра в центре, кнопка GO внутри
 * кольца и три метрики одной строкой внизу — загрузка, отдача, задержка.
 *
 * Почему отдельный компонент: прежний индикатор рисовал дугу без стрелки и
 * держал четыре карточки в сетке 2×2, из-за чего экран не читался как замер
 * скорости. Здесь композиция повторяет оригинал: одно кольцо, одна цифра,
 * три равные колонки под ним.
 */

export interface SpeedHeroResult {
  downloadMbps: number;
  uploadMbps: number;
  pingMs: number | null;
  error?: string;
  ok: boolean;
}

interface SpeedHeroProps {
  idle: boolean;
  running: boolean;
  mbps: number;
  scaleMbps: number;
  ceiling: GaugeCeiling;
  unit: SpeedDisplayUnit;
  phase: string;
  direction?: string;
  /** null — замера ещё не было */
  result: SpeedHeroResult | null;
  /** Строка сверху: оператор · точка замера */
  connectionLine: string;
  onStart: () => void;
  onStop: () => void;
}

const VIEW = 260;
const CENTER = VIEW / 2;
const RADIUS = 104;
const THICK = 10;
/** Кольцо Ookla: разрыв снизу, дуга идёт через верх. */
const START_ANGLE = 135;
const SWEEP = 270;

const polar = (deg: number, radius: number) => {
  const rad = (deg * Math.PI) / 180;
  return { x: CENTER + radius * Math.cos(rad), y: CENTER + radius * Math.sin(rad) };
};

const arcPath = (from: number, to: number, radius: number) => {
  const a = polar(from, radius);
  const b = polar(to, radius);
  return `M ${a.x} ${a.y} A ${radius} ${radius} 0 ${Math.abs(to - from) > 180 ? 1 : 0} 1 ${b.x} ${b.y}`;
};

const Metric: React.FC<{
  icon: React.ReactNode;
  label: string;
  value: string;
  unit: string;
  active: boolean;
  tone: string;
}> = ({ icon, label, value, unit, active, tone }) => (
  <div className="flex-1 min-w-0 text-center">
    <div className="flex items-center justify-center gap-1 text-[10.5px] font-bold uppercase tracking-wide"
      style={{ color: active ? tone : 'var(--text-muted)' }}>
      <span style={{ color: tone }}>{icon}</span>
      {label}
    </div>
    <div className="mt-1 flex items-baseline justify-center gap-1 tabular-nums">
      <span className="font-black leading-none" style={{ fontSize: 26, letterSpacing: '-0.03em', color: active ? 'var(--text)' : 'var(--text-dim)' }}>
        {value}
      </span>
      <span className="text-[10px] font-bold uppercase" style={{ color: 'var(--text-muted)' }}>{unit}</span>
    </div>
  </div>
);

export const SpeedHero: React.FC<SpeedHeroProps> = ({
  idle, running, mbps, scaleMbps, ceiling, unit, phase, direction, result, connectionLine, onStart, onStop,
}) => {
  const scale = ceiling === 'auto' ? gaugeAutoCeiling(scaleMbps) : ceiling;
  const fraction = running ? speedGaugeFraction(mbps, scale) : 0;
  const hasError = Boolean(result && !result.ok);
  const angle = START_ANGLE + SWEEP * fraction;
  const tip = polar(angle, RADIUS - THICK - 8);
  const hub = polar(angle, 14);

  const live = formatSpeedIn(mbps, unit);
  const shownDownload = result?.ok ? formatSpeedIn(result.downloadMbps, unit) : '—';
  const shownUpload = result?.ok ? formatSpeedIn(result.uploadMbps, unit) : '—';
  const shownPing = result?.ok && result.pingMs != null ? String(Math.round(result.pingMs)) : '—';

  return (
    <div className="rounded-3xl border p-4" style={{ borderColor: 'var(--line)', background: 'var(--surface)' }}>
      {/* Верхняя строка как в Ookla: где замеряем */}
      <div className="flex items-center justify-center gap-1.5 text-[11.5px] font-semibold"
        style={{ color: 'var(--text-muted)' }}>
        <span className="truncate">{connectionLine}</span>
      </div>

      <div className="relative mx-auto mt-1" style={{ maxWidth: 268 }}>
        <svg viewBox={`0 0 ${VIEW} ${VIEW}`} className="w-full block" role="img"
          aria-label={idle ? 'Спидометр, замер не начат'
            : `Скорость ${live} ${speedUnitLabel(unit)}${hasError ? `, ошибка: ${result?.error || ''}` : ''}`}>
          <defs>
            <linearGradient id="ookla-arc" x1="0" y1="1" x2="1" y2="0">
              <stop offset="0%" stopColor="rgb(var(--accent-2))" />
              <stop offset="55%" stopColor="rgb(var(--accent))" />
              <stop offset="100%" stopColor="rgb(var(--accent))" stopOpacity="0.65" />
            </linearGradient>
          </defs>

          {/* Дорожка кольца */}
          <path d={arcPath(START_ANGLE, START_ANGLE + SWEEP, RADIUS)} fill="none"
            stroke="var(--surface-2)" strokeWidth={THICK} strokeLinecap="round" />

          {/* Пройденная часть */}
          {running && !hasError && (
            <path d={arcPath(START_ANGLE, angle, RADIUS)} fill="none" stroke="url(#ookla-arc)"
              strokeWidth={THICK} strokeLinecap="round" />
          )}

          {/* Деления: каждое пятое длиннее */}
          {Array.from({ length: 55 }, (_, i) => {
            const t = i / 54;
            const deg = START_ANGLE + SWEEP * t;
            const long = i % 5 === 0;
            const a = polar(deg, RADIUS + THICK / 2 + 4);
            const b = polar(deg, RADIUS + THICK / 2 + (long ? 12 : 8));
            const passed = running && t <= fraction;
            return (
              <line key={`t${i}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                stroke={passed ? 'rgb(var(--accent))' : 'var(--text-muted)'}
                strokeOpacity={passed ? 0.95 : long ? 0.5 : 0.26}
                strokeWidth={long ? 1.7 : 1} strokeLinecap="round" />
            );
          })}

          {/* Стрелка с осью — главное отличие от прежнего индикатора */}
          {running && !hasError && (
            <>
              <line x1={CENTER} y1={CENTER} x2={tip.x} y2={tip.y}
                stroke="rgb(var(--accent))" strokeWidth={3} strokeLinecap="round" />
              <circle cx={hub.x} cy={hub.y} r={9} fill="rgb(var(--accent) / 0.18)" />
              <circle cx={hub.x} cy={hub.y} r={5} fill="rgb(var(--accent))" />
            </>
          )}
        </svg>

        {/* Центр кольца: GO до старта, цифра во время и после замера */}
        <div className="absolute inset-0 flex flex-col items-center justify-center px-12 text-center"
          style={{ paddingTop: '4%' }}>
          {idle ? (
            <button
              type="button"
              onClick={onStart}
              className="grid place-items-center rounded-full font-black uppercase tap"
              style={{
                width: 112, height: 112, fontSize: 26, letterSpacing: '0.06em',
                color: '#04140d',
                background: 'linear-gradient(160deg, rgb(var(--accent)), rgb(var(--accent-2)))',
              }}
            >
              Go
            </button>
          ) : (
            <>
              <span className="font-black leading-none tabular-nums"
                style={{ fontSize: 64, letterSpacing: '-0.05em', color: hasError ? 'rgb(var(--danger))' : 'var(--text)' }}>
                {hasError ? '—' : live}
              </span>
              <span className="mt-1 text-[11px] font-bold uppercase tracking-[0.12em]"
                style={{ color: 'var(--text-muted)' }}>
                {speedUnitLabel(unit)}
              </span>
              <span className="mt-1.5 text-[11px] font-bold"
                style={{ color: hasError ? 'rgb(var(--danger))' : 'rgb(var(--accent))' }}>
                {hasError ? 'замер не состоялся' : phase}
              </span>
              {running && direction && (
                <span className="text-[10px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                  {direction === 'upload' ? '↑ отдача' : '↓ загрузка'}
                </span>
              )}
            </>
          )}
        </div>
      </div>

      {/* Три метрики одной строкой — как в Ookla */}
      <div className="mt-1 flex items-stretch divide-x" style={{ borderColor: 'var(--line)' }}>
        <Metric icon={<ArrowDown className="w-3.5 h-3.5" />} label="Загрузка" value={shownDownload}
          unit={speedUnitLabel(unit)} tone="rgb(var(--accent))"
          active={running ? direction === 'download' : Boolean(result?.ok)} />
        <Metric icon={<ArrowUp className="w-3.5 h-3.5" />} label="Отдача" value={shownUpload}
          unit={speedUnitLabel(unit)} tone="rgb(var(--success))"
          active={running ? direction === 'upload' : Boolean(result?.ok)} />
        <Metric icon={<Activity className="w-3.5 h-3.5" />} label="Задержка" value={shownPing}
          unit="мс" tone="rgb(var(--accent-2))"
          active={running ? direction === 'ping' : Boolean(result?.ok)} />
      </div>

      {/* Кнопка остановки — отдельно, чтобы не занимать центр кольца */}
      {running && (
        <button
          type="button"
          onClick={onStop}
          className="mt-3 w-full rounded-2xl py-2.5 text-[12px] font-bold uppercase tracking-wide tap"
          style={{ border: '1px solid var(--line)', color: 'var(--text-dim)', background: 'var(--surface-2)' }}
        >
          Остановить
        </button>
      )}
    </div>
  );
};
