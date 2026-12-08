/**
 * Движок замера скорости.
 *
 * Стратегия:
 *  1. Ping/jitter — серия коротких запросов (медиана RTT).
 *  2. Download — параллельные потоки с чтением тела через ReadableStream,
 *     считаем байты за скользящее окно. Источник: Cloudflare (speed.cloudflare.com),
 *     при недоступности — собственный релей /api/speedtest/* на сервере.
 *  3. Upload — повторяющиеся POST с payload в 2 МБ, считаем завершённые запросы.
 *
 * В демо-сборке (VITE_DEMO=1) сеть не трогаем, а имитируем реалистичную кривую.
 */

export type SpeedPhase = 'idle' | 'ping' | 'download' | 'upload' | 'done' | 'error';

export interface SpeedTestResult {
  id: string;
  date: number;
  pingMs: number;
  jitterMs: number;
  downloadMbps: number;
  uploadMbps: number;
  source: 'cloudflare' | 'relay' | 'demo';
}

export interface SpeedProgress {
  phase: SpeedPhase;
  /** Мгновенная скорость для текущей фазы, Мбит/с */
  instantMbps: number;
  /** 0..1 внутри текущей фазы */
  phaseProgress: number;
  pingMs: number | null;
  jitterMs: number | null;
  downloadMbps: number | null;
  uploadMbps: number | null;
}

export interface SpeedTestHandle {
  cancel: () => void;
  done: Promise<SpeedTestResult>;
}

