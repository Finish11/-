import React, { useEffect, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { CheckCircle2, Download, Loader2, ShieldCheck, Sparkles, TriangleAlert, X } from 'lucide-react';
import { Button } from './ui/kit';
import {
  ApkUpdater,
  checkForUpdateResult,
  isUpdateSupported,
  RELEASE_PAGE,
  type UpdateInfo,
} from '../lib/appUpdate';

interface UpdateCardProps {
  /** Оставлен для совместимости вызовов: оформление берётся из CSS-переменных. */
  darkMode?: boolean;
  showToast: (type: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}

/**
 * idle        — проверяем / обновления нет
 * ready       — обновление найдено, предлагаем скачать
 * downloading — качаем внутри приложения, показываем проценты
 * downloaded  — APK на диске, ждём нажатия «Установить»
 * permission  — нет разрешения на установку из этого источника
 * granting    — открыта системная страница разрешения, ждём возврата
 * installing  — системный установщик открыт
 * error       — понятная причина + повтор
 */
type Phase =
  | 'idle'
  | 'ready'
  | 'downloading'
  | 'downloaded'
  | 'permission'
  | 'granting'
  | 'installing'
  | 'error';

/** Короткий список изменений из описания релиза (без служебных строк). */
function extractHighlights(notes: string): string[] {
  return notes
    .split('\n')
    .map((l) => l
      // Снимаем markdown: в описании релиза жирный текст приходит как «**…**»,
      // и в карточке он показывался звёздочками.
      .replace(/^[-*•]\s*/, '')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/__(.+?)__/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .trim())
    .filter(
      (l) =>
        l.length > 8 &&
        !/^(версия|коммит|собрано|прямая ссылка|установка|подпись|что нового|изменения|основные изменения)/i.test(
          l
        ) &&
        !l.startsWith('http')
    )
    .slice(0, 3);
}

function formatMb(bytes: number): string {
  if (!bytes) return '0 МБ';
  return `${(bytes / 1048576).toFixed(1)} МБ`;
}

/**
 * Карточка обновления.
 *
 * Последний шаг намеренно ручной: «скачали → нажали Установить».
 * Автоматическая цепочка «скачали → сами открыли настройки разрешения →
 * сами открыли установщик» на реальных прошивках открывала два системных
 * окна подряд: страница настроек мигала и сразу возвращала в приложение,
 * а установка не начиналась.
 */
export const UpdateCard: React.FC<UpdateCardProps> = ({ showToast }) => {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState(0);
  const [downloadedBytes, setDownloadedBytes] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState('');

  const downloadId = useRef<number | null>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generation = useRef(0);
  const busy = useRef(false);

  /* ---------------- проверка обновления ---------------- */
  useEffect(() => {
    if (!isUpdateSupported()) return;
    let alive = true;
    const timer = setTimeout(() => {
      checkForUpdateResult()
        .then((result) => {
          if (!alive || !result.update) return;
          setInfo(result.update);
          setPhase('ready');
        })
        .catch(() => undefined);
    }, 800);
    return () => {
      alive = false;
      generation.current += 1;
      clearTimeout(timer);
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, []);

  const stopPolling = () => {
    if (pollTimer.current) {
      clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
  };

  /* ---------------- загрузка ---------------- */
  const beginDownload = async (target: UpdateInfo) => {
    if (busy.current) return;
    busy.current = true;
    const gen = ++generation.current;
    stopPolling();
    downloadId.current = null;
    setPhase('downloading');
    setProgress(0);
    setDownloadedBytes(0);
    setError('');

    try {
      const started = await ApkUpdater.download({
        url: target.downloadUrl,
        fileName: `pulsenet-${target.version}.apk`,
      });
      if (gen !== generation.current) return;

      const id = Number(started && started.downloadId);
      if (!Number.isFinite(id) || id <= 0) {
        setPhase('error');
        setError('Android не начал загрузку. Проверьте, что системный «Загрузчик» включён.');
        return;
      }
      downloadId.current = id;

      let missing = 0;
      const poll = async () => {
        try {
          const status = await ApkUpdater.status({ downloadId: String(id) });
          if (gen !== generation.current) return;
          setProgress(status.progress || 0);
          if (typeof status.bytes === 'number') setDownloadedBytes(status.bytes);

          if (status.state === 8) {
            stopPolling();
            setProgress(100);
            // Файл мог не сохраниться: проверяем на диске до вызова установщика.
            try {
              const ready = await ApkUpdater.checkDownloaded({ downloadId: String(id) });
              if (gen !== generation.current) return;
              if (!ready.exists) {
                setPhase('error');
                setError('Загрузка завершилась, но файл не найден. Начните заново.');
                return;
              }
              setDownloadedBytes(ready.size || 0);
            } catch {
              // Проверка не критична: установку всё равно предложим.
            }
            setPhase('downloaded');
            return;
          }
          if (status.state === 16) {
            stopPolling();
            setPhase('error');
            setError('Загрузка прервалась. Проверьте интернет и попробуйте снова.');
            return;
          }
          if (status.state === 0) {
            missing += 1;
            if (missing >= 5) {
              stopPolling();
              setPhase('error');
              setError('Android не нашёл системную загрузку. Начните её заново.');
              return;
            }
          } else {
            missing = 0;
          }
          pollTimer.current = setTimeout(() => void poll(), 700);
        } catch {
          if (gen !== generation.current) return;
          stopPolling();
          setPhase('error');
          setError('Не удалось получить статус загрузки. Попробуйте ещё раз.');
        }
      };
      pollTimer.current = setTimeout(() => void poll(), 700);
    } catch (err) {
      if (gen === generation.current) {
        setPhase('error');
        setError(err instanceof Error ? err.message : 'Не удалось начать загрузку');
      }
    } finally {
      busy.current = false;
    }
  };

  /* ---------------- установка ---------------- */
  /** «Установить»: пускаем сразу, если разрешено; иначе показываем шаг разрешения. */
  const handleInstall = async () => {
    if (downloadId.current == null || busy.current) return;
    busy.current = true;
    setError('');
    try {
      const perm = await ApkUpdater.getPermissionState();
      if (!perm.canInstall) {
        setPhase('permission');
        return;
      }
      setPhase('installing');
      const res = await ApkUpdater.install({ downloadId: String(downloadId.current) });
      if (res.needsPermission) {
        setPhase('permission');
        return;
      }
      showToast('success', 'Установщик открыт — подтвердите обновление');
    } catch (err) {
      setPhase('permission');
      setError(err instanceof Error ? err.message : 'Не удалось открыть установщик');
    } finally {
      busy.current = false;
    }
  };

  /** «Разрешить установку»: открываем ТОЛЬКО системную страницу разрешения. */
  const requestPermission = async () => {
    if (busy.current) return;
    busy.current = true;
    setError('');
    try {
      const res = await ApkUpdater.requestInstallPermission();
      if (res.canInstall) {
        setPhase('downloaded');
        showToast('success', 'Разрешение уже выдано — нажмите «Установить»');
      } else if (res.opened) {
        setPhase('granting');
      } else {
        setPhase('permission');
        setError('Системная страница разрешений не открылась. Разрешите установку в настройках вручную');
      }
    } catch (err) {
      setPhase('permission');
      setError(err instanceof Error ? err.message : 'Не удалось запросить разрешение');
    } finally {
      busy.current = false;
    }
  };

  /* Возврат из системных настроек: только проверяем разрешение и подсказываем
     следующий шаг. Установку сами не запускаем — иначе получается цикл
     «окно открылось-закрылось». */
  useEffect(() => {
    if (phase !== 'granting' && phase !== 'installing') return;
    let disposed = false;
    let remove: (() => void) | undefined;
    CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (!isActive || disposed) return;
      if (phase === 'installing') {
        setPhase('downloaded');
        return;
      }
      void ApkUpdater.getPermissionState()
        .then((permission) => {
          if (disposed) return;
          if (permission.canInstall) {
            setPhase('downloaded');
            showToast('success', 'Разрешение выдано — нажмите «Установить»');
          } else {
            setPhase('permission');
          }
        })
        .catch(() => {
          if (!disposed) setPhase('permission');
        });
    })
      .then((h) => {
        if (disposed) void h.remove();
        else remove = () => void h.remove();
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      remove?.();
    };
  }, [phase, showToast]);

  if (!info || dismissed) return null;

  const highlights = extractHighlights(info.notes);
  const busyPhase = phase === 'downloading' || phase === 'installing' || phase === 'granting';

  const title =
    phase === 'downloading'
      ? `Загрузка обновления ${info.version}`
      : phase === 'downloaded'
      ? `Обновление ${info.version} скачано`
      : phase === 'permission' || phase === 'granting'
      ? 'Нужно разрешение на установку'
      : phase === 'installing'
      ? 'Установщик открыт'
      : info.version === info.currentVersion
      ? `Свежая сборка ${info.version}`
      : `Доступно обновление ${info.version}`;

  const subtitle =
    phase === 'downloading'
      ? `${progress}% · ${formatMb(downloadedBytes)} из ${info.sizeMb} МБ`
      : phase === 'downloaded'
      ? `Готово к установке · ${info.sizeMb} МБ. Нажмите «Установить» — обновится поверх, данные сохранятся.`
      : phase === 'granting'
      ? 'Включите «Разрешить установку из этого источника» для ПульсСети и вернитесь в приложение.'
      : phase === 'permission'
      ? 'Android требует разрешение на установку APK из ПульсСети. Это системное требование, спрашивается один раз.'
      : phase === 'installing'
      ? 'Подтвердите обновление в системном окне.'
      : 'Новая версия собрана: свежие проверки и исправления.';
  // Версия та же, изменилась только сборка — иначе строка «сейчас 1.11.32» рядом
  // с «доступно 1.11.32» читается как поломка.
  const sameVersion = info.version === info.currentVersion;
  const versionLine = sameVersion
    ? `номер версии тот же, файл новее · ${info.sizeMb} МБ`
    : `сейчас ${info.currentVersion} · ${info.sizeMb} МБ`;

  return (
    <div
      className="mb-3 rounded-2xl border p-3.5 relative overflow-hidden anim-drop"
      style={{ borderColor: 'rgb(var(--accent) / 0.35)', background: 'var(--surface)' }}
    >
      <div className="flex items-start gap-2.5">
        <div
          className="w-9 h-9 rounded-xl grid place-items-center shrink-0"
          style={{ background: 'var(--accent-soft)', color: 'rgb(var(--accent))' }}
        >
          {phase === 'downloaded' ? (
            <CheckCircle2 className="w-[18px] h-[18px]" style={{ color: 'rgb(var(--success))' }} />
          ) : phase === 'downloading' ? (
            <Loader2 className="w-[18px] h-[18px] animate-spin" />
          ) : phase === 'permission' || phase === 'granting' ? (
            <ShieldCheck className="w-[18px] h-[18px]" />
          ) : (
            <Sparkles className="w-[18px] h-[18px]" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-sm font-extrabold">{title}</h3>
            <span
              className="text-[9.5px] font-mono px-1.5 py-0.5 rounded-md text-muted"
              style={{ background: 'var(--surface-2)' }}
            >
              {versionLine}
            </span>
          </div>

          <p className="text-[11px] text-dim mt-1 leading-snug">{subtitle}</p>

          {highlights.length > 0 && (phase === 'ready' || phase === 'idle') && (
            <ul className="mt-2 space-y-0.5">
              {highlights.map((line, i) => (
                <li key={i} className="text-[11px] text-dim flex gap-1.5">
                  <span className="shrink-0" style={{ color: 'rgb(var(--accent))' }}>
                    •
                  </span>
                  <span className="line-clamp-2">{line}</span>
                </li>
              ))}
            </ul>
          )}

          {(phase === 'downloading' || phase === 'downloaded' || phase === 'installing') && (
            <div
              className="mt-2.5 h-1.5 rounded-full overflow-hidden"
              style={{ background: 'var(--surface-2)' }}
            >
              <div
                className="h-full w-full origin-left rounded-full transition-transform duration-500"
                style={{
                  transform: `scaleX(${(phase === 'downloading' ? progress : 100) / 100})`,
                  background: 'linear-gradient(90deg, rgb(var(--accent)), rgb(var(--success)))',
                }}
              />
            </div>
          )}

          {phase === 'error' && (
            <div
              className="mt-2 flex items-start gap-1.5 text-[11px]"
              style={{ color: 'rgb(var(--danger))' }}
            >
              <TriangleAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                {error}. Можно{' '}
                <a href={RELEASE_PAGE} target="_blank" rel="noreferrer" className="underline">
                  скачать вручную со страницы релиза
                </a>
                .
              </span>
            </div>
          )}

          <div className="flex items-center gap-2 mt-3 flex-wrap">
            {phase === 'ready' && (
              <Button
                variant="primary"
                size="sm"
                icon={<Download className="w-3.5 h-3.5" />}
                onClick={() => void beginDownload(info)}
              >
                Скачать обновление
              </Button>
            )}

            {phase === 'downloaded' && (
              <Button
                variant="primary"
                size="sm"
                icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                onClick={() => void handleInstall()}
              >
                Установить
              </Button>
            )}

            {(phase === 'permission' || phase === 'granting') && (
              <Button
                variant="primary"
                size="sm"
                icon={<ShieldCheck className="w-3.5 h-3.5" />}
                onClick={() => void requestPermission()}
              >
                {phase === 'granting' ? 'Открыть настройки снова' : 'Разрешить установку'}
              </Button>
            )}

            {phase === 'permission' && (
              <Button variant="soft" size="sm" onClick={() => setPhase('downloaded')}>
                Назад
              </Button>
            )}

            {phase === 'error' && (
              <Button
                variant="primary"
                size="sm"
                icon={<Download className="w-3.5 h-3.5" />}
                onClick={() => void beginDownload(info)}
              >
                Попробовать снова
              </Button>
            )}

            {busyPhase && (
              <span className="text-[11px] text-muted font-mono">
                {phase === 'downloading' ? 'не закрывайте приложение' : 'ждём систему'}
              </span>
            )}

            {phase !== 'downloading' && (
              <a
                href={RELEASE_PAGE}
                target="_blank"
                rel="noreferrer"
                className="text-[11px] text-muted hover:text-[color:var(--text)] underline decoration-dotted"
              >
                что нового
              </a>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            generation.current += 1;
            stopPolling();
            setPhase('idle');
            setDismissed(true);
          }}
          className="tap-icon tap text-muted hover:text-[color:var(--text)] shrink-0"
          aria-label="Скрыть"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
