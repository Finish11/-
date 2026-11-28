/**
 * Подменный нативный мост для стенда (simulator.html).
 *
 * Повторяет контракт ApkUpdaterPlugin.java: download / status / checkDownloaded /
 * install / getPermissionState / requestInstallPermission. Ничего не скачивает
 * по-настоящему — прогресс считается по таймеру, чтобы пройти весь поток
 * обновления (включая шаг разрешения) без телефона.
 */

export interface SimSettings {
  /** Разрешена ли установка из этого источника. */
  permissionGranted: boolean;
  /** Сколько миллисекунд «качается» APK. */
  downloadMs: number;
  /** Имитация обрыва загрузки. */
  failDownload: boolean;
}

export const simSettings: SimSettings = {
  permissionGranted: false,
  downloadMs: 4000,
  failDownload: false,
};

interface SimDownload {
  startedAt: number;
  total: number;
  fileName: string;
  failed: boolean;
  finished: boolean;
  aborted: boolean;
}

const downloads = new Map<number, SimDownload>();
let nextId = 1000;

/** Журнал событий стенда — его показывает панель управления. */
export const simLog: string[] = [];
export function logEvent(message: string): void {
  const time = new Date().toLocaleTimeString('ru-RU');
  simLog.unshift(`${time} · ${message}`);
  if (simLog.length > 40) simLog.pop();
  window.dispatchEvent(new CustomEvent('simlog'));
}

const APK_SIZE = 5_242_880; // 5 МБ, как у реального релиза
const RELEASE_VERSION = '9.9.9';

function tick(download: SimDownload): void {
  const elapsed = Date.now() - download.startedAt;
  if (simSettings.failDownload) {
    download.failed = true;
    return;
  }
  if (elapsed >= simSettings.downloadMs) download.finished = true;
}

export const simBridge = {
  async getRelease() {
    logEvent('getRelease() → релиз 9.9.9');
    return {
      body:
        `Версия: ${RELEASE_VERSION} (versionCode 999999999)\n\n` +
        'Что нового\n' +
        '- Обновление ставится из приложения: прогресс внутри карточки, затем кнопка «Установить».\n' +
        '- Убрана гонка двух системных окон из-за которой экран мигал.\n' +
        '- Загрузка больше не уходит в шторку уведомлений.',
      html_url: 'https://github.com/Finish11/-/releases/tag/android-latest',
      assets: [
        {
          name: 'pulsenet-9.9.9.apk',
          browser_download_url: 'https://example.invalid/pulsenet-9.9.9.apk',
          size: APK_SIZE,
        },
      ],
    };
  },

  async download(options: { url: string; fileName?: string }) {
    const id = nextId++;
    downloads.set(id, {
      startedAt: Date.now(),
      total: APK_SIZE,
      fileName: options.fileName || 'pulsenet-update.apk',
      failed: false,
      finished: false,
      aborted: false,
    });
    logEvent(`download(${options.fileName}) → id ${id}`);
    return { downloadId: id };
  },

  async status(options: { downloadId: string }) {
    const id = Number(options.downloadId);
    const download = downloads.get(id);
    if (!download) {
      logEvent(`status(${id}) → нет такой загрузки`);
      return { state: 0, progress: 0, bytes: 0, total: 0 };
    }
    tick(download);
    const elapsed = Math.min(Date.now() - download.startedAt, simSettings.downloadMs);
    const progress = download.finished ? 100 : Math.round((elapsed / simSettings.downloadMs) * 100);
    const bytes = download.finished ? APK_SIZE : Math.round((progress / 100) * APK_SIZE);
    const state = download.failed ? 16 : download.finished ? 8 : 2;
    return { state, progress, bytes, total: APK_SIZE };
  },

  async checkDownloaded(options: { downloadId: string }) {
    const id = Number(options.downloadId);
    const download = downloads.get(id);
    const exists = Boolean(download && download.finished && !download.failed);
    logEvent(`checkDownloaded(${id}) → ${exists ? 'файл на диске' : 'файла нет'}`);
    return {
      exists,
      size: exists ? APK_SIZE : 0,
      fileName: download?.fileName || 'pulsenet-update.apk',
      canInstall: simSettings.permissionGranted,
      androidSdk: 34,
    };
  },

  async getPermissionState() {
    return { canInstall: simSettings.permissionGranted, androidSdk: 34 };
  },

  async requestInstallPermission() {
    logEvent(
      simSettings.permissionGranted
        ? 'requestInstallPermission() → разрешение уже есть'
        : 'requestInstallPermission() → открылась бы страница настроек'
    );
    return {
      canInstall: simSettings.permissionGranted,
      opened: !simSettings.permissionGranted,
      androidSdk: 34,
    };
  },

  async install(options: { downloadId: string }) {
    const id = Number(options.downloadId);
    const download = downloads.get(id);
    if (!simSettings.permissionGranted) {
      logEvent('install() → система требует разрешение');
      return { needsPermission: true };
    }
    if (!download || !download.finished) {
      throw new Error('Файл ещё не скачан');
    }
    logEvent('install() → открылся системный установщик');
    return { needsPermission: false, size: APK_SIZE };
  },
};

/** Сброс стенда: новая «сессия» приложения без перезагрузки страницы. */
export function resetSim(): void {
  downloads.clear();
  nextId = 1000;
  logEvent('стенд сброшен');
}
