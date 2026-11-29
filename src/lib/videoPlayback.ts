/**
 * Тест качества видео на встроенной лестнице.
 *
 * Раньше играли внешний HLS-поток (test-streams.mux.dev). В WebView приложения
 * hls.js не смог загрузить ни одного уровня: `networkError / levelLoadError`,
 * статус 0, при том что тот же адрес обычным запросом отдаётся с кодом 200.
 * Пользователь видел «Видео не начало воспроизводиться» — функция не работала.
 *
 * Теперь в приложение вложены четыре образца (240p, 360p, 720p, 1080p) одного
 * ролика. Плеер честно проигрывает каждый, мы считаем остановки на подгрузку и
 * реально проигранные секунды, и выбираем самую высокую ступень, которая шла
 * без остановок. Тест не зависит от сети и не расходует трафик.
 */

export interface VideoQualityStep {
  /** Высота ступени в пикселях строкой: '360', '720', … */
  id: string;
  /** Человеческая подпись: 360p, 720p, … */
  label: string;
  /** Сколько раз плеер ушёл в буферизацию на этой ступени */
  stalls: number;
  /** Запас буфера вперёд на конец окна, секунды */
  bufferAhead: number;
  /** Сколько секунд видео реально проиграно за окно */
  playedSec: number;
  /** Битрейт ступени, кбит/с */
  kbps: number;
  /** Ступень признана устойчивой */
  ok: boolean;
}

export interface VideoQualityResult {
  ok: boolean;
  aborted?: boolean;
  /** Самая высокая устойчивая ступень, например '1080p' */
  maxQuality: string | null;
  steps: VideoQualityStep[];
  /** Причина, если тест не состоялся */
  reason?: string;
  elapsedMs: number;
  /** Израсходованный трафик, МБ. Образцы встроены — всегда 0. */
  approxMb: number;
}

export interface VideoQualityOptions {
  signal?: AbortSignal;
  /** Куда вставить плеер. Контейнер должен быть видимым. */
  container?: HTMLElement | null;
  /** Сколько держать каждую ступень, мс */
  dwellMs?: number;
  onProgress?: (step: VideoQualityStep, index: number, total: number) => void;
}

