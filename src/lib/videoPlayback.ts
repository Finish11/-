/**
 * Реальный тест качества видео (HLS).
 *
 * Играем настоящий поток с лестницей битрейтов (тот же принцип, что у YouTube:
 * один ролик в нескольких качествах) и поднимаем ступени 240p → 1080p.
 * На каждой ступени считаем остановки на подгрузку и то, сколько видео реально
 * проиграно. Итог — самая высокая ступень, которая шла без остановок.
 *
 * Почему HLS, а не встраивание YouTube: iframe-плеер требует валидный http(s)
 * origin и доступность youtube.com — с file:// он отдаёт ошибку 153, а в WebView
 * без доступа к youtube.com вообще не поднимается. HLS даёт честный замер
 * буферизации и работает всюду. Доступность самого YouTube измеряет отдельный
 * пробник (youtubeSpeed.ts).
 *
 * Трафик: прогон качает настоящее видео — десятки мегабайт. Поэтому интерфейс
 * спрашивает согласие один раз.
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
  /** Оценка израсходованного трафика, МБ */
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

/** Публичные многоступенчатые HLS-потоки: берём первый доступный. */
const TEST_STREAMS = [
  'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
  'https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_ts/master.m3u8',
  'https://bitdash-a.akamaihd.net/content/MI201109210084_1/m3u8s/f08e80da-bf1d-4e3d-8899-f0f6155f6efa.m3u8',
];

/** Какие высоты проверяем и в каком порядке. */
const TARGET_HEIGHTS = [240, 360, 480, 720, 1080];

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

/**
 * Прогоняет лестницу качеств и возвращает самую высокую устойчивую ступень.
 * «Устойчивая» = за окно наблюдения не было остановок и видео шло realtime.
 */
