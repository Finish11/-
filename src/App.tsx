import { mergeSiteMeasurement } from './lib/siteMeasurement';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Radar, Loader2 } from 'lucide-react';
import { Network } from '@capacitor/network';
import type { PluginListenerHandle } from '@capacitor/core';
import { isNativeApp, onNativeNetworkChanged } from './lib/nativeBridge';
import { applySkin, applyTheme, resolveTheme, useSettings } from './lib/appSettings';
import {
  apiFetch,
  hasExplicitLogout,
  markExplicitLogout,
  setStoredToken,
} from './lib/api';
import {
  buildNetworkContext,
  detectNativeNetworkStatus,
  detectNetworkContext,
  isNewerNetworkSequence,
  networkSnapshotKey,
  toClientConnection,
} from './lib/networkInfo';
import type {
  AppConfirmation,
  ClientConnectionInfo,
  Incident,
  ScanRecord,
  Site,
  User,
  VpnProfile,
  VpnSubscription,
} from './types';
import { ToastContainer, type ToastItem } from './components/Toast';
import { Skeleton } from './components/ui/kit';
import { AuthView, type AuthBootstrapPayload } from './components/AuthView';
import { Layout, type NavTab } from './components/Layout';
import { ScannerView } from './components/ScannerView';
import { SitesView } from './components/SitesView';
import { VpnMonitorView } from './components/VpnMonitorView';
import { IncidentsView } from './components/IncidentsView';
import { SpeedTestView } from './components/SpeedTestView';
import { confirmationNodeKey } from './lib/appConfirmations';
import type { YoutubeProbeResult } from './lib/youtubeSpeed';
import { HistoryView } from './components/HistoryView';
import { DiagnosticsView } from './components/DiagnosticsView';
import { installGlobalLogger } from './lib/appLogger';
import { PermissionOnboarding } from './components/PermissionOnboarding';

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);
  const [dataLoading, setDataLoading] = useState(false);

  const [activeTab, setActiveTab] = useState<NavTab>('scanner');
  // Настройки читаются до темского режима: тема — единственный источник.
  const [appSettings, updateAppSettings] = useSettings();
  // Тема — единственный источник в настройках (dark/light/system). Здесь только
  // вычисляем конечный темский режим: иначе локальный state расходился с
  // переключателем из SettingsSheet, и inputs/иконки показывали бы старую тему.
  const darkMode = resolveTheme(appSettings.theme) === 'dark';

  const [sites, setSites] = useState<Site[]>([]);
  const [scans, setScans] = useState<ScanRecord[]>([]);
  const [vpnProfiles, setVpnProfiles] = useState<VpnProfile[]>([]);
  const [subscriptions, setSubscriptions] = useState<VpnSubscription[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [confirmations, setConfirmations] = useState<AppConfirmation[]>([]);
  const [confirmationProfileId, setConfirmationProfileId] = useState<number | null>(null);

  const [connection, setConnection] = useState<ClientConnectionInfo | null>(null);
  const [connLoading, setConnLoading] = useState(false);
  const connectionRequest = useRef(0);
  const nativeSequence = useRef(0);
  const transportKey = useRef('');

  const [prefillIncidentScan, setPrefillIncidentScan] = useState<ScanRecord | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const showToast = useCallback(
    (type: ToastItem['type'], message: string) => {
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev, { id, type, message }]);
      // Авто-закрытие с анимацией выхода управляется ToastContainer.
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshConnection = useCallback(async () => {
    const request = ++connectionRequest.current;
    setConnLoading(true);
    try {
      const native = await detectNativeNetworkStatus();
      if (request !== connectionRequest.current) return;

      // Старый IP/город/оператор исчезает сразу при смене транспорта.
      const nextKey = networkSnapshotKey(native);
      if (isNativeApp() && nextKey !== transportKey.current) {
        transportKey.current = nextKey;
        setConnection(toClientConnection(buildNetworkContext(native, null, {
          networkTypeOverride: appSettings.networkType,
        })));
      }

      const ctx = await detectNetworkContext({
        networkTypeOverride: appSettings.networkType,
        nativeStatus: native,
      });
      if (request !== connectionRequest.current) return;
      if (ctx.changedDuringCheck) {
        // Быстрые LTE ↔ Wi-Fi переключения: не применяем GeoIP старого маршрута.
        window.setTimeout(() => { void refreshConnection(); }, 0);
        return;
      }
      const client = toClientConnection(ctx);
      // transportKey уже сохранён из системного native-статуса выше. Не заменяем
      // его ключом без sequence: иначе следующий poll снова сотрёт GeoIP.
      setConnection(client);
    } catch {
      // Системный callback или периодическая проверка повторит запрос.
    } finally {
      if (request === connectionRequest.current) setConnLoading(false);
    }
  }, [appSettings.networkType]);

  useEffect(() => {
    let disposed = false;
    let listener: PluginListenerHandle | undefined;
    void refreshConnection();
    const removeNative = isNativeApp()
      ? onNativeNetworkChanged((state) => {
          if (disposed || !isNewerNetworkSequence(state.sequence, nativeSequence.current)) return;
          nativeSequence.current = state.sequence ?? nativeSequence.current;
          void refreshConnection();
        })
      : () => {};

    // Запасной триггер. Его connectionType не используем: он может быть старым.
    if (isNativeApp()) {
      void Network.addListener('networkStatusChange', () => {
        if (!disposed) void refreshConnection();
      }).then((handle) => {
        if (disposed) void handle.remove();
        else listener = handle;
      }).catch(() => {});
    }
    const poll = window.setInterval(() => { void refreshConnection(); }, 30000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshConnection();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', refreshConnection);
    window.addEventListener('offline', refreshConnection);
    return () => {
      disposed = true;
      connectionRequest.current += 1;
      removeNative();
      if (listener) void listener.remove();
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', refreshConnection);
      window.removeEventListener('offline', refreshConnection);
    };
  }, [refreshConnection]);

  const applyBootstrap = useCallback(
    (payload: AuthBootstrapPayload) => {
      setStoredToken(payload.token);
      setUser(payload.user);
      if (payload.sites) setSites(payload.sites);
      if (payload.scans) setScans(payload.scans);
      if (payload.profiles) setVpnProfiles(payload.profiles);
      if (payload.subscriptions) setSubscriptions(payload.subscriptions);
      if (payload.incidents) setIncidents(payload.incidents);
      if (payload.confirmations) setConfirmations(payload.confirmations);
      setConfirmationProfileId(payload.confirmationProfileId ?? null);
      refreshConnection();
    },
    [refreshConnection]
  );

  const loadWorkspaceData = useCallback(async () => {
    setDataLoading(true);
    try {
      const [sitesRes, scansRes, vpnRes, incRes, subRes, confirmationsRes, routeRes] = await Promise.all([
        apiFetch<{ sites: Site[] }>('/api/sites'),
        apiFetch<{ scans: ScanRecord[] }>('/api/scans'),
        apiFetch<{ profiles: VpnProfile[] }>('/api/vpn-profiles'),
        apiFetch<{ incidents: Incident[] }>('/api/incidents'),
        apiFetch<{ subscriptions: VpnSubscription[] }>('/api/vpn-subscriptions'),
        apiFetch<{ confirmations: AppConfirmation[] }>('/api/app-confirmations'),
        apiFetch<{ profileId: number | null }>('/api/app-confirmations/route'),
      ]);
      setSites(sitesRes.sites);
      setScans(scansRes.scans);
      setVpnProfiles(vpnRes.profiles);
      setIncidents(incRes.incidents);
      setSubscriptions(subRes.subscriptions);
      setConfirmations(confirmationsRes.confirmations);
      setConfirmationProfileId(routeRes.profileId);
    } catch (err) {
      const status = (err as Error & { status?: number })?.status;
      if (status === 401) {
        setStoredToken(null);
        setUser(null);
        showToast('warning', 'Сессия истекла — войдите в аккаунт снова');
      } else {
        showToast('error', err instanceof Error ? err.message : 'Ошибка загрузки данных');
      }
    } finally {
      setDataLoading(false);
    }
  }, [showToast]);

  // Сквозной журнал: ставится один раз, до любых ошибок.
  useEffect(() => { installGlobalLogger(); }, []);

  // Initial auth bootstrap (uses existing session token or auto-signs into demo on first visit)
  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const me = await apiFetch<AuthBootstrapPayload>('/api/auth/me');
        if (!cancelled) {
          applyBootstrap(me);
        }
      } catch {
        if (!hasExplicitLogout()) {
          try {
            const demo = await apiFetch<AuthBootstrapPayload>('/api/auth/demo', {
              method: 'POST',
            });
            if (!cancelled) {
              applyBootstrap(demo);
            }
          } catch {
            // stay unauthenticated
          }
        }
      } finally {
        if (!cancelled) setBooting(false);
      }
    }
    init();
    return () => {
      cancelled = true;
    };
  }, [applyBootstrap]);

  // applyTheme() в writeSettings уже вешает класс light/dark на <html> и
  // обновляет тег theme-color. Здесь только ловим системную тему, чтобы
  // darkMode всегда соответствовал реальному применённому цвету.
  useEffect(() => {
    applyTheme(appSettings.theme);
    applySkin(appSettings.skin);
  }, [appSettings.theme, appSettings.skin]);

  const handleAuthenticated = (payload: AuthBootstrapPayload) => {
    applyBootstrap(payload);
    if (!payload.sites) {
      loadWorkspaceData();
    }
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    markExplicitLogout();
    setUser(null);
    setSites([]);
    setScans([]);
    setVpnProfiles([]);
    setIncidents([]);
    setSubscriptions([]);
    setConfirmations([]);
    setConfirmationProfileId(null);
    showToast('info', 'Вы вышли из аккаунта');
  };

  const handleScanSaved = (scan: ScanRecord) => {
    setScans((prev) => {
      const exists = prev.some((s) => s.id === scan.id);
      if (exists) {
        return prev.map((s) => (s.id === scan.id ? scan : s));
      }
      return [scan, ...prev];
    });

    if (scan.results && scan.results.length > 0) {
      const byId = new Map(
        scan.results.filter((r) => r.site_id).map((r) => [r.site_id!, r])
      );
      setSites((prev) => prev.map((site) => {
        const hit = byId.get(site.id);
        return hit ? mergeSiteMeasurement(site, { ...hit, checked_at: hit.checked_at || scan.created_at }) : site;
      }));
    }
  };

  const handleConfirmationSaved = (confirmation: AppConfirmation) => {
    setConfirmations((prev) => {
      const exists = prev.some((item) => item.id === confirmation.id);
      return exists
        ? prev.map((item) => item.id === confirmation.id ? confirmation : item)
        : [confirmation, ...prev];
    });
  };

  /**
   * Успешный замер до YouTube — это и есть проверка сервиса. Пишем тот же отзыв,
   * что человек ставил вручную («работает»), только автоматически, с честной
   * пометкой источника. Без этого замер жил отдельно от статуса: человек видел
   * цифру и одновременно «приложение не подтверждено».
   */
  const handleServiceMeasured = async (result: YoutubeProbeResult) => {
    const ip = connection?.ip && connection.ip !== '—' ? connection.ip : '';
    if (!result.ok || !ip) return;
    const profile = vpnProfiles.find((item) => item.id === confirmationProfileId) || null;
    const vpnOn = Boolean(connection?.vpn_detected || connection?.system_vpn);
    try {
      const response = await apiFetch<{ confirmation: AppConfirmation }>('/api/app-confirmations', {
        method: 'POST',
        body: JSON.stringify({
          service_id: 'youtube',
          domain: 'youtube.com',
          node_key: confirmationNodeKey(profile, vpnOn),
          profile_id: profile?.id ?? null,
          profile_name: profile?.name || (vpnOn ? 'VPN без указанного узла' : 'Прямое подключение'),
          exit_ip: ip,
          vpn_package: connection?.vpn_package || '',
          route_source: isNativeApp() ? 'system' : 'browser-manual',
          works: true,
        }),
      });
      handleConfirmationSaved(response.confirmation);
      void loadWorkspaceData();
      showToast('info', `YouTube: замер прошёл, сервис подтверждён автоматически (${result.mbps.toFixed(1)} Мбит/с).`);
    } catch {
      // Тихая неудача: замер важнее записи (например, нет связи с сервером).
    }
  };

  const handleConfirmationRoute = async (profileId: number | null) => {
    const res = await apiFetch<{ profileId: number | null }>('/api/app-confirmations/route', {
      method: 'PUT', body: JSON.stringify({ profile_id: profileId }),
    });
    setConfirmationProfileId(res.profileId);
  };

  const handleQuickReportIncident = (scan: ScanRecord) => {
    setPrefillIncidentScan(scan);
    setActiveTab('incidents');
  };

  if (booting) {
    return (
      <div className="app-bg min-h-screen flex flex-col items-center justify-center gap-4">
        <div
          className="w-14 h-14 rounded-2xl grid place-items-center anim-pulse-soft"
          style={{
            background: 'rgb(var(--accent) / 0.14)',
            border: '1px solid rgb(var(--accent) / 0.32)',
          }}
        >
          <Radar className="w-7 h-7" style={{ color: 'rgb(var(--accent))' }} />
        </div>
        <div className="flex items-center gap-2 text-sm font-medium text-dim">
          <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'rgb(var(--accent))' }} />
          Загрузка ПульсСети...
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
        <AuthView onAuthenticated={handleAuthenticated} showToast={showToast} />
      </>
    );
  }

  return (
    <>
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      <PermissionOnboarding />
      <Layout
        user={user}
        onUserUpdate={setUser}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        connection={connection}
        connLoading={connLoading}
        onRefreshConnection={refreshConnection}
        onLogout={handleLogout}
        counts={{
          sites: sites.filter((s) => Boolean(s.enabled)).length,
          vpnOnline: vpnProfiles.filter((p) => p.status === 'online' || p.status === 'degraded').length,
          vpnTotal: vpnProfiles.length,
          activeIncidents: incidents.filter((i) => i.status === 'active').length,
          scans: scans.length,
        }}
        darkMode={darkMode}
        onToggleTheme={() =>
          updateAppSettings({ theme: darkMode ? 'light' : 'dark' })
        }
        showToast={showToast}
      >
        {dataLoading && sites.length === 0 ? (
          <div className="space-y-4">
            <Skeleton className="h-14 w-3/4" />
            <Skeleton className="h-72 w-full" />
            <div className="grid sm:grid-cols-3 gap-3">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          </div>
        ) : (
          <>
            <div className={`anim-fade-up stagger-in ${activeTab === 'scanner' ? '' : 'hidden'}`}>
              <ScannerView
                user={user}
                sites={sites}
                latestScan={scans[0] || null}
                connection={connection}
                vpnProfiles={vpnProfiles}
                confirmations={confirmations}
                onConfirmationSaved={handleConfirmationSaved}
                confirmationProfileId={confirmationProfileId}
                onConfirmationRoute={handleConfirmationRoute}
                onConnectionDetected={() => { void refreshConnection(); }}
                onScanSaved={handleScanSaved}
                onQuickReportIncident={handleQuickReportIncident}
                onNavigateSites={() => setActiveTab('sites')}
                onNavigateVpn={() => setActiveTab('vpn')}
                hasNodes={vpnProfiles.length > 0}
                onSitesChanged={loadWorkspaceData}
                darkMode={darkMode}
                showToast={showToast}
              />
            </div>

            {activeTab === 'sites' && (
              <SitesView
                sites={sites}
                setSites={setSites}
                darkMode={darkMode}
                showToast={showToast}
              />
            )}

            {activeTab === 'vpn' && (
              <VpnMonitorView
                profiles={vpnProfiles}
                setProfiles={setVpnProfiles}
                subscriptions={subscriptions}
                setSubscriptions={setSubscriptions}
                confirmations={confirmations}
                connection={connection}
                connLoading={connLoading}
                onRefreshConnection={refreshConnection}
                darkMode={darkMode}
                showToast={showToast}
                lastScan={scans[0] ?? null}
              />
            )}

            {/* Экран не размонтируем: замер продолжается при переключении вкладок,
                а по завершении всплывает тост с результатом (см. SpeedTestView). */}
            <div className={`stagger-in ${activeTab === 'speed' ? '' : 'hidden'}`}>
              <SpeedTestView
                connection={connection}
                profiles={vpnProfiles}
                subscriptions={subscriptions}
                confirmationProfileId={confirmationProfileId}
                showToast={showToast}
                onServiceMeasured={(result) => void handleServiceMeasured(result)}
              />
            </div>

            {activeTab === 'incidents' && (
              <IncidentsView
                user={user}
                incidents={incidents}
                setIncidents={setIncidents}
                prefillFromScan={prefillIncidentScan}
                onClearPrefill={() => setPrefillIncidentScan(null)}
                darkMode={darkMode}
                showToast={showToast}
              />
            )}

            {activeTab === 'history' && (
              <HistoryView
                scans={scans}
                setScans={setScans}
                onGoToScanner={() => setActiveTab('scanner')}
                darkMode={darkMode}
                showToast={showToast}
              />
            )}

            {activeTab === 'diag' && (
              <DiagnosticsView showToast={showToast} />
            )}
          </>
        )}
      </Layout>
    </>
  );
}
export default App;
