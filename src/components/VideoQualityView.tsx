import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MonitorPlay,
  Play,
  Square,
  Settings,
  Check,
  Maximize,
  Volume2,
  Loader2,
  Info,
  ChevronRight,
  Wifi,
  Gauge,
  Film,
  Layers,
} from 'lucide-react';
import { probeBandwidth } from '../lib/speedtest';

/* YouTube-подобная лестница качества (минимально рекомендуемый битрейт, Мбит/с) */
const TIERS = [
  { label: '144p', h: 144, minMbps: 0.3, kbps: 80 },
  { label: '240p', h: 240, minMbps: 0.7, kbps: 300 },
  { label: '360p', h: 360, minMbps: 1.1, kbps: 700 },
  { label: '480p', h: 480, minMbps: 2.5, kbps: 1500 },
  { label: '720p', h: 720, minMbps: 5, kbps: 3000 },
  { label: '1080p', h: 1080, minMbps: 8, kbps: 5000 },
  { label: '1440p', h: 1440, minMbps: 16, kbps: 12000 },
  { label: '2160p 4K', h: 2160, minMbps: 35, kbps: 35000 },
];

const tierIndexFor = (mbps: number) => {
  let idx = 0;
  for (let i = 0; i < TIERS.length; i++) {
    if (mbps >= TIERS[i].minMbps) idx = i;
  }
  return idx;
};

type Phase = 'idle' | 'probing' | 'playing' | 'stopped';

interface LogEntry {
  id: number;
  text: string;
  tone: 'info' | 'up' | 'down' | 'warn';
}

