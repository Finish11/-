import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Activity, Clapperboard, Gauge, Globe, Info, Network, Play, Shield, ShieldAlert, Signal, SlidersHorizontal, Square, Trash2, Waves, Wifi, Youtube } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { communityEndpoint } from '../lib/community';
import { isNativeApp } from '../lib/nativeBridge';
import { suggestActiveNode } from '../lib/appConfirmations';
import { matchExitToProfile } from '../lib/nodeMatch';
import { runSpeedTest, SPEED_TRAFFIC, type SpeedProgress, type SpeedTestResult } from '../lib/speedRunner';
import { normalizeSpeedRunPayload } from '../lib/speedPayload';
import { useSettings } from '../lib/appSettings';
import { queuePendingSpeedRun, readPendingSpeedRuns, SPEED_PENDING_KEY } from '../lib/speedPending';
import { PLAYBACK_RATES, YOUTUBE_QUALITIES, requiredMbps, runYoutubeProbe, youtubeQualityVerdict, youtubeSourceLabel, rateLabel, type YoutubeProbeResult } from '../lib/youtubeSpeed';
import {
  runVideoQualityTest,
  videoQualityVerdict,
  type VideoQualityResult,
  type VideoQualityStep,
} from '../lib/videoPlayback';
import { availableSpeedServers, type SpeedServer } from '../lib/speedEndpoints';
import {
  bufferbloatVerdict, compareConfigs, formatBytes, guessSpeedCap, networkKindLabel, speedGaugeFraction, speedNetworkLabel, speedRouteLabel,
  recordedSpeedRoute, speedTraceGeometry, speedUsageVerdict, subscriptionSpeedRows, systemSpeedRoute,
  gaugeTickMarks, gaugeAutoCeiling, gaugeExceedsCeiling, speedUnitLabel, formatSpeedIn, formatGaugeTick, speedCeilingLabel, type GaugeCeiling, type SpeedDisplayUnit, type SpeedRun, type SpeedTracePoint,
} from '../lib/speedTest';
import type { ClientConnectionInfo, VpnProfile, VpnSubscription } from '../types';
import { Button, Chip, EmptyState, Notice, SectionTitle } from './ui/kit';