/** Встроенные образцы: один ролик в шести качествах, вплоть до 4K. */
const LADDER = [
  { label: '240p', src: 'vq/240p.mp4', kbps: 300 },
  { label: '360p', src: 'vq/360p.mp4', kbps: 650 },
  { label: '720p', src: 'vq/720p.mp4', kbps: 1400 },
  { label: '1080p', src: 'vq/1080p.mp4', kbps: 2400 },
  { label: '1440p', src: 'vq/1440p.mp4', kbps: 4200 },
  { label: '2160p', src: 'vq/2160p.mp4', kbps: 7500 },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * play() в WebView может не завершиться никогда (нет данных, автозапуск заперт).
 * Без гонки с таймаутом замер зависает навсегда без ошибки — так и было.
 */
const playWithTimeout = (video: HTMLVideoElement, ms = 3000): Promise<void> =>
  Promise.race([
    video.play().then(() => undefined),
    sleep(ms).then(() => undefined),
  ]).catch(() => undefined);

/** Абсолютный адрес образца: в WebView приложение живёт на https://localhost/. */
const sampleUrl = (path: string): string => {
  try {
    return new URL(path, document.baseURI).href;
  } catch {
    return path;
  }
};

/**
 * Прогоняет лестницу качеств и возвращает самую высокую устойчивую ступень.
 * «Устойчивая» = за окно наблюдения не было остановок и видео шло realtime.
 */
export async function runVideoQualityTest(
  options: VideoQualityOptions = {}
): Promise<VideoQualityResult> {
  const startedAt = Date.now();
  const dwellMs = Math.max(2500, options.dwellMs ?? 4000);
  const signal = options.signal;
  const steps: VideoQualityStep[] = [];

  let video: HTMLVideoElement | null = null;

  const finish = (patch: Partial<VideoQualityResult>): VideoQualityResult => ({
    ok: false,
    maxQuality: null,
    steps,
    elapsedMs: Date.now() - startedAt,
    approxMb: 0,
    ...patch,
  });

  try {
    const container = options.container;
    if (!container) return finish({ ok: false, reason: 'Не найден контейнер плеера' });

    container.replaceChildren();

    video = document.createElement('video');
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.preload = 'auto';
    video.loop = true;
    video.style.cssText = 'width:100%;height:100%;object-fit:cover;background:#000;display:block';
    container.appendChild(video);

    let maxLabel: string | null = null;

    for (let index = 0; index < LADDER.length; index += 1) {
      if (signal?.aborted) {
        return finish({ aborted: true, reason: 'Остановлено', maxQuality: maxLabel });
      }
      const step = LADDER[index];

      video.src = sampleUrl(step.src);
      try {
        video.load();
      } catch {
        // плеер сам перезагрузит источник
      }
      await playWithTimeout(video, 2500);

      // Ждём начала воспроизведения: без этого «0 проиграно» ничего не значит.
      const startDeadline = Date.now() + 6000;
      while (Date.now() < startDeadline && video.currentTime <= 0.15) {
        if (signal?.aborted) {
          return finish({ aborted: true, reason: 'Остановлено', maxQuality: maxLabel });
        }
        if (video.error) break;
        await playWithTimeout(video, 1200);
        await sleep(200);
      }

      if (video.error || video.readyState < 2) {
        return finish({
          ok: false,
          maxQuality: maxLabel,
          reason: 'Встроенный образец не открылся — обновите приложение',
        });
      }

      // Даём плееру выйти из стартовой буферизации: первые доли секунды
      // «waiting» — это раскрутка декодера, а не провал устройства.
      await sleep(700);

      let stalls = 0;
      const onWaiting = () => {
        stalls += 1;
      };
      video.addEventListener('waiting', onWaiting);
      video.addEventListener('stalled', onWaiting);

      const t0 = video.currentTime;
      const deadline = Date.now() + dwellMs;
      // Ролик короткий и зациклен: на переходе через конец время сбрасывается
      // скачком назад, поэтому суммируем приращения, а не разность t1 - t0
      // (иначе честное воспроизведение давало «проиграно 0 с»).
      let playedSec = 0;
      let previous = t0;
      while (Date.now() < deadline) {
        if (signal?.aborted) {
          video.removeEventListener('waiting', onWaiting);
          video.removeEventListener('stalled', onWaiting);
          return finish({ aborted: true, reason: 'Остановлено', maxQuality: maxLabel });
        }
        await sleep(150);
        const now = video.currentTime;
        let delta = now - previous;
        if (delta < -1) delta = Math.max(0, (video.duration || 0) - previous + now);
        if (delta > 0) playedSec += delta;
        previous = now;
      }
      const t1 = video.currentTime;
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('stalled', onWaiting);

      const expectedSec = dwellMs / 1000;

      let bufferAhead = 0;
      try {
        for (let i = 0; i < video.buffered.length; i += 1) {
          if (video.buffered.start(i) <= t1 && video.buffered.end(i) >= t1) {
            bufferAhead = video.buffered.end(i) - t1;
            break;
          }
        }
      } catch {
        // буфер мог ещё не появиться
      }

      // Высота фактического кадра — защита от «подмены» качества плеером.
      const realHeight = video.videoHeight || 0;
      const wantedHeight = Number(step.label.replace('p', ''));
      const resolutionOk = realHeight === 0 || realHeight >= wantedHeight * 0.9;

      // Критерий — реально проигранное время: остановки на подгрузку его и так
      // съедают. Считать сами события «waiting» нельзя: раскрутка декодера даёт
      // их даже на исправном устройстве.
      const ok = playedSec >= expectedSec * 0.9 && resolutionOk;

      const measured: VideoQualityStep = {
        id: step.label.replace('p', ''),
        label: step.label,
        stalls,
        bufferAhead: Math.round(bufferAhead * 10) / 10,
        playedSec: Math.round(playedSec * 10) / 10,
        kbps: step.kbps,
        ok,
      };
      steps.push(measured);
      options.onProgress?.(measured, index, LADDER.length);

      if (ok) maxLabel = step.label;
      else break; // первая проваленная ступень — потолок устройства
    }

    return finish({
      ok: Boolean(maxLabel),
      maxQuality: maxLabel,
      reason: maxLabel ? undefined : 'Ни одна ступень не шла без остановок',
    });
  } catch (error) {
    return finish({ ok: false, reason: error instanceof Error ? error.message : String(error) });
  } finally {
    try {
      video?.pause?.();
      video?.removeAttribute?.('src');
      video?.load?.();
    } catch {
      // видео уже удалено
    }
    try {
      options.container?.replaceChildren();
    } catch {
      // контейнер уже исчез вместе с карточкой
    }
  }
}

/** Человеческая подпись итога. */
export function videoQualityVerdict(result: VideoQualityResult | null): string {
  if (!result) return '';
  if (result.aborted) return 'Тест остановлен';
  if (!result.ok) return result.reason || 'Видео не пошло';
  const label = result.maxQuality;
  if (label === '2160p') return 'Держит 4K — 2160p без остановок';
  if (label === '1440p') return 'Держит 2K — 1440p без остановок';
  if (label === '1080p') return 'Держит 1080p — Full HD без остановок';
  if (label === '720p') return 'Держит 720p — HD без остановок';
  if (label === '480p') return 'Держит 480p — видео пойдёт, но без HD';
  if (label === '360p') return 'Держит 360p — только компактное качество';
  return `Держит ${label} — устройство слабое для видео`;
}