interface VideoQualityViewProps {
  showToast: (type: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}

export const VideoQualityView: React.FC<VideoQualityViewProps> = ({ showToast }) => {
  const [phase, setPhase] = useState<Phase>('idle');
  const [probeProgress, setProbeProgress] = useState(0);
  const [measuredMbps, setMeasuredMbps] = useState<number | null>(null);
  const [auto, setAuto] = useState(true);
  const [tierIndex, setTierIndex] = useState(0);
  const [buffer, setBuffer] = useState(6);
  const [stalling, setStalling] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [dropped, setDropped] = useState(0);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playerRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const stateRef = useRef({ tierIndex: 0, buffer: 6, measured: 0, auto: true, elapsed: 0, dropped: 0, stall: 0 });
  const logIdRef = useRef(0);

  const pushLog = useCallback((text: string, tone: LogEntry['tone'] = 'info') => {
    setLog((prev) => [...prev.slice(-5), { id: ++logIdRef.current, text, tone }]);
  }, []);

  const stop = useCallback(() => {
    abortRef.current?.abort();
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    setPhase('stopped');
    setStalling(false);
  }, []);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    },
    []
  );

  /* ─────────── canvas-сцена ─────────── */
  const drawScene = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number, t: number, tierH: number) => {
    // Небо
    const sky = ctx.createLinearGradient(0, 0, 0, h * 0.62);
    sky.addColorStop(0, '#1b3a5c');
    sky.addColorStop(0.55, '#3c6a8f');
    sky.addColorStop(1, '#d98a5b');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h * 0.62);

    // Солнце
    const sunX = w * 0.72;
    const sunY = h * 0.34 + Math.sin(t * 0.13) * h * 0.02;
    const sunR = h * 0.085;
    const glow = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, sunR * 3.2);
    glow.addColorStop(0, 'rgba(255,214,150,0.9)');
    glow.addColorStop(0.35, 'rgba(255,190,120,0.35)');
    glow.addColorStop(1, 'rgba(255,190,120,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h * 0.62);
    ctx.fillStyle = '#ffdf9e';
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2);
    ctx.fill();

    // Дальние горы
    ctx.fillStyle = '#3a4a63';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.62);
    for (let x = 0; x <= w; x += 6) {
      const y = h * 0.5 - Math.sin(x * 0.008 + 1.7) * h * 0.075 - Math.sin(x * 0.021) * h * 0.03;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h * 0.62);
    ctx.closePath();
    ctx.fill();

    // Ближние холмы
    ctx.fillStyle = '#22314a';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.66);
    for (let x = 0; x <= w; x += 6) {
      const y = h * 0.585 - Math.sin(x * 0.012 + 4.2) * h * 0.05 - Math.sin(x * 0.033 + 1.3) * h * 0.02;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h * 0.66);
    ctx.closePath();
    ctx.fill();

    // Земля
    const ground = ctx.createLinearGradient(0, h * 0.64, 0, h);
    ground.addColorStop(0, '#17233a');
    ground.addColorStop(1, '#0b1322');
    ctx.fillStyle = ground;
    ctx.fillRect(0, h * 0.64, w, h * 0.36);

    // Дорога с перспективой
    ctx.fillStyle = '#1e2c44';
    ctx.beginPath();
    ctx.moveTo(w * 0.36, h);
    ctx.lineTo(w * 0.485, h * 0.64);
    ctx.lineTo(w * 0.515, h * 0.64);
    ctx.lineTo(w * 0.64, h);
    ctx.closePath();
    ctx.fill();

    // Разметка дороги, движущаяся на зрителя
    const dashOffset = (t * 260) % 90;
    ctx.fillStyle = '#e8d06a';
    for (let i = -1; i < 8; i++) {
      const p = ((i * 90 + dashOffset) % 720) / 720; // 0..1 от горизонта к низу
      const y = h * 0.64 + p * p * (h * 0.36);
      const dashH = 4 + p * p * 34;
      const dashW = 1.5 + p * 4;
      ctx.fillRect(w / 2 - dashW / 2, y, dashW, dashH);
    }

    // Едущие огни (машины)
    for (let i = 0; i < 3; i++) {
      const speed = 0.11 + i * 0.045;
      const p = (t * speed + i * 0.37) % 1;
      const y = h * 0.655 + p * p * h * 0.33;
      const x = w * (0.415 + i * 0.085) + Math.sin(t * 0.8 + i) * 2;
      const s = 1 + p * 2.6;
      ctx.fillStyle = '#ffd9a0';
      ctx.beginPath();
      ctx.arc(x, y, 1.6 * s, 0, Math.PI * 2);
      ctx.fill();
    }

    // Блоки сжатия на низких разрешениях
    if (tierH < 480) {
      const block = tierH < 240 ? 10 : 6;
      const alpha = tierH < 240 ? 0.1 : 0.055;
      for (let i = 0; i < 130; i++) {
        const bx = Math.floor(((Math.sin(i * 127.1 + Math.floor(t * 2) * 311.7) * 43758.5453) % 1 + 1) % 1 * (w / block)) * block;
        const by = Math.floor(((Math.sin(i * 269.5 + Math.floor(t * 2) * 183.3) * 28001.8384) % 1 + 1) % 1 * (h / block)) * block;
        ctx.fillStyle = i % 2 ? `rgba(255,255,255,${alpha})` : `rgba(0,0,0,${alpha})`;
        ctx.fillRect(bx, by, block, block);
      }
    }
  }, []);

  /* ─────────── игровой цикл ─────────── */
  const startPlayback = useCallback(
    (measured: number, initialTier: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const off = document.createElement('canvas');
      const offCtx = off.getContext('2d');
      if (!offCtx) return;

      const st = stateRef.current;
      st.tierIndex = initialTier;
      st.buffer = 6;
      st.measured = measured;
      st.auto = true;
      st.elapsed = 0;
      st.dropped = 0;
      st.stall = 0;
      setTierIndex(initialTier);
      setBuffer(6);
      setElapsed(0);
      setDropped(0);
      setAuto(true);

      let last = performance.now();
      let smooth = measured;
      let lastTierSwitch = 0;
      let raf = 0;

      const tick = (now: number) => {
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        st.elapsed += dt;

        // Плавный шум измерения канала (±18%)
        const target = measured * (0.86 + Math.random() * 0.28);
        smooth = smooth * 0.92 + target * 0.08;

        const tier = TIERS[st.tierIndex];
        const need = tier.kbps / 1000;
        const ratio = smooth / need;

        // Буфер: растёт, если канал шире потребления, иначе тает
        const fill = ratio >= 1 ? Math.min(1.6, (ratio - 1) * 1.4 + 0.25) : -(1 - ratio) * 1.9;
        st.buffer = Math.max(0, Math.min(12, st.buffer + fill * dt));

        const isStalling = st.buffer <= 0.05;
        setStalling(isStalling);

        if (isStalling) {
          st.stall += dt;
          if (Math.random() < dt * 8) {
            st.dropped += 1 + Math.floor(Math.random() * 3);
            setDropped(st.dropped);
          }
          // ABR: после 1.4с стояния проседает на ступень вниз
          if (st.auto && st.stall > 1.4 && st.tierIndex > 0 && now - lastTierSwitch > 1200) {
            st.tierIndex -= 1;
            lastTierSwitch = now;
            st.stall = 0;
            st.buffer = 1.5;
            setTierIndex(st.tierIndex);
            pushLog(`ABR: качество снижено до ${TIERS[st.tierIndex].label}`, 'down');
          }
        } else {
          st.stall = 0;
          // ABR: повышаем ступень, если канал стабильно тянет следующую
          if (
            st.auto &&
            now - lastTierSwitch > 3200 &&
            st.tierIndex < TIERS.length - 1 &&
            smooth > TIERS[st.tierIndex + 1].minMbps * 1.3 &&
            st.buffer > 5
          ) {
            st.tierIndex += 1;
            lastTierSwitch = now;
            st.buffer = Math.max(3, st.buffer - 1.5);
            setTierIndex(st.tierIndex);
            pushLog(`ABR: качество повышено до ${TIERS[st.tierIndex].label}`, 'up');
          }
        }

        // Редкие дропнутые кадры при дефиците полосы
        if (ratio < 0.9 && Math.random() < dt * (1.6 - ratio) * 6) {
          st.dropped += 1;
          setDropped(st.dropped);
        }

        setBuffer(st.buffer);
        setElapsed(st.elapsed);

        // Рендер кадра
        const t = st.elapsed;
        const resScale = Math.max(0.09, Math.min(1, tier.h / 1080) * 0.5);
        const ow = Math.max(160, Math.round(960 * resScale));
        const oh = Math.max(90, Math.round(540 * resScale));
        if (off.width !== ow || off.height !== oh) {
          off.width = ow;
          off.height = oh;
        }
        drawScene(offCtx, ow, oh, t, tier.h);
        ctx.imageSmoothingEnabled = tier.h >= 480;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(off, 0, 0, canvas.width, canvas.height);

        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      rafRef.current = raf;
    },
    [drawScene, pushLog]
  );

  const start = useCallback(async () => {
    if (phase === 'probing') return;
    setPhase('probing');
    setProbeProgress(0);
    setLog([]);
    setDropped(0);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await probeBandwidth(ctrl.signal, (_mbps, p) => setProbeProgress(p));
      if (ctrl.signal.aborted) return;
      const mbps = res.mbps;
      setMeasuredMbps(mbps);
      const idx = tierIndexFor(mbps * 0.9);
      pushLog(`Замерено ${mbps.toFixed(1)} Мбит/с — старт с ${TIERS[idx].label}`, 'info');
      setPhase('playing');
      startPlayback(mbps, idx);
    } catch (err) {
      if (ctrl.signal.aborted) {
        setPhase('idle');
        return;
      }
      setPhase('idle');
      showToast('error', err instanceof Error ? err.message : 'Не удалось измерить канал');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, pushLog, showToast, startPlayback]);

  const toggleFullscreen = () => {
    const el = playerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void el.requestFullscreen?.().catch(() => undefined);
    }
  };

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const tier = TIERS[tierIndex];
  const sustainable = useMemo(() => {
    if (measuredMbps == null) return new Set<number>();
    const s = new Set<number>();
    TIERS.forEach((t, i) => {
      if (measuredMbps >= t.minMbps) s.add(i);
    });
    return s;
  }, [measuredMbps]);

  const bestTier = measuredMbps != null ? TIERS[tierIndexFor(measuredMbps * 0.9)] : null;
  const mm = Math.floor(elapsed / 60);
  const ss = Math.floor(elapsed % 60);
  const clock = `${mm}:${ss.toString().padStart(2, '0')}`;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black tracking-tight">Качество видео</h1>
          <p className="text-sm text-tertiary mt-0.5">
            Симуляция ABR-плеера: измеряем канал и показываем, какое качество YouTube сможет
            держать стабильно.
          </p>
        </div>
        {phase === 'playing' || phase === 'stopped' ? (
          <button onClick={stop} className="btn btn-ghost !min-h-[44px]">
            <Square className="w-4 h-4" />
            Остановить
          </button>
        ) : (
          <button onClick={start} disabled={phase === 'probing'} className="btn btn-primary">
            {phase === 'probing' ? <Loader2 className="w-5 h-5 animate-spin" /> : <Play className="w-5 h-5" />}
            {phase === 'probing' ? 'Измеряем канал…' : 'Запустить тест'}
          </button>
        )}
      </div>

      <div className="grid lg:grid-cols-5 gap-5 items-start">
        {/* ─────────── ПЛЕЕР ─────────── */}
        <div className="lg:col-span-3">
          <div
            ref={playerRef}
            className="relative w-full aspect-video bg-black rounded-2xl overflow-hidden border border-line shadow-pop select-none"
          >
            <canvas ref={canvasRef} width={960} height={540} className="absolute inset-0 w-full h-full" />

            {/* Верхняя плашка */}
            <div className="absolute top-0 inset-x-0 p-3 sm:p-4 bg-gradient-to-b from-black/70 to-transparent flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[11px] sm:text-xs font-bold text-white/95 leading-snug">
                  ПульсСети TV · тест потока
                </div>
                <div className="text-[9px] sm:text-[10px] text-white/60 tnum">
                  {measuredMbps != null ? `Канал: ${measuredMbps.toFixed(1)} Мбит/с` : 'Ожидание замера'}
                </div>
              </div>
              {phase === 'playing' && (
                <span className="flex items-center gap-1.5 bg-danger text-white text-[9px] sm:text-[10px] font-bold tracking-widest rounded px-2 py-0.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                  LIVE
                </span>
              )}
            </div>

            {/* Центральная кнопка / спиннер */}
            {phase === 'idle' && (
              <button
                onClick={start}
                aria-label="Запустить тест"
                className="absolute inset-0 flex items-center justify-center group"
              >
                <span className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-black/55 backdrop-blur-sm border border-white/25 flex items-center justify-center transition-transform duration-200 group-hover:scale-110">
                  <Play className="w-7 h-7 sm:w-9 sm:h-9 text-white fill-white ml-1" />
                </span>
              </button>
            )}
            {phase === 'probing' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/45">
                <Loader2 className="w-9 h-9 text-white animate-spin" />
                <div className="w-44 h-1.5 rounded-full bg-white/15 overflow-hidden">
                  <div
                    className="h-full bg-danger transition-[width] duration-150"
                    style={{ width: `${Math.round(probeProgress * 100)}%` }}
                  />
                </div>
                <div className="text-[11px] text-white/80 tnum">Измерение пропускной способности… {Math.round(probeProgress * 100)}%</div>
              </div>
            )}
            {phase === 'playing' && stalling && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/35">
                <Loader2 className="w-12 h-12 text-white animate-spin" aria-label="Буферизация" />
              </div>
            )}

            {/* Бейдж качества */}
            {phase !== 'idle' && (
              <div className="absolute right-3 bottom-12 sm:bottom-14 px-1.5 py-0.5 rounded bg-black/70 border border-white/20 text-[10px] sm:text-[11px] font-bold text-white tnum">
                {tier.label}
              </div>
            )}

            {/* Нижняя панель управления */}
            <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/85 via-black/35 to-transparent pt-8">
              {/* Полоса буфера */}
              <div className="mx-3 sm:mx-4 h-[3px] rounded-full bg-white/20 overflow-hidden">
                <div
                  className="h-full bg-danger/70 transition-[width] duration-150"
                  style={{ width: `${Math.min(100, (buffer / 12) * 100)}%` }}
                />
              </div>
              <div className="flex items-center gap-2 sm:gap-3 px-2 sm:px-3 py-1.5">
                <button
                  onClick={phase === 'playing' ? stop : start}
                  className="p-2 text-white/90 hover:text-white"
                  aria-label={phase === 'playing' ? 'Стоп' : 'Старт'}
                >
                  {phase === 'playing' ? <Square className="w-4 h-4 fill-white" /> : <Play className="w-4 h-4 fill-white" />}
                </button>
                <Volume2 className="w-4 h-4 text-white/80 hidden xs:block" aria-hidden />
                <span className="text-[10px] sm:text-[11px] text-white/80 tnum">{clock}</span>
                <div className="flex-1" />
                <span className="hidden sm:inline text-[10px] text-white/55 tnum">
                  {tier.kbps >= 1000 ? `${(tier.kbps / 1000).toFixed(1)} Мбит/с` : `${tier.kbps} Кбит/с`}
                </span>
                <div className="relative">
                  <button
                    onClick={() => setMenuOpen((v) => !v)}
                    className="p-2 text-white/90 hover:text-white"
                    aria-label="Качество"
                    aria-expanded={menuOpen}
                  >
                    <Settings className="w-4 h-4" />
                  </button>
                  {menuOpen && (
                    <div className="absolute bottom-full right-0 mb-2 w-44 rounded-xl bg-[#1f1f1f]/95 backdrop-blur border border-white/10 shadow-2xl py-1.5 z-10">
                      <div className="px-3 py-1 text-[9px] uppercase tracking-wider text-white/50 font-bold">
                        Качество
                      </div>
                      <button
                        onClick={() => {
                          setAuto(true);
                          stateRef.current.auto = true;
                          setMenuOpen(false);
                          pushLog('ABR включён (авто)', 'info');
                        }}
                        className="w-full flex items-center justify-between px-3 py-1.5 text-xs text-white/90 hover:bg-white/10"
                      >
                        Авто (рекомендуется)
                        {auto && <Check className="w-3.5 h-3.5 text-danger" />}
                      </button>
                      {TIERS.map((t, i) => (
                        <button
                          key={t.label}
                          onClick={() => {
                            setAuto(false);
                            stateRef.current.auto = false;
                            stateRef.current.tierIndex = i;
                            setTierIndex(i);
                            setMenuOpen(false);
                            pushLog(`Качество зафиксировано: ${t.label}`, 'info');
                          }}
                          className="w-full flex items-center justify-between px-3 py-1.5 text-xs text-white/90 hover:bg-white/10"
                        >
                          {t.label}
                          {!auto && tierIndex === i && <Check className="w-3.5 h-3.5 text-danger" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <button onClick={toggleFullscreen} className="p-2 text-white/90 hover:text-white" aria-label="Во весь экран">
                  <Maximize className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>

          <p className="mt-2 text-[10px] text-tertiary leading-snug flex items-start gap-1.5">
            <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            Симуляция по замеренной пропускной способности: реальное переключение качества на YouTube
            зависит от серверов Google, устройства и кодека.
          </p>
        </div>

        {/* ─────────── СТАТИСТИКА ─────────── */}
        <div className="lg:col-span-2 space-y-4">
          <div className="surface rounded-3xl p-5">
            <h2 className="text-sm font-bold uppercase tracking-wider text-secondary flex items-center gap-2 mb-3">
              <Gauge className="w-4 h-4 text-accent" />
              Статистика потока
            </h2>
            <div className="grid grid-cols-2 gap-2.5">
              {[
                { label: 'Канал', value: measuredMbps != null ? `${measuredMbps.toFixed(1)}` : '—', unit: 'Мбит/с' },
                { label: 'Качество', value: phase === 'idle' ? '—' : tier.label, unit: auto ? 'авто (ABR)' : 'вручную' },
                { label: 'Буфер', value: phase === 'playing' ? buffer.toFixed(1) : '—', unit: 'сек' },
                { label: 'Дроп-кадры', value: String(dropped), unit: 'за сессию' },
              ].map((s) => (
                <div key={s.label} className="surface-2 rounded-2xl px-3 py-2.5">
                  <div className="text-[9px] uppercase tracking-wider text-tertiary font-semibold">{s.label}</div>
                  <div className="text-lg font-bold tnum leading-tight mt-0.5">{s.value}</div>
                  <div className="text-[9px] text-tertiary">{s.unit}</div>
                </div>
              ))}
            </div>
            {bestTier && (
              <div className="mt-3 rounded-2xl border border-accent/25 bg-accent/10 px-3.5 py-2.5 text-xs leading-snug">
                <span className="font-bold text-accent">Рекомендация: </span>
                <span className="text-secondary">
                  канал тянет стабильные <b>{bestTier.label}</b>
                  {measuredMbps != null && measuredMbps < 8
                    ? '. Для 4K нужен канал от 35 Мбит/с.'
                    : '.'}
                </span>
              </div>
            )}
          </div>

          {/* Таблица тиров */}
          <div className="surface rounded-3xl p-5">
            <h2 className="text-sm font-bold uppercase tracking-wider text-secondary flex items-center gap-2 mb-2">
              <Layers className="w-4 h-4 text-accent" />
              Что потянет канал
            </h2>
            <ul className="divide-y divide-line">
              {TIERS.map((t, i) => {
                const ok = measuredMbps != null && sustainable.has(i);
                const active = phase !== 'idle' && i === tierIndex;
                return (
                  <li
                    key={t.label}
                    className={`flex items-center gap-2 py-1.5 text-xs ${
                      active ? 'text-accent font-semibold' : ok ? 'text-secondary' : 'text-tertiary'
                    }`}
                  >
                    {ok ? (
                      <Check className="w-3.5 h-3.5 text-success shrink-0" />
                    ) : (
                      <span className="w-3.5 h-3.5 rounded-sm border border-line shrink-0" />
                    )}
                    <span className="w-14 tnum">{t.label}</span>
                    <span className="flex-1 text-right text-[10px] text-tertiary tnum">
                      от {t.minMbps} Мбит/с
                    </span>
                    {active && <ChevronRight className="w-3.5 h-3.5" />}
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Журнал ABR */}
          {log.length > 0 && (
            <div className="surface rounded-3xl p-5">
              <h2 className="text-sm font-bold uppercase tracking-wider text-secondary flex items-center gap-2 mb-2">
                <Film className="w-4 h-4 text-accent" />
                События плеера
              </h2>
              <ul className="space-y-1.5 text-[11px]">
                {log.map((entry) => (
                  <li
                    key={entry.id}
                    className={`tnum ${
                      entry.tone === 'up'
                        ? 'text-success'
                        : entry.tone === 'down'
                          ? 'text-warning'
                          : 'text-secondary'
                    }`}
                  >
                    {entry.text}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex items-center gap-2 text-[10px] text-tertiary px-1">
            <Wifi className="w-3.5 h-3.5 shrink-0" />
            Замер использует тот же движок, что и тест скорости. Фактическое качество зависит также от
            Wi-Fi, нагрузки на сеть и кодеков YouTube.
          </div>
        </div>
      </div>
    </div>
  );
};

export default VideoQualityView;