const IS_DEMO =
  typeof import.meta !== 'undefined' &&
  Boolean((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_DEMO);

const CF_DOWN = 'https://speed.cloudflare.com/__down';
const CF_UP = 'https://speed.cloudflare.com/__up';
const RELAY_DOWN = '/api/speedtest/download';
const RELAY_UP = '/api/speedtest/upload';
const RELAY_PING = '/api/speedtest/ping';

const HISTORY_KEY = 'pulsenet.speedtest.history';
const MAX_HISTORY = 12;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/* ---------- история ---------- */

export function loadSpeedHistory(): SpeedTestResult[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SpeedTestResult[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveSpeedResult(r: SpeedTestResult) {
  try {
    const next = [r, ...loadSpeedHistory()].slice(0, MAX_HISTORY);
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

export function clearSpeedHistory() {
  try {
    window.localStorage.removeItem(HISTORY_KEY);
  } catch {
    /* ignore */
  }
}

/* ---------- утилиты ---------- */

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function jitterOf(values: number[]): number {
  if (values.length < 2) return 0;
  let sum = 0;
  for (let i = 1; i < values.length; i++) sum += Math.abs(values[i] - values[i - 1]);
  return sum / (values.length - 1);
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    return await fetch(url, { ...init, cache: 'no-store', signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/* ---------- ping ---------- */

async function measurePing(signal: AbortSignal, onTick?: (ms: number) => void): Promise<{ ping: number; jitter: number }> {
  const samples: number[] = [];
  const url = IS_DEMO ? '' : RELAY_PING;
  for (let i = 0; i < 12; i++) {
    if (signal.aborted) throw new DOMException('aborted', 'AbortError');
    if (IS_DEMO) {
      await sleep(60 + Math.random() * 90);
      const fake = 14 + Math.random() * 30;
      if (i > 0) {
        samples.push(fake);
        onTick?.(fake);
      }
      continue;
    }
    const t0 = performance.now();
    try {
      await fetchWithTimeout(`${url}?t=${Date.now()}_${i}`, { method: 'GET' }, 2500, signal);
      const rtt = performance.now() - t0;
      if (i > 0) {
        samples.push(rtt);
        onTick?.(rtt);
      }
    } catch (err) {
      if (signal.aborted) throw err;
      // единичный промах не фатален
    }
  }
  if (samples.length === 0) throw new Error('Не удалось измерить пинг');
  return { ping: median(samples), jitter: jitterOf(samples) };
}

/* ---------- download ---------- */

interface DownloadOutcome {
  mbps: number;
  source: 'cloudflare' | 'relay' | 'demo';
}

async function downloadFrom(
  base: 'cloudflare' | 'relay',
  durationMs: number,
  signal: AbortSignal,
  onProgress: (instantMbps: number, progress: number, bytesTotal: number) => void
): Promise<DownloadOutcome> {
  const started = performance.now();
  let totalBytes = 0;
  const chunkBytes = base === 'cloudflare' ? 10 * 1024 * 1024 : 4 * 1024 * 1024;
  const deadline = started + durationMs;
  const CONCURRENCY = 3;

  // скользящее окно для мгновенной скорости
  const windowSamples: Array<{ t: number; bytes: number }> = [];
  const pushSample = (t: number, bytes: number) => {
    windowSamples.push({ t, bytes });
    const cutoff = t - 1200;
    while (windowSamples.length && windowSamples[0].t < cutoff) windowSamples.shift();
  };

  const worker = async () => {
    while (performance.now() < deadline && !signal.aborted) {
      const remaining = deadline - performance.now();
      if (remaining <= 150) break;
      const url =
        base === 'cloudflare'
          ? `${CF_DOWN}?bytes=${chunkBytes}&t=${Math.random()}`
          : `${RELAY_DOWN}?bytes=${chunkBytes}&t=${Math.random()}`;
      let res: Response;
      try {
        res = await fetchWithTimeout(url, { method: 'GET' }, Math.max(3000, remaining + 1500), signal);
      } catch (err) {
        if (signal.aborted) return;
        throw err;
      }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (signal.aborted) {
          try { await reader.cancel(); } catch { /* ignore */ }
          return;
        }
        const len = value?.byteLength ?? 0;
        if (len > 0) {
          totalBytes += len;
          const now = performance.now();
          pushSample(now, len);
          const winBytes = windowSamples.reduce((acc, s) => acc + s.bytes, 0);
          const winMs = Math.max(1, now - (windowSamples[0]?.t ?? now));
          const instant = (winBytes * 8) / (winMs / 1000) / 1e6;
          const elapsed = now - started;
          onProgress(instant, Math.min(1, elapsed / durationMs), totalBytes);
        }
        if (performance.now() >= deadline) {
          try { await reader.cancel(); } catch { /* ignore */ }
          break;
        }
      }
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  if (signal.aborted) throw new DOMException('aborted', 'AbortError');
  const seconds = (performance.now() - started) / 1000;
  const mbps = seconds > 0 ? (totalBytes * 8) / seconds / 1e6 : 0;
  return { mbps, source: base };
}

async function measureDownload(
  durationMs: number,
  signal: AbortSignal,
  onProgress: (instantMbps: number, progress: number) => void
): Promise<DownloadOutcome> {
  try {
    return await downloadFrom('cloudflare', durationMs, signal, onProgress);
  } catch (err) {
    if (signal.aborted) throw err;
    // Фолбэк на собственный релей
    return await downloadFrom('relay', durationMs, signal, onProgress);
  }
}

/* ---------- upload ---------- */

async function measureUpload(
  durationMs: number,
  signal: AbortSignal,
  onProgress: (instantMbps: number, progress: number) => void
): Promise<{ mbps: number; source: 'cloudflare' | 'relay' | 'demo' }> {
  const started = performance.now();
  const deadline = started + durationMs;
  const payload = new Uint8Array(2 * 1024 * 1024);
  // заполняем не нулями, чтобы не полагались на компрессию
  for (let i = 0; i < payload.length; i += 4096) {
    crypto.getRandomValues(payload.subarray(i, Math.min(i + 4096, payload.length)));
  }
  let totalBytes = 0;
  let completed = 0;
  const useCloudflare = !IS_DEMO;

  while (performance.now() < deadline && !signal.aborted) {
    const target = useCloudflare ? CF_UP : RELAY_UP;
    try {
      const res = await fetchWithTimeout(
        target,
        { method: 'POST', body: payload, headers: { 'Content-Type': 'application/octet-stream' } },
        Math.max(3000, deadline - performance.now() + 1500),
        signal
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      totalBytes += payload.byteLength;
      completed += 1;
    } catch (err) {
      if (signal.aborted) throw err;
      if (useCloudflare) {
        // фолбэк на релей
        const res = await fetchWithTimeout(
          RELAY_UP,
          { method: 'POST', body: payload, headers: { 'Content-Type': 'application/octet-stream' } },
          Math.max(3000, deadline - performance.now() + 1500),
          signal
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        totalBytes += payload.byteLength;
        completed += 1;
      } else {
        throw err;
      }
    }
    const elapsed = performance.now() - started;
    const mbps = (totalBytes * 8) / (elapsed / 1000) / 1e6;
    onProgress(mbps, Math.min(1, elapsed / durationMs));
  }
  if (signal.aborted) throw new DOMException('aborted', 'AbortError');
  const seconds = (performance.now() - started) / 1000;
  const mbps = completed > 0 && seconds > 0 ? (totalBytes * 8) / seconds / 1e6 : 0;
  return { mbps, source: useCloudflare ? 'cloudflare' : 'relay' };
}

/* ---------- демо-режим ---------- */

interface DemoProfile {
  baseDown: number;
  baseUp: number;
  ping: number;
}

function pickDemoProfile(): DemoProfile {
  const r = Math.random();
  if (r < 0.35) return { baseDown: 180 + Math.random() * 160, baseUp: 60 + Math.random() * 60, ping: 9 + Math.random() * 10 };
  if (r < 0.75) return { baseDown: 55 + Math.random() * 60, baseUp: 18 + Math.random() * 25, ping: 18 + Math.random() * 18 };
  return { baseDown: 9 + Math.random() * 12, baseUp: 3 + Math.random() * 4, ping: 45 + Math.random() * 40 };
}

/* ---------- публичный API ---------- */

export function runSpeedTest(onProgress: (p: SpeedProgress) => void): SpeedTestHandle {
  const controller = new AbortController();
  const signal = controller.signal;

  const emit = (partial: Partial<SpeedProgress> & { phase: SpeedPhase }) => {
    onProgress({
      instantMbps: 0,
      phaseProgress: 0,
      pingMs: null,
      jitterMs: null,
      downloadMbps: null,
      uploadMbps: null,
      ...partial,
    } as SpeedProgress);
  };

  const done = (async (): Promise<SpeedTestResult> => {
    const demo = IS_DEMO;
    const profile = demo ? pickDemoProfile() : null;
    const t0 = performance.now();

    // --- PING ---
    emit({ phase: 'ping', phaseProgress: 0 });
    let pingMs: number;
    let jitterMs: number;
    if (demo && profile) {
      const samples: number[] = [];
      for (let i = 0; i < 10; i++) {
        if (signal.aborted) throw new DOMException('aborted', 'AbortError');
        await sleep(90);
        samples.push(profile.ping * (0.85 + Math.random() * 0.4));
        emit({ phase: 'ping', phaseProgress: (i + 1) / 10, pingMs: samples[samples.length - 1] });
      }
      pingMs = median(samples);
      jitterMs = jitterOf(samples);
    } else {
      const r = await measurePing(signal);
      pingMs = r.ping;
      jitterMs = r.jitter;
      emit({ phase: 'ping', phaseProgress: 1, pingMs, jitterMs });
    }

    // --- DOWNLOAD ---
    emit({ phase: 'download', phaseProgress: 0, pingMs, jitterMs });
    let downloadMbps: number;
    let source: SpeedTestResult['source'] = 'relay';
    if (demo && profile) {
      const duration = 6500;
      const start = performance.now();
      for (;;) {
        if (signal.aborted) throw new DOMException('aborted', 'AbortError');
        const elapsed = performance.now() - start;
        const p = Math.min(1, elapsed / duration);
        const ramp = Math.min(1, p * 2.4); // быстрый разгон
        const noise = 0.82 + Math.random() * 0.36;
        const instant = profile.baseDown * ramp * noise;
        emit({ phase: 'download', phaseProgress: p, instantMbps: instant, pingMs, jitterMs });
        if (p >= 1) break;
        await sleep(90);
      }
      downloadMbps = profile.baseDown * (0.92 + Math.random() * 0.16);
      source = 'demo';
    } else {
      const out = await measureDownload(6500, signal, (instant, progress) =>
        emit({ phase: 'download', phaseProgress: progress, instantMbps: instant, pingMs, jitterMs })
      );
      downloadMbps = out.mbps;
      source = out.source;
    }

    // --- UPLOAD ---
    emit({ phase: 'upload', phaseProgress: 0, pingMs, jitterMs, downloadMbps });
    let uploadMbps: number;
    if (demo && profile) {
      const duration = 5500;
      const start = performance.now();
      for (;;) {
        if (signal.aborted) throw new DOMException('aborted', 'AbortError');
        const elapsed = performance.now() - start;
        const p = Math.min(1, elapsed / duration);
        const ramp = Math.min(1, p * 2.4);
        const noise = 0.82 + Math.random() * 0.36;
        const instant = profile.baseUp * ramp * noise;
        emit({ phase: 'upload', phaseProgress: p, instantMbps: instant, pingMs, jitterMs, downloadMbps });
        if (p >= 1) break;
        await sleep(90);
      }
      uploadMbps = profile.baseUp * (0.9 + Math.random() * 0.2);
    } else {
      const out = await measureUpload(5500, signal, (instant, progress) =>
        emit({ phase: 'upload', phaseProgress: progress, instantMbps: instant, pingMs, jitterMs, downloadMbps })
      );
      uploadMbps = out.mbps;
      if (source === 'relay' && out.source === 'relay') source = 'relay';
    }

    const result: SpeedTestResult = {
      id: `${Date.now()}`,
      date: Date.now(),
      pingMs: Math.round(pingMs),
      jitterMs: Math.round(jitterMs * 10) / 10,
      downloadMbps: Math.round(downloadMbps * 10) / 10,
      uploadMbps: Math.round(uploadMbps * 10) / 10,
      source,
    };
    emit({
      phase: 'done',
      phaseProgress: 1,
      instantMbps: 0,
      pingMs: result.pingMs,
      jitterMs: result.jitterMs,
      downloadMbps: result.downloadMbps,
      uploadMbps: result.uploadMbps,
    });
    return result;
  })();

  return { cancel: () => controller.abort(), done };
}

/* ---------- быстрый проб для видео-теста ---------- */

export interface BandwidthProbe {
  mbps: number;
  source: 'cloudflare' | 'relay' | 'demo';
}

export async function probeBandwidth(
  signal: AbortSignal,
  onProgress?: (mbps: number, progress: number) => void
): Promise<BandwidthProbe> {
  if (IS_DEMO) {
    const target = 40 + Math.random() * 120;
    const duration = 2600;
    const start = performance.now();
    for (;;) {
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      const p = Math.min(1, (performance.now() - start) / duration);
      onProgress?.(target * Math.min(1, p * 2) * (0.85 + Math.random() * 0.3), p);
      if (p >= 1) break;
      await sleep(90);
    }
    return { mbps: target, source: 'demo' };
  }
  const out = await measureDownload(3000, signal, (instant, progress) => onProgress?.(instant, progress));
  return { mbps: out.mbps, source: out.source };
}

/* ---------- форматирование ---------- */

export function formatMbps(v: number | null | undefined): string {
  if (v == null || Number.isNaN(v)) return '—';
  if (v >= 100) return String(Math.round(v));
  if (v >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

export function speedVerdict(downloadMbps: number): { label: string; tone: 'great' | 'good' | 'ok' | 'bad' } {
  if (downloadMbps >= 100) return { label: 'Отлично — 4K, стримы и загрузки без ограничений', tone: 'great' };
  if (downloadMbps >= 30) return { label: 'Хорошо — Full HD видео и видеозвонки без проблем', tone: 'good' };
  if (downloadMbps >= 8) return { label: 'Средне — HD видео, возможны паузы в 4K', tone: 'ok' };
  return { label: 'Медленно — комфортны только мессенджеры и SD-видео', tone: 'bad' };
}