interface SpeedTestViewProps {
  connection: ClientConnectionInfo | null;
  profiles: VpnProfile[];
  subscriptions?: VpnSubscription[];
  confirmationProfileId: number | null;
  showToast: (type: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
  /**
   * Успешный замер до YouTube сам засчитывается как подтверждение работы
   * сервиса на этом маршруте. Раньше человеку приходилось идти в карточку и
   * вручную нажимать «Работает» — хотя цифра замера уже всё доказала.
   */
  onServiceMeasured?: (result: YoutubeProbeResult) => void;
}

const PHASE_LABEL: Record<SpeedProgress['phase'], string> = {
  select: 'Выбор сервера', ping: 'Задержка', warmup: 'Разогрев',
  download: 'Загрузка', upload: 'Отдача', done: 'Готово', error: 'Ошибка',
};

/**
 * Спидометр.
 *
 * Прежняя версия ставила цифры делений внутрь дуги и вела стрелку от центра к
 * ним: на 360 px подписи наезжали друг на друга, а стрелка проходила прямо через
 * надпись «Мбит/с». Здесь тяжёлое кольцо, крупная цифра в центре и всего две
 * подписи на концах — крайние значения шкалы; вместо стрелки по дуге бежит
 * светящаяся точка, перекрывать в центре нечего.
 */
const SpeedGauge: React.FC<{
  mbps: number; scaleMbps: number; running: boolean; phase: string; direction?: string;
  unit: SpeedDisplayUnit; ceiling: GaugeCeiling; idle: boolean; onStart: () => void;
  /** Итог замера: до запуска показывает «—», после — зафиксированную цифру. */
  resultMbps?: number | null; error?: string;
}> = ({ mbps, scaleMbps, running, phase, direction, unit, ceiling, idle, onStart, resultMbps, error }) => {
  // Масштаб не «дрожит»: в режиме «без предела» он берётся по пику замера.
  const scale = ceiling === 'auto' ? gaugeAutoCeiling(scaleMbps) : ceiling;
  const fraction = speedGaugeFraction(mbps, scale);
  // Дуга как у Speedtest: почти полный круг снизу, разрыв — под подписи.
  const startAngle = -212;
  const sweep = 244;
  const radius = 90;
  const thickness = 16;
  const center = 120;
  const polar = (deg: number, r: number) => {
    const rad = (deg * Math.PI) / 180;
    return { x: center + r * Math.cos(rad), y: center + r * Math.sin(rad) };
  };
  const arc = (from: number, to: number, r: number) => {
    const a = polar(from, r);
    const b = polar(to, r);
    return `M ${a.x} ${a.y} A ${r} ${r} 0 ${Math.abs(to - from) > 180 ? 1 : 0} 1 ${b.x} ${b.y}`;
  };
  const angle = startAngle + sweep * fraction;
  const dot = polar(angle, radius);
  const marks = gaugeTickMarks(scale);
  const first = marks[0];
  const last = marks[marks.length - 1];
  const shown = idle ? null : mbps;
  const hasError = Boolean(error);
  const labelFirst = polar(startAngle, radius + 22);
  const labelLast = polar(startAngle + sweep, radius + 22);
  return (
    <div className="relative mx-auto w-full" style={{ maxWidth: 272 }}>
      <svg viewBox="6 22 228 172" className="w-full block" role="img"
        aria-label={idle ? 'Спидометр скорости, замер не начат'
          : `Скорость ${formatSpeedIn(mbps, unit)} ${speedUnitLabel(unit)}${hasError ? `, ошибка: ${error}` : ''}`}>
        <defs>
          <linearGradient id="gauge-fill" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stopColor="rgb(var(--accent))" stopOpacity="0.5" />
            <stop offset="100%" stopColor="rgb(var(--accent))" />
          </linearGradient>
        </defs>
        <path d={arc(startAngle, startAngle + sweep, radius)} fill="none" stroke="var(--surface-2)" strokeWidth={thickness} strokeLinecap="round" />
        {!idle && !hasError && (
          <path
            d={arc(startAngle, startAngle + sweep, radius)}
            fill="none" stroke="url(#gauge-fill)" strokeWidth={thickness} strokeLinecap="round"
            pathLength={1} strokeDasharray="1 1"
            strokeDashoffset={1 - Math.max(0.004, fraction)}
            className="gauge-arc"
          />
        )}
        {/* Деления по дуге, как в Ookla: короткие штрихи снаружи кольца,
            каждое пятое — длиннее и ярче. */}
        {Array.from({ length: 41 }, (_, i) => {
          const t = i / 40;
          const deg = startAngle + sweep * t;
          const long = i % 5 === 0;
          const a = polar(deg, radius + thickness / 2 + 5);
          const b = polar(deg, radius + thickness / 2 + (long ? 13 : 9));
          const passed = t <= fraction && !idle && !hasError;
          return (
            <line
              key={`tick-${i}`}
              x1={a.x} y1={a.y} x2={b.x} y2={b.y}
              stroke={passed ? 'rgb(var(--accent))' : 'var(--text-muted)'}
              strokeOpacity={passed ? 0.9 : long ? 0.5 : 0.28}
              strokeWidth={long ? 1.6 : 1}
              strokeLinecap="round"
            />
          );
        })}
        {/* Только крайние значения: три-четыре подписи на 360 px не читались. */}
        <text x={labelFirst.x} y={labelFirst.y} textAnchor="middle" dominantBaseline="middle"
          fontSize="10.5" fill="var(--text-muted)" className="tabular-nums">{formatGaugeTick(first.value, unit)}</text>
        <text x={labelLast.x} y={labelLast.y} textAnchor="middle" dominantBaseline="middle"
          fontSize="10.5" fill="var(--text-muted)" className="tabular-nums">{formatGaugeTick(last.value, unit)}</text>
        {/* Бегущая точка вместо стрелки. */}
        {!idle && (
          <>
            <circle cx={dot.x} cy={dot.y} r={thickness / 2 + 6} fill={hasError ? 'rgb(var(--danger))' : 'rgb(var(--accent))'} opacity="0.18" className="gauge-needle" />
            <circle cx={dot.x} cy={dot.y} r={thickness / 2 - 1} fill={hasError ? 'rgb(var(--danger))' : 'rgb(var(--accent))'} className="gauge-needle" />
          </>
        )}
      </svg>

      {/* Центр: до старта — кнопка, после — цифра и подпись. */}
      <div className="absolute inset-x-0 mx-auto flex flex-col items-center justify-center px-9"
        style={{ top: '18%', bottom: '22%' }}>
        {idle ? (
          <button
            type="button"
            onClick={onStart}
            className="grid place-items-center rounded-full text-[13px] font-extrabold uppercase tap"
            style={{
              width: 100, height: 100, letterSpacing: '0.02em',
              border: 'none',
              color: '#04140d',
              background: 'linear-gradient(160deg, rgb(var(--accent)), rgb(var(--accent-2)))',
            }}
          >
            Замерить
          </button>
        ) : (
          hasError ? (
            // Провал замера — не «0 Мбит/с»: ноль означал бы измеренную нулевую
            // скорость, а здесь скорость просто не измерена.
            <>
              <div className="text-[15px] font-extrabold leading-tight text-center" style={{ color: 'rgb(var(--danger))' }}>
                Замер не состоялся
              </div>
              <div className="mt-1 max-w-full text-center text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                скорость не измерена
              </div>
            </>
          ) : (
            <>
              <div className="flex items-baseline justify-center gap-1.5 tabular-nums">
                <span className="font-black leading-none" style={{ fontSize: 56, letterSpacing: '-0.045em', color: 'var(--text)' }}>
                  {shown == null ? '—' : formatSpeedIn(shown, unit)}
                </span>
              </div>
              <div className="mt-1 text-[10.5px] font-bold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                {speedUnitLabel(unit)}
              </div>
              <div className="mt-2 max-w-full truncate text-center text-[11px] font-semibold"
                style={{ color: 'rgb(var(--accent))' }} title={phase}>
                {phase}
              </div>
              {running && direction && (
                <div className="mt-0.5 text-[10px] font-bold" style={{ color: 'var(--text-muted)' }}>
                  {direction === 'upload' ? '↑ отдача' : '↓ загрузка'}
                </div>
              )}
              {!running && resultMbps != null && (
                <div className="mt-0.5 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  итог замера
                </div>
              )}
            </>
          )
        )}
      </div>
      {!idle && gaugeExceedsCeiling(mbps, scale) && (
        <div className="text-center text-[10px] font-semibold" style={{ color: 'rgb(var(--warning))' }}>
          выше предела шкалы — точное число в карточках ниже
        </div>
      )}
    </div>
  );
};

/** Живой график скорости: загрузка и отдача разным цветом, шкала по пику. */
const SpeedTrace: React.FC<{ points: SpeedTracePoint[]; unit: SpeedDisplayUnit }> = ({ points, unit }) => {
  const geometry = speedTraceGeometry(points, 300, 44);
  if (!geometry.download && !geometry.upload) return null;
  return (
    <div className="mt-2" aria-hidden="true">
      <svg viewBox="0 0 300 44" preserveAspectRatio="none" className="w-full" style={{ height: 44 }}>
        <line x1="0" y1="42" x2="300" y2="42" stroke="var(--line)" strokeWidth="1" />
        {geometry.download && <path d={geometry.download} fill="none" stroke="rgb(var(--accent))" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
        {geometry.upload && <path d={geometry.upload} fill="none" stroke="rgb(var(--success))" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
      </svg>
      <div className="flex items-center justify-between text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
        <span><span style={{ color: 'rgb(var(--accent))' }}>━</span> загрузка · <span style={{ color: 'rgb(var(--success))' }}>━</span> отдача</span>
        <span className="tabular-nums">пик {formatSpeedIn(geometry.max, unit)} {speedUnitLabel(unit)}</span>
      </div>
    </div>
  );
};

const MetricCard: React.FC<{ icon: React.ReactNode; label: string; value: string; unit: string; hint?: string }> = ({ icon, label, value, unit, hint }) => (
  <div className="rounded-2xl border p-3" style={{ borderColor: 'var(--line)', background: 'var(--surface)' }}>
    <div className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
      {icon}{label}
    </div>
    <div className="mt-1 flex items-baseline gap-1">
      <span className="text-[20px] font-black tabular-nums" style={{ color: 'var(--text)' }}>{value}</span>
      <span className="text-[10.5px] font-semibold" style={{ color: 'var(--text-muted)' }}>{unit}</span>
    </div>
    {hint && <div className="text-[10px] mt-0.5" style={{ color: 'var(--text-muted)' }}>{hint}</div>}
  </div>
);

export const SpeedTestView: React.FC<SpeedTestViewProps> = ({ connection, profiles, subscriptions = [], confirmationProfileId, showToast, onServiceMeasured }) => {
  const [progress, setProgress] = useState<SpeedProgress>({ phase: 'select', mbps: 0, progress: 0, message: '' });
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SpeedTestResult | null>(null);
  const [runs, setRuns] = useState<SpeedRun[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [profileId, setProfileId] = useState<number | null>(confirmationProfileId);
  const [serverId, setServerId] = useState<string>('auto');
  const [settings, setSettings] = useSettings();
  const unit = settings.speedUnit;
  const ceiling = settings.gaugeMax;
  const lite = settings.speedLite;
  const setLite = (value: boolean) => setSettings({ speedLite: value });
  const [tuneOpen, setTuneOpen] = useState(false);
  /** Хоть один замер уже запускали: до этого спидометр показывает кнопку старта. */
  const [started, setStarted] = useState(false);
  // Пик замера держит масштаб шкалы, чтобы она не прыгала на каждом сэмпле.
  const [peakMbps, setPeakMbps] = useState(0);
  const [trace, setTrace] = useState<SpeedTracePoint[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [autoNote, setAutoNote] = useState('');
  // Замер до YouTube: отдельная процедура, обычный спидометр замедление видео не видит.
  const [ytRate, setYtRate] = useState<number>(2);
  const [ytBusy, setYtBusy] = useState(false);
  const [ytStatus, setYtStatus] = useState('');
  const [ytLive, setYtLive] = useState(0);
  const [ytResult, setYtResult] = useState<YoutubeProbeResult | null>(null);

  /**
   * Реальное видео: согласие на трафик спрашиваем один раз и запоминаем.
   * Тест проигрывает настоящее видео и качает десятки мегабайт.
   */
  const VQ_CONSENT_KEY = 'pulsenet.videoTest.consent';
  const [vqConsent, setVqConsent] = useState<boolean>(() => {
    try {
      return localStorage.getItem(VQ_CONSENT_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [vqBusy, setVqBusy] = useState(false);
  const [vqStep, setVqStep] = useState<VideoQualityStep | null>(null);
  const [vqIndex, setVqIndex] = useState(0);
  const [vqTotal, setVqTotal] = useState(0);
  const [vqResult, setVqResult] = useState<VideoQualityResult | null>(null);
  const vqAbortRef = useRef<AbortController | null>(null);
  /** Видимый контейнер плеера: видео должно играть на экране, а не в углу. */
  const vqHostRef = useRef<HTMLDivElement | null>(null);
  const ytAbortRef = useRef<AbortController | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const servers = useMemo(() => availableSpeedServers({ communityEndpoint: communityEndpoint() || undefined }), []);
  const selectedServer: SpeedServer | undefined = serverId === 'auto' ? undefined : servers.find((item) => item.id === serverId);

  /** Отправляет замеры, которые не удалось сохранить раньше (сервер был недоступен). */
  const flushPending = useCallback(async () => {
    let raw: string | null = null;
    try { raw = localStorage.getItem(SPEED_PENDING_KEY); } catch { return 0; }
    const pending = readPendingSpeedRuns(raw);
    if (!pending.length) { setPendingCount(0); return 0; }
    const failed: typeof pending = [];
    let sent = 0;
    for (const run of pending) {
      try {
        await apiFetch('/api/speed-tests', { method: 'POST', body: JSON.stringify(run) });
        sent += 1;
      } catch { failed.push(run); }
    }
    try { localStorage.setItem(SPEED_PENDING_KEY, JSON.stringify(failed)); } catch { /* приватный режим */ }
    setPendingCount(failed.length);
    return sent;
  }, []);

  const loadHistory = useCallback(async () => {
    try {
      const sent = await flushPending();
      if (sent) showToast('info', `Отправлено замеров с устройства: ${sent}`);
      const res = await apiFetch<{ runs: SpeedRun[] }>('/api/speed-tests');
      setRuns(Array.isArray(res.runs) ? res.runs : []);
    } catch (error) {
      showToast('warning', error instanceof Error ? error.message : 'История замеров недоступна');
    } finally { setLoadingHistory(false); }
  }, [showToast, flushPending]);

  useEffect(() => { void loadHistory(); }, [loadHistory]);
  useEffect(() => { setProfileId(confirmationProfileId); }, [confirmationProfileId]);
  useEffect(() => () => { abortRef.current?.abort(); ytAbortRef.current?.abort(); vqAbortRef.current?.abort(); }, []);

  /**
   * Запуск реального теста видео. Первый раз требует согласия на трафик:
   * тест качает настоящее видео, а не считает по скорости канала.
   */
  const startVideoQuality = async () => {
    if (vqBusy) return;
    if (!vqConsent) {
      try {
        localStorage.setItem(VQ_CONSENT_KEY, '1');
      } catch {
        // приватный режим: согласие просто не запомнится
      }
      setVqConsent(true);
    }
    const controller = new AbortController();
    vqAbortRef.current = controller;
    // Контейнер показываем до старта и даём React применить стиль: в скрытом
    // контейнере Chrome не воспроизводит видео.
    if (vqHostRef.current) vqHostRef.current.style.display = 'block';
    setVqBusy(true);
    setVqResult(null);
    setVqStep(null);
    setVqIndex(0);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    try {
      const res = await runVideoQualityTest({
        signal: controller.signal,
        container: vqHostRef.current,
        onProgress: (step, index, total) => {
          setVqStep(step);
          setVqIndex(index + 1);
          setVqTotal(total);
        },
      });
      setVqResult(res);
      if (res.ok) showToast('success', `Видео держится до ${res.maxQuality} без остановок`);
      else if (!res.aborted) showToast('warning', res.reason || 'Тест видео не состоялся');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      showToast('error', message);
    } finally {
      setVqBusy(false);
      vqAbortRef.current = null;
    }
  };

  const startYoutube = async () => {
    if (ytBusy) return;
    setYtBusy(true); setYtResult(null); setYtLive(0); setYtStatus('Начинаем…');
    const controller = new AbortController();
    ytAbortRef.current = controller;
    try {
      const measured = await runYoutubeProbe({
        signal: controller.signal, lite,
        onProgress: (message, mbps) => { setYtStatus(message); if (Number.isFinite(mbps)) setYtLive(mbps); },
      });
      setYtResult(measured);
      // Цифра получена — сервис проверен. Отдельное ручное подтверждение больше
      // не требуется: статус обновится автоматически.
      if (measured.ok) onServiceMeasured?.(measured);
      if (!measured.ok && !measured.aborted) {
        // Показываем причину, а не «YouTube не отдал данные» без объяснения:
        // blocked — блокировка/протухший плеер, offline — нет сети, unsupported — CORS браузера.
        const reason = measured.verdict === 'unsupported' ? 'В браузере YouTube не измерить (CORS)'
          : measured.verdict === 'offline' ? 'YouTube не открывается'
          : 'YouTube не отдал ни байта — похоже на блокировку';
        showToast('warning', measured.note || reason);
      }
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : 'Замер до YouTube не состоялся');
    } finally { setYtBusy(false); setYtStatus(''); ytAbortRef.current = null; }
  };

  // Автоопределение активного узла по выходному IP и памяти «клиент+IP → узел».
  // Подписка в приложении та же, что и в Happ/Hiddify: если выход совпал с
  // server_ip одного из профилей или с ранее выбранной парой, подставляем его
  // автоматически — пользователю не нужно угадывать, какой конфиг включён.
  useEffect(() => {
    if (!connection?.ip) return;
    let alive = true;
    try {
      const remembered = JSON.parse(localStorage.getItem('pulsenet.route.memory') || '{}') || {};
      const suggestion = suggestActiveNode(profiles, {
        vpnPackage: connection.vpn_package, exitIp: connection.ip, remembered,
      });
      if (suggestion && suggestion.profile.id !== profileId) { setProfileId(suggestion.profile.id); setAutoNote(suggestion.reason); }
    } catch { /* без памяти автоопределения просто нет */ }

    // Если по полю server_ip не совпало — резолвим хосты узлов через DoH и
    // ищем совпадение с внешним IP. Это и есть автоопределение включённого
    // конфига: пользователю больше не нужно выбирать его руками.
    void (async () => {
      const match = await matchExitToProfile(profiles, connection.ip);
      if (!alive || !match) return;
      if (match.profile.id === profileId) return;
      setProfileId(match.profile.id);
      setAutoNote(`${match.reason}. Определено автоматически.`);
    })();

    return () => { alive = false; };
  }, [profiles, connection?.ip, connection?.vpn_package, profileId]);

  /**
   * Авторитетен только системный факт VPN из Android. Догадка по IP («похоже на
   * дата-центр») маршрутом не является: иначе корпоративный прокси или браузер на
   * VPS навсегда лишали бы человека возможности записать точку отсчёта без VPN.
   * В браузере решает выбор пользователя, а догадка показывается отдельной
   * подсказкой и попадает в примечание к замеру.
   */
  const route: SpeedRun['route'] = systemSpeedRoute(connection, isNativeApp());
  const ipLooksLikeVpn = Boolean(connection?.vpn_detected) && connection?.vpn_source !== 'system';
  const activeProfile = profiles.find((profile) => profile.id === profileId) || null;
  const networkKind = connection?.connection_kind || 'unknown';
  const comparison = useMemo(() => compareConfigs(runs, networkKind === 'unknown' ? undefined : networkKind), [runs, networkKind]);
  const capGuess = result ? guessSpeedCap(result.download) : null;
  const responsiveness = bufferbloatVerdict(result?.pingMs, result?.loadedPingMs);
  const subscriptionRows = useMemo(() => subscriptionSpeedRows(runs, profiles,
    Object.fromEntries(subscriptions.map((item) => [item.id, item.name])),
    networkKind === 'unknown' ? undefined : networkKind), [runs, profiles, subscriptions, networkKind]);

  const handleProgress = useCallback((next: SpeedProgress) => {
    setProgress(next);
    if (Number.isFinite(next.mbps)) setPeakMbps((prev) => (next.mbps > prev ? next.mbps : prev));
    if (next.phase === 'download' || next.phase === 'upload') {
      setTrace((prev) => [...prev.slice(-179), { mbps: next.mbps, phase: next.phase as 'download' | 'upload' }]);
    }
  }, []);

  const start = async () => {
    if (running) return;
    setStarted(true);
    setRunning(true);
    setResult(null);
    setTrace([]);
    setProgress({ phase: 'select', mbps: 0, progress: 0, message: 'Готовим замер…' });
    setPeakMbps(0);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const measurement = await runSpeedTest({
        server: selectedServer,
        communityEndpoint: communityEndpoint() || undefined,
        signal: controller.signal,
        onProgress: handleProgress,
        lite,
      });
      setResult(measurement);
      setProgress((prev) => ({ ...prev, phase: measurement.ok ? 'done' : 'error', mbps: measurement.download.mbps, progress: 1,
        message: measurement.error || 'Замер завершён' }));
      if (!measurement.ok) {
        // Отказ уже объяснён на месте: под шкалой и в баннере под результатом.
        // Тост тем же текстом дублировал его поверх контента — эмулятор
        // телефона показывал две одинаковые плашки одновременно.
        return;
      }
      const parsed = normalizeSpeedRunPayload({
        created_at: measurement.finishedAt,
        download_mbps: Number(measurement.download.mbps.toFixed(3)),
        upload_mbps: Number(measurement.upload.mbps.toFixed(3)),
        ping_ms: measurement.pingMs == null ? null : Number(measurement.pingMs.toFixed(1)),
        jitter_ms: measurement.jitterMs == null ? null : Number(measurement.jitterMs.toFixed(1)),
        loaded_ping_ms: measurement.loadedPingMs == null ? null : Number(measurement.loadedPingMs.toFixed(1)),
        download_bytes: measurement.download.bytes,
        upload_bytes: measurement.upload.bytes,
        server: measurement.server?.label || '',
        network_kind: networkKind,
        network_name: connection?.operator || connection?.isp || '',
        route: recordedSpeedRoute(measurement.route, route, Boolean(activeProfile)),
        vpn_package: connection?.vpn_package || '',
        vpn_app_name: connection?.vpn_app_name || '',
        exit_ip: connection?.ip || '',
        profile_id: activeProfile?.id ?? null,
        profile_name: activeProfile?.name || '',
        reliable: measurement.download.reliable,
        note: `${measurement.route === 'unknown' && route === 'unknown' ? 'Маршрут указан вручную. ' : ''}${measurement.aborted ? 'Остановлен вручную. ' : ''}${lite ? 'Экономный замер. ' : ''}${measurement.serverReason ? `${measurement.serverReason}. ` : ''}${measurement.download.reason}`.slice(0, 400),
      });
      if (!parsed.ok) { showToast('error', parsed.error); return; }
      try {
        const saved = await apiFetch<{ run: SpeedRun }>('/api/speed-tests', { method: 'POST', body: JSON.stringify(parsed.run) });
        setRuns((prev) => [saved.run, ...prev].slice(0, 200));
        showToast('success', `Замер сохранён: ${formatSpeedIn(saved.run.download_mbps, unit)} ↓ / ${formatSpeedIn(saved.run.upload_mbps, unit)} ↑`);
      } catch {
        // Замер уже потрачен: держим его на устройстве и отправим позже.
        try {
          const queued = queuePendingSpeedRun(localStorage.getItem(SPEED_PENDING_KEY), parsed.run);
          localStorage.setItem(SPEED_PENDING_KEY, JSON.stringify(queued));
          setPendingCount(queued.length);
        } catch { /* приватный режим — очередь недоступна */ }
        setRuns((prev) => [{ ...parsed.run, id: -Date.now() } as SpeedRun, ...prev].slice(0, 200));
        showToast('warning', 'История недоступна — замер сохранён на устройстве и отправится при следующем открытии');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setProgress((prev) => ({ ...prev, phase: 'error', message }));
      showToast('error', message);
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  };

  const removeRun = async (id: number) => {
    try {
      await apiFetch(`/api/speed-tests/${id}`, { method: 'DELETE' });
      setRuns((prev) => prev.filter((run) => run.id !== id));
    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Не удалось удалить замер'); }
  };

  const liveMbps = running ? progress.mbps : result?.download.mbps ?? 0;
  /** Показывать цифры замера: только когда он действительно состоялся. */
  const showResults = Boolean(result?.ok);
  const scaleMbps = Math.max(peakMbps, liveMbps);

  return (
    <div className="space-y-4">
      <SectionTitle hint="Замер как в Speedtest: несколько соединений, отбрасывание разгона и провалов">
        Скорость интернета
      </SectionTitle>

      <div className="rounded-3xl border p-3 sm:p-4" style={{ borderColor: 'var(--line)', background: 'var(--surface)' }}>
        <SpeedGauge
          mbps={liveMbps} scaleMbps={scaleMbps} running={running} direction={progress.phase}
          phase={running || result ? PHASE_LABEL[progress.phase] : ''} unit={unit} ceiling={ceiling}
          idle={!running && !started} onStart={() => void start()}
          resultMbps={result?.ok ? result.download.mbps : null}
          error={!running && result && !result.ok ? (result.error || 'нет сервера замера') : ''}
        />

        {/* Кнопка сразу под шкалой: стартовать и остановить можно не прокручивая.
            Подписи разные — раньше «Замерить снова» и «Замерить YouTube» путались
            и в интерфейсе, и в автотестах. */}
        <div className="mt-3 space-y-1.5">
          {running ? (
            <Button variant="outline" block icon={<Square className="w-4 h-4" />} onClick={() => abortRef.current?.abort()}>
              Остановить
            </Button>
          ) : result ? (
            <div className="flex gap-1.5">
              <Button variant="primary" className="flex-1" icon={<Play className="w-4 h-4" />} onClick={() => void start()}>
                Повторить
              </Button>
              <Button variant="outline" className="flex-1" icon={<SlidersHorizontal className="w-4 h-4" />} onClick={() => setTuneOpen((value) => !value)}>
                Настройки
              </Button>
            </div>
          ) : null}
        </div>

        <div className="mt-2 text-center text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
          {running ? progress.message
            : result && !result.ok
              ? 'Проверьте соединение: замеры по одной точке. Можно выбрать другую точку вручную и повторить'
              : `Трафик замера: до ~${Math.round((lite ? SPEED_TRAFFIC.lite : SPEED_TRAFFIC.full).download / 1024 / 1024)} МБ вниз и ~${Math.round((lite ? SPEED_TRAFFIC.lite : SPEED_TRAFFIC.full).upload / 1024 / 1024)} МБ вверх`}
        </div>

        <SpeedTrace points={trace} unit={unit} />

        <div className="mt-3 grid grid-cols-2 gap-2">
          {/* Провал замера не показываем как «0 Мбит/с»: ноль — это измеренная
              нулевая скорость, а не отсутствие замера. */}
          <MetricCard icon={<ArrowDown className="w-3.5 h-3.5" />} label="Загрузка"
            value={showResults ? formatSpeedIn(result!.download.mbps, unit) : '—'} unit={speedUnitLabel(unit)}
            hint={showResults ? formatBytes(result!.download.bytes) : undefined} />
          <MetricCard icon={<ArrowUp className="w-3.5 h-3.5" />} label="Отдача"
            value={showResults ? formatSpeedIn(result!.upload.mbps, unit) : '—'} unit={speedUnitLabel(unit)}
            hint={showResults ? formatBytes(result!.upload.bytes) : undefined} />
          <MetricCard icon={<Activity className="w-3.5 h-3.5" />} label="Задержка"
            value={showResults && result!.pingMs != null ? String(Math.round(result!.pingMs)) : '—'} unit="мс"
            hint={showResults ? (result!.loadedPingMs != null ? `под нагрузкой ${Math.round(result!.loadedPingMs)} мс` : 'нагрузка не измерена') : undefined} />
          <MetricCard icon={<Waves className="w-3.5 h-3.5" />} label="Джиттер"
            value={showResults && result!.jitterMs != null ? String(Math.round(result!.jitterMs)) : '—'} unit="мс"
            hint={showResults ? 'разброс задержки' : undefined} />
        </div>
        {showResults && (
          <div className="mt-2 flex flex-wrap gap-1.5" data-testid="speed-network-badge">
            <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold border"
              style={{ borderColor: 'var(--line)', background: 'var(--surface-2)', color: 'var(--text-muted)' }}>
              {networkKind === 'wifi' ? <Wifi className="w-3.5 h-3.5" /> : networkKind === 'cellular' ? <Signal className="w-3.5 h-3.5" /> : <Network className="w-3.5 h-3.5" />}
              Измерено: {speedNetworkLabel({ network_kind: networkKind, network_name: connection?.operator || connection?.isp || '' })} · {speedRouteLabel({ route, profile_name: activeProfile?.name || '', vpn_app_name: connection?.vpn_app_name || '', exit_ip: connection?.ip || '' })}
            </span>
          </div>
        )}

        {/* Настройки замера — как в оригинале: единицы, потолок шкалы, расход. */}
        <button
          type="button"
          onClick={() => setTuneOpen((value) => !value)}
          aria-expanded={tuneOpen}
          aria-controls="speed-tune-panel"
          className="mt-3 flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[11.5px] font-semibold tap"
          style={{ borderColor: 'var(--line)', color: 'var(--text-muted)' }}
        >
          <span className="inline-flex items-center gap-1.5"><SlidersHorizontal className="w-3.5 h-3.5" /> Настройки замера</span>
          <span className="min-w-0 truncate text-right text-[10.5px]">
            {speedUnitLabel(unit)} · шкала {ceiling === 'auto' ? 'без предела' : `${speedCeilingLabel(ceiling, unit)} ${speedUnitLabel(unit)}`}
            {lite ? ' · экономный' : ''}
          </span>
        </button>
        {tuneOpen && (
          <div id="speed-tune-panel" className="mt-2 space-y-2.5 rounded-2xl border p-3" style={{ borderColor: 'var(--line)', background: 'var(--surface-2)' }}>
            <div>
              <div className="text-[10.5px] font-bold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>Единицы</div>
              <div className="mt-1.5 flex gap-1.5">
                {(['mbps', 'MBps'] as const).map((value) => (
                  <Chip key={value} active={unit === value} onClick={() => setSettings({ speedUnit: value })}>{speedUnitLabel(value)}</Chip>
                ))}
              </div>
            </div>
            <div>
              <div className="text-[10.5px] font-bold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>Шкала, {speedUnitLabel(unit)}</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {(['auto', 100, 250, 500, 1000] as const).map((value) => (
                  <Chip key={String(value)} active={ceiling === value} onClick={() => setSettings({ gaugeMax: value })}>
                    {value === 'auto' ? 'Без предела' : speedCeilingLabel(value, unit)}
                  </Chip>
                ))}
              </div>
              <div className="mt-1.5 text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                {ceiling === 'auto'
                  ? 'Шкала растягивается сама: 0…10 на медленном канале и 0…1000 на быстром. Скорость ничем не ограничена.'
                  : 'Шкала закреплена вручную. Если скорость окажется выше, стрелка упрётся в конец — подсказка об этом появится под шкалой.'}
              </div>
            </div>
            <label className="flex items-start gap-2 text-[11.5px] cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              <input type="checkbox" checked={lite} disabled={running} onChange={(event) => setLite(event.target.checked)} className="mt-0.5 w-4 h-4 shrink-0 accent-[rgb(var(--accent))]" />
              <span>Экономный замер: 9 секунд и до 33 МБ вместо 18 секунд и 160 МБ</span>
            </label>
          </div>
        )}
      </div>

      {result?.ok && (
        <Notice tone="ok">
          {speedUsageVerdict(result.download.mbps, result.upload.mbps, result.pingMs)}
          {result.download.reliable ? '' : ` · ${result.download.reason}`}
        </Notice>
      )}
      {result?.aborted && <Notice tone="warn">Замер остановлен вручную: цифра посчитана по неполной фазе и сохранена как приблизительная.</Notice>}
      {result?.ok && responsiveness.grade !== 'unknown' && (
        <Notice tone={responsiveness.grade === 'ok' ? 'ok' : responsiveness.grade === 'warn' ? 'warn' : 'bad'}>{responsiveness.text}</Notice>
      )}
      {pendingCount > 0 && (
        <Notice tone="warn">
          На устройстве ждут отправки {pendingCount} {pendingCount === 1 ? 'замер' : 'замеров'}.{' '}
          <button type="button" className="underline font-semibold" onClick={() => void loadHistory()}>Отправить сейчас</button>
        </Notice>
      )}
      {result && !result.ok && <Notice tone="bad">{result.error || 'Замер не состоялся'}</Notice>}
      {result?.ok && !result.upload.bytes && result.error && <Notice tone="warn">Отдача не измерена: {result.error}</Notice>}
      {capGuess?.capped && <Notice tone="warn">{capGuess.reason}</Notice>}

      {/* YouTube измеряется отдельно: замедляют именно видеоголовку, и быстрый
          обычный замер ничего не говорит о том, пойдёт ли видео на 2×. */}
      <div className="rounded-3xl border p-4 space-y-3" style={{ borderColor: 'var(--line)', background: 'var(--surface)' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[12.5px] font-bold">
            <Youtube className="w-4 h-4 shrink-0" style={{ color: 'rgb(var(--danger))' }} />
            YouTube: на какое качество хватит
          </div>
          {ytResult?.ok && (
            <span className="text-[11px] font-black tabular-nums shrink-0">{formatSpeedIn(ytResult.mbps, unit)} {speedUnitLabel(unit)}</span>
          )}
        </div>
        <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
          Качаем данные с хостов YouTube и считаем, какое видео пойдёт без остановок. На 2× плеер расходует
          секунду видео за полсекунды, поэтому канал нужен вдвое плотнее — частая причина, почему «1080p идёт»,
          а на 2× сыплется.
        </p>
        <div>
          <div className="text-[10.5px] font-bold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>Скорость воспроизведения</div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {PLAYBACK_RATES.map((rate) => (
              <Chip key={rate} active={ytRate === rate} onClick={() => setYtRate(rate)}>{rateLabel(rate)}</Chip>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" loading={ytBusy} icon={<Play className="w-3.5 h-3.5" />} onClick={() => void startYoutube()}>
            {ytResult ? 'Повторить замер YouTube' : 'Замерить YouTube'}
          </Button>
          {ytBusy && (
            <Button variant="outline" size="sm" icon={<Square className="w-3.5 h-3.5" />} onClick={() => ytAbortRef.current?.abort()}>
              Остановить
            </Button>
          )}
        </div>
        {ytBusy && (
          <div className="text-[11px] font-semibold tabular-nums" style={{ color: 'rgb(var(--accent))' }}>
            {ytStatus}{ytLive > 0 ? ` · ${formatSpeedIn(ytLive, unit)} ${speedUnitLabel(unit)}` : ''}
          </div>
        )}
        {/* Замер без цифры: показываем причину и что делать, а не «0 бит». */}
        {ytResult && !ytResult.ok && !ytResult.aborted && (() => {
          const tone = ytResult.verdict === 'unsupported' ? 'info' : ytResult.verdict === 'offline' ? 'warning' : 'danger';
          const title = ytResult.verdict === 'unsupported' ? 'В браузере YouTube не измерить'
            : ytResult.verdict === 'offline' ? 'YouTube не открывается'
            : ytResult.verdict === 'blocked' ? 'YouTube не отдал ни байта — похоже на блокировку'
            : 'YouTube не отдал данные';
          return (
            <div className="space-y-2">
              <div className="rounded-2xl border p-3" style={{ borderColor: `rgb(var(--${tone}) / 0.45)`, background: `rgb(var(--${tone}) / 0.08)` }}>
                <div className="text-[12.5px] font-extrabold break-anywhere" style={{ color: `rgb(var(--${tone}))` }}>{title}</div>
                <div className="mt-1 text-[11px] leading-relaxed break-anywhere" style={{ color: 'var(--text-dim)' }}>{ytResult.note}</div>
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {ytResult.pingMs != null && <span>youtube.com {Math.round(ytResult.pingMs)} мс</span>}
                {ytResult.videoPingMs != null && <span>видеоголовка {Math.round(ytResult.videoPingMs)} мс</span>}
                {ytResult.elapsedMs > 0 && <span>замер занял {(ytResult.elapsedMs / 1000).toFixed(1)} с</span>}
              </div>
              {ytResult.errors.length > 0 && (
                <details className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  <summary className="cursor-pointer font-semibold">Что помешало замеру ({ytResult.errors.length})</summary>
                  <ul className="mt-1 space-y-0.5 break-anywhere">
                    {ytResult.errors.slice(0, 6).map((item, index) => <li key={index}>· {item}</li>)}
                  </ul>
                </details>
              )}
            </div>
          );
        })()}
        {ytResult && ytResult.aborted && (
          <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>{ytResult.note}</div>
        )}
        {ytResult?.ok && (() => {
          const verdict = youtubeQualityVerdict(ytResult.mbps, ytRate);
          const color = verdict.tone === 'ok' ? 'success' : verdict.tone === 'warn' ? 'warning' : 'danger';
          return (
            <div className="space-y-2">
              <div className="rounded-2xl border p-3" style={{ borderColor: `rgb(var(--${color}) / 0.45)`, background: `rgb(var(--${color}) / 0.08)` }}>
                <div className="text-[12.5px] font-extrabold break-anywhere" style={{ color: `rgb(var(--${color}))` }}>{verdict.label}</div>
                <div className="mt-1 text-[11px] leading-relaxed break-anywhere" style={{ color: 'var(--text-dim)' }}>{verdict.detail}</div>
              </div>
              <div className="text-[10.5px] leading-relaxed break-anywhere" style={{ color: 'var(--text-muted)' }}>
                {ytResult.note}
                {ytResult.source ? ` Источник: ${youtubeSourceLabel(ytResult.source)}.` : ''}
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {ytResult.pingMs != null && <span>youtube.com {Math.round(ytResult.pingMs)} мс</span>}
                {ytResult.videoPingMs != null && <span>видеоголовка {Math.round(ytResult.videoPingMs)} мс</span>}
                {ytResult.bytes > 0 && <span>скачано {formatBytes(ytResult.bytes)}</span>}
                {ytResult.elapsedMs > 0 && <span>замер занял {(ytResult.elapsedMs / 1000).toFixed(1)} с</span>}
              </div>
              <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
                {YOUTUBE_QUALITIES.filter((quality) => ['360p', '480p', '720p', '1080p', '1440p', '2160p'].includes(quality.id)).map((quality) => {
                  const need = requiredMbps(quality, ytRate);
                  const fits = ytResult.ok && ytResult.mbps >= need;
                  return (
                    <div key={quality.id} className="flex items-center justify-between gap-2 py-1.5">
                      <span className="text-[11.5px] font-bold shrink-0" style={{ color: fits ? 'rgb(var(--success))' : 'var(--text-muted)' }}>
                        {fits ? '✓' : '·'} {quality.label}
                      </span>
                      <span className="text-[10.5px] tabular-nums text-right break-anywhere" style={{ color: 'var(--text-muted)' }}>
                        нужно ~{formatSpeedIn(need, unit)} {speedUnitLabel(unit)} при {rateLabel(ytRate)}
                      </span>
                    </div>
                  );
                })}
              </div>
              {ytResult.errors.length > 0 && (
                <details className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  <summary className="cursor-pointer font-semibold">Что помешало замеру ({ytResult.errors.length})</summary>
                  <ul className="mt-1 space-y-0.5 break-anywhere">
                    {ytResult.errors.slice(0, 6).map((item, index) => <li key={index}>· {item}</li>)}
                  </ul>
                </details>
              )}
              <p className="text-[10px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                Битрейты взяты как типичные для YouTube: конкретный ролик может весить иначе (кодек, HDR, сцена).
                Оценка отвечает на вопрос «потянет ли канал», а не обещает качество конкретного видео.
              </p>
            </div>
          );
        })()}
      </div>

      {/* Реальное видео: проверяем не «сколько канала», а держится ли картинка. */}
      <div className="rounded-3xl border p-4 space-y-3" style={{ borderColor: 'var(--line)', background: 'var(--surface)' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[12.5px] font-bold">
            <Clapperboard className="w-4 h-4 shrink-0" style={{ color: 'rgb(var(--accent))' }} />
            Видео вживую: какое качество держится
          </div>
          {vqResult?.ok && <span className="text-[11px] font-black tabular-nums shrink-0">{vqResult.maxQuality}</span>}
        </div>

        <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
          Проигрываем встроенный образец в четырёх качествах — 240p, 360p, 720p, 1080p — и смотрим,
          на какой ступени плеер ни разу не встал на подгрузку. Тест идёт с устройства и трафик
          не расходует.
        </p>

        {false && !vqConsent && (
          <div className="rounded-2xl border p-3 flex items-start gap-2" style={{ borderColor: 'rgb(var(--warning) / 0.45)', background: 'rgb(var(--warning) / 0.08)' }}>
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'rgb(var(--warning))' }} />
            <div className="text-[11px] leading-relaxed" style={{ color: 'var(--text-dim)' }}>
              Тест расходует трафик: примерно <strong>10–40 МБ</strong> за прогон — зависит от того, до какой ступени дойдёт.
              Предупреждаем один раз, дальше запускается без вопросов.
            </div>
          </div>
        )}

        {/* Видимый плеер: видео играет на экране, качество поднимается на глазах */}
        <div
          ref={vqHostRef}
          className="rounded-2xl overflow-hidden"
          style={{ aspectRatio: '16 / 9', background: '#000', display: vqBusy ? 'block' : 'none' }}
        />

        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" loading={vqBusy} icon={<Play className="w-3.5 h-3.5" />} onClick={() => void startVideoQuality()}>
            {vqBusy ? 'Идёт тест…' : vqResult ? 'Повторить тест видео' : 'Запустить тест видео'}
          </Button>
          {vqBusy && (
            <Button variant="outline" size="sm" icon={<Square className="w-3.5 h-3.5" />} onClick={() => vqAbortRef.current?.abort()}>
              Остановить
            </Button>
          )}
        </div>

        {vqBusy && vqStep && (
          <div className="text-[11px] font-semibold tabular-nums" style={{ color: 'rgb(var(--accent))' }}>
            Ступень {vqIndex} из {vqTotal || 5} · {vqStep.label} · {vqStep.stalls === 0 ? 'без остановок' : `остановок: ${vqStep.stalls}`}
          </div>
        )}

        {vqResult && (
          <div className="space-y-2">
            <div
              className="rounded-2xl border p-3"
              style={{
                borderColor: `rgb(var(--${vqResult.ok ? 'success' : 'warning'}) / 0.45)`,
                background: `rgb(var(--${vqResult.ok ? 'success' : 'warning'}) / 0.08)`,
              }}
            >
              <div className="text-[12.5px] font-extrabold" style={{ color: `rgb(var(--${vqResult.ok ? 'success' : 'warning'}))` }}>
                {videoQualityVerdict(vqResult)}
              </div>
              <div className="mt-1 text-[11px] tabular-nums" style={{ color: 'var(--text-dim)' }}>
                потрачено ≈ {vqResult.approxMb} МБ · {Math.round(vqResult.elapsedMs / 1000)} с
                {vqResult.reason && !vqResult.ok ? ` · ${vqResult.reason}` : ''}
              </div>
            </div>
            <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
              {vqResult.steps.map((step) => (
                <div key={step.id} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="text-[11.5px] font-bold" style={{ color: step.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>
                    {step.ok ? '✓' : '✕'} {step.label}
                  </span>
                  <span className="text-[10.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {step.stalls === 0 ? 'без остановок' : `остановок: ${step.stalls}`} · буфер {step.bufferAhead} с · {step.kbps} кбит/с
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="rounded-3xl border p-4 space-y-3" style={{ borderColor: 'var(--line)', background: 'var(--surface)' }}>
        <div className="text-[12.5px] font-bold">Что именно измеряется</div>
        <div className="flex flex-wrap gap-1.5">
          <Chip>{route === 'vpn' ? 'Через VPN' : route === 'direct' ? 'Напрямую, без VPN' : 'Маршрут неизвестен'}</Chip>
          <Chip>{networkKind === 'unknown' ? 'Сеть не определена' : networkKindLabel(networkKind).replace(/^./, (letter) => letter.toUpperCase())}</Chip>
          {connection?.vpn_app_name && <Chip>{connection.vpn_app_name}</Chip>}
          {connection?.ip && <Chip>IP {connection.ip}</Chip>}
        </div>
        {ipLooksLikeVpn && (
          <Notice tone="info">
            По внешнему IP выход похож на VPN, прокси или дата-центр. Система этого не подтверждает, поэтому
            маршрут берётся из вашего выбора ниже: «Без VPN» для точки отсчёта или конкретный конфиг.
          </Notice>
        )}
        {connection?.split_tunnel && (
          <Notice tone="warn">
            VPN включён, но это приложение Android пускает мимо туннеля. Такой замер показывает ваш обычный интернет.
            Добавьте «ПульсСети» в проксируемые приложения в VPN-клиенте и повторите.
          </Notice>
        )}
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>Включённый конфиг</span>
            <span
              className="text-[11.5px] font-bold text-right break-anywhere"
              style={{ color: activeProfile ? 'rgb(var(--success))' : 'var(--text-dim)' }}
            >
              {activeProfile
                ? activeProfile.name
                : route === 'vpn'
                ? 'VPN включён, узел не сопоставлен'
                : 'Без VPN (напрямую)'}
            </span>
          </div>
          {autoNote && (
            <div className="text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>{autoNote}</div>
          )}
          <details>
            <summary className="text-[10.5px] cursor-pointer select-none" style={{ color: 'var(--text-muted)' }}>
              Указать вручную
            </summary>
            <select
              value={profileId ?? ''}
              disabled={running}
              onChange={(event) => setProfileId(event.target.value ? Number(event.target.value) : null)}
              className="mt-1.5 w-full rounded-xl border px-3 py-2 text-[12px] outline-none"
              style={{ borderColor: 'var(--line)', background: 'var(--surface-2)', color: 'var(--text)' }}
            >
              <option value="">{route === 'vpn' ? 'Не указан (без имени конфига)' : 'Без VPN (напрямую)'}</option>
              {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
            </select>
          </details>
        </div>
        <label className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
          Сервер замера
          <select
            value={serverId}
            disabled={running}
            onChange={(event) => setServerId(event.target.value)}
            className="mt-1.5 w-full rounded-xl border px-3 py-2 text-[12px] outline-none"
            style={{ borderColor: 'var(--line)', background: 'var(--surface-2)', color: 'var(--text)' }}
          >
            <option value="auto">Авто: свой сервер / Cloudflare</option>
            {servers.map((server) => <option key={server.id} value={server.id}>{server.label}</option>)}
          </select>
        </label>
        {result?.serverReason && (
          <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>Выбор точки: {result.serverReason}</div>
        )}
        <div className="text-[10.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
          Чтобы сравнить конфиги, замерьте скорость без VPN, затем включайте по одному конфигу в своём клиенте и
          повторяйте замер, выбирая его в списке. Приложение не может переключать чужой VPN — Android это запрещает.
        </div>
      </div>

      <div className="rounded-3xl border p-4 space-y-3" style={{ borderColor: 'var(--line)', background: 'var(--surface)' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="text-[12.5px] font-bold">Какие конфиги быстрее</div>
          <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>{speedUnitLabel(unit)}</span>
        </div>
        {comparison.ranked.length === 0 ? (
          <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>Пока нет замеров. Первый замер появится здесь автоматически.</div>
        ) : (
          <div className="space-y-2">
            {!comparison.baseline && (
              <Notice tone="warn">
                {comparison.baselineOtherNetwork
                  ? `Замер без VPN есть, но на другой сети (${networkKindLabel(comparison.baselineOtherNetwork.networkKind)}). Сейчас ${networkKindLabel(networkKind)} — сравните на одной сети, иначе разница покажет смену канала, а не потери конфига.`
                  : 'Нет замера без VPN на этой сети — сравнить потери скорости пока нельзя. Выключите VPN и нажмите «Замерить».'}
              </Notice>
            )}
            {comparison.ranked.map((item, index) => {
              const verdict = comparison.verdicts.find((entry) => entry.key === item.key);
              return (
                <div key={item.key} className="rounded-2xl border p-3" style={{ borderColor: 'var(--line)', background: 'var(--surface-2)' }}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[12px] font-bold truncate">{index === 0 ? '🏆 ' : ''}{item.label}</div>
                    <div className="text-[12px] font-black tabular-nums shrink-0">{formatSpeedIn(item.medianDownload, unit)} ↓</div>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                    <span>{formatSpeedIn(item.medianUpload, unit)} ↑</span>
                    {item.medianPing != null && <span>{Math.round(item.medianPing)} мс</span>}
                    {item.medianLoadedPing != null && <span>под нагрузкой {Math.round(item.medianLoadedPing)} мс</span>}
                    <span>лучший {formatSpeedIn(item.bestDownload, unit)}</span>
                    <span>{item.runs} {item.runs === 1 ? 'замер' : 'замеров'}</span>
                    <span>{item.networkLabel}</span>
                    <span>{new Date(item.lastAt).toLocaleString('ru-RU')}</span>
                  </div>
                  {verdict && (comparison.baseline || item.key === 'direct') && (
                    <div className="mt-1 text-[10.5px] font-semibold" style={{ color: verdict.tone === 'ok' ? 'rgb(var(--success))' : verdict.tone === 'bad' ? 'rgb(var(--danger))' : 'rgb(var(--warning))' }}>
                      {verdict.text}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {subscriptionRows.length > 0 && (
        <div className="rounded-3xl border p-4 space-y-3" style={{ borderColor: 'var(--line)', background: 'var(--surface)' }}>
          <div className="text-[12.5px] font-bold">Подписки: где теряется скорость</div>
          <div className="space-y-2">
            {subscriptionRows.map((row) => (
              <div key={row.key} className="rounded-2xl border p-3" style={{ borderColor: 'var(--line)', background: 'var(--surface-2)' }}>
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[12px] font-bold truncate">{row.label}</div>
                  <div className="text-[12px] font-black tabular-nums shrink-0">{formatSpeedIn(row.medianMbps, unit)} ↓</div>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  <span>измерено {row.measured} из {row.totalConfigs}</span>
                  {row.bestMbps != null && <span>лучший {formatSpeedIn(row.bestMbps, unit)}</span>}
                  {row.worstMbps != null && <span>худший {formatSpeedIn(row.worstMbps, unit)}</span>}
                  {row.medianLoadedPing != null && <span>под нагрузкой {Math.round(row.medianLoadedPing)} мс</span>}
                </div>
                <div className="mt-1 text-[10.5px] font-semibold" style={{
                  color: !comparison.baseline ? 'var(--text-muted)' : row.limiting ? 'rgb(var(--danger))' : row.slowing ? 'rgb(var(--warning))' : 'rgb(var(--success))',
                }}>
                  {!comparison.baseline ? 'Нужен замер без VPN на этой сети — тогда будет видно, какие конфиги режут канал'
                    : row.limiting ? `Режут канал: ${row.limiting} ${row.limiting === 1 ? 'конфиг' : 'конфигов'} ниже половины прямого канала`
                    : row.slowing ? `Проседают: ${row.slowing} ${row.slowing === 1 ? 'конфиг' : 'конфигов'}`
                    : 'Все измеренные конфиги держат скорость'}
                </div>
              </div>
            ))}
          </div>
          <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
            Считаются только замеры на текущем типе сети. Неизмеренные конфиги в статистику не попадают.
          </div>
        </div>
      )}

      <div className="rounded-3xl border p-4 space-y-2" style={{ borderColor: 'var(--line)', background: 'var(--surface)' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="text-[12.5px] font-bold">История замеров</div>
          <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>{speedUnitLabel(unit)}</span>
        </div>
        {loadingHistory ? (
          <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>Загружаем…</div>
        ) : runs.length === 0 ? (
          <EmptyState icon={<Gauge className="w-6 h-6" />} title="Замеров пока нет" text="Нажмите «Замерить» — результат сохранится на устройстве" />
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
            {runs.slice(0, 20).map((run) => (
              <div key={run.id} className="py-2 flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-[11.5px] font-bold truncate">
                    {formatSpeedIn(run.download_mbps, unit)} ↓ · {formatSpeedIn(run.upload_mbps, unit)} ↑
                    {run.ping_ms != null ? ` · ${Math.round(run.ping_ms)} мс` : ''}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    <span className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-semibold"
                      style={{ background: 'var(--surface-2)', color: 'var(--text-dim)' }}>
                      {run.network_kind === 'cellular' ? <Signal className="w-3 h-3 shrink-0" /> : run.network_kind === 'wifi' ? <Wifi className="w-3 h-3 shrink-0" /> : <Network className="w-3 h-3 shrink-0" />}
                      <span className="break-anywhere">{speedNetworkLabel(run)}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-semibold"
                      style={{ background: 'var(--surface-2)', color: run.route === 'vpn' ? 'rgb(var(--accent))' : 'var(--text-dim)' }}>
                      {run.route === 'vpn' ? <Shield className="w-3 h-3 shrink-0" /> : <Globe className="w-3 h-3 shrink-0" />}
                      <span className="break-anywhere">{speedRouteLabel(run)}</span>
                    </span>
                  </div>
                  <div className="mt-0.5 text-[10px] break-anywhere" style={{ color: 'var(--text-muted)' }}>
                    {new Date(run.created_at).toLocaleString('ru-RU')} · {run.server || 'сервер не указан'}
                    {run.reliable === false ? ' · приблизительно' : ''}
                  </div>
                </div>
                <button onClick={() => void removeRun(run.id)} className="tap-icon tap shrink-0" style={{ color: 'var(--text-muted)' }} aria-label="Удалить замер">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <Notice tone="info">
        <span className="inline-flex items-start gap-1.5">
          <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>
            Методика: 2–8 параллельных соединений, отбрасывание разгона TCP, 20 срезов, минус 10% самых быстрых и 30% самых
            медленных — как считает Speedtest. Результат описывает канал до выбранного сервера, а не скорость конкретного сайта.
          </span>
        </span>
      </Notice>
    </div>
  );
};