export async function runVideoQualityTest(
  options: VideoQualityOptions = {}
): Promise<VideoQualityResult> {
  const startedAt = Date.now();
  const dwellMs = Math.max(2500, options.dwellMs ?? 5000);
  const signal = options.signal;
  const steps: VideoQualityStep[] = [];
  let approxMb = 0;

  let video: HTMLVideoElement | null = null;
  let hls: { destroy?: () => void; currentLevel?: number } | null = null;

  const finish = (patch: Partial<VideoQualityResult>): VideoQualityResult => ({
    ok: false,
    maxQuality: null,
    steps,
    elapsedMs: Date.now() - startedAt,
    approxMb: Math.round(approxMb * 10) / 10,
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
    video.style.cssText = 'width:100%;height:100%;object-fit:cover;background:#000;display:block';
    container.appendChild(video);

    const mod = await import('hls.js');
    const Hls = mod.default;
    if (!Hls.isSupported()) {
      return finish({
        ok: false,
        reason: 'Этот WebView не поддерживает HLS — тест качества видео недоступен',
      });
    }

    // enableWorker: false — в Android WebView worker из blob может молча не
    // подняться, и замер зависает без ошибок (проверено на эмуляторе).
    const instance = new Hls({ enableWorker: false, lowLatencyMode: false, backBufferLength: 30 });
    hls = instance as unknown as { destroy?: () => void; currentLevel?: number };

    instance.attachMedia(video);

    // Пробуем потоки по очереди: один недоступный хост не должен ломать замер.
    let loadedStream = '';
    let lastError = '';
    for (const stream of TEST_STREAMS) {
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('список качеств не пришёл за 12 с')), 12000);
          const onParsed = () => {
            clearTimeout(timer);
            resolve();
          };
          const onError = (_event: unknown, data: { fatal?: boolean; details?: string }) => {
            if (data?.fatal) {
              clearTimeout(timer);
              reject(new Error(data.details || 'ошибка загрузки'));
            }
          };
          instance.on(Hls.Events.MANIFEST_PARSED, onParsed);
          instance.on(Hls.Events.ERROR, onError);
          instance.loadSource(stream);
        });
        loadedStream = stream;
        break;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    if (!loadedStream) {
      return finish({
        ok: false,
        reason: `Ни один тестовый поток не открылся: ${lastError || 'нет ответа'}`,
      });
    }
    if (signal?.aborted) return finish({ aborted: true, reason: 'Остановлено' });

    const levels: Array<{ index: number; height: number; bitrate: number }> = (
      instance.levels || []
    )
      .map((level: { height?: number; bitrate?: number }, index: number) => ({
        index,
        height: Number(level.height) || 0,
        bitrate: Number(level.bitrate) || 0,
      }))
      .filter((level: { height: number }) => level.height > 0)
      .sort((a: { height: number }, b: { height: number }) => a.height - b.height);

    const ladder = TARGET_HEIGHTS.map((height) => {
      const candidates = levels.filter((level) => level.height <= height);
      const best = candidates[candidates.length - 1];
      return best ? { height, level: best } : null;
    }).filter(Boolean) as Array<{
      height: number;
      level: { index: number; height: number; bitrate: number };
    }>;

    if (ladder.length === 0) {
      return finish({ ok: false, reason: 'В потоке нет пригодных ступеней качества' });
    }

    try {
      await playWithTimeout(video);
    } catch {
      // Автозапуск мог быть отклонён — проверим по времени ниже.
    }

    const startDeadline = Date.now() + 8000;
    let moving = false;
    while (Date.now() < startDeadline) {
      if (signal?.aborted) return finish({ aborted: true, reason: 'Остановлено' });
      if (video.currentTime > 0.3) {
        moving = true;
        break;
      }
      try {
        await playWithTimeout(video, 1500);
      } catch {
        // ждём дальше
      }
      await sleep(250);
    }
    if (!moving) {
      return finish({
        ok: false,
        reason: 'Видео не начало воспроизводиться: поток недоступен или автозапуск заблокирован',
      });
    }

    let maxLabel: string | null = null;

    for (let index = 0; index < ladder.length; index += 1) {
      if (signal?.aborted) {
        return finish({ aborted: true, reason: 'Остановлено', maxQuality: maxLabel });
      }
      const step = ladder[index];

      try {
        instance.currentLevel = step.level.index;
      } catch {
        // плеер мог не принять уровень — измеряем на текущем
      }
      await sleep(1200);

      // Остановки считаем только в окне измерения: само переключение может
      // дать короткий провал, и это не вина канала.
      let stalls = 0;
      const onWaiting = () => {
        stalls += 1;
      };
      video.addEventListener('waiting', onWaiting);
      video.addEventListener('stalled', onWaiting);

      const t0 = video.currentTime;
      const deadline = Date.now() + dwellMs;
      while (Date.now() < deadline) {
        if (signal?.aborted) {
          video.removeEventListener('waiting', onWaiting);
          video.removeEventListener('stalled', onWaiting);
          return finish({ aborted: true, reason: 'Остановлено', maxQuality: maxLabel });
        }
        await sleep(250);
      }
      const t1 = video.currentTime;
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('stalled', onWaiting);

      const playedSec = Math.max(0, t1 - t0);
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

      const ok = stalls === 0 && playedSec >= expectedSec * 0.7;
      approxMb += ((step.level.bitrate || 2_000_000) * dwellMs) / 1000 / 8 / 1024 / 1024;

      const measured: VideoQualityStep = {
        id: String(step.height),
        label: `${step.height}p`,
        stalls,
        bufferAhead: Math.round(bufferAhead * 10) / 10,
        playedSec: Math.round(playedSec * 10) / 10,
        kbps: Math.round((step.level.bitrate || 0) / 1000),
        ok,
      };
      steps.push(measured);
      options.onProgress?.(measured, index, ladder.length);

      if (ok) maxLabel = `${step.height}p`;
      else break; // первая проваленная ступень — потолок канала
    }

    return finish({
      ok: Boolean(maxLabel),
      maxQuality: maxLabel,
      reason: maxLabel ? undefined : 'Ни одна ступень не держалась без остановок',
    });
  } catch (error) {
    return finish({ ok: false, reason: error instanceof Error ? error.message : String(error) });
  } finally {
    try {
      hls?.destroy?.();
    } catch {
      // плеер мог не создаться
    }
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
  if (label === '1080p') return 'Держит 1080p — Full HD без остановок';
  if (label === '720p') return 'Держит 720p — HD без остановок';
  if (label === '480p') return 'Держит 480p — видео пойдёт, но без HD';
  if (label === '360p') return 'Держит 360p — только компактное качество';
  return `Держит ${label} — канал слабый для видео`;
}
