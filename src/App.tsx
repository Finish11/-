import React, { useCallback, useEffect, useState } from 'react';
import { Radar, Loader2 } from 'lucide-react';
import {
  apiFetch,
  hasExplicitLogout,
  markExplicitLogout,
  setStoredToken,
} from './lib/api';
import { detectCurrentConnection } from './lib/scanner';
import type {
  ClientConnectionInfo,
  Incident,
  ScanRecord,
  Site,
  User,
  VpnProfile,
  VpnSubscription,
} from './types';
import { ToastContainer, type ToastItem } from './components/Toast';
import { AuthView, type AuthBootstrapPayload } from './components/AuthView';
import { Layout, type NavTab } from './components/Layout';
import { ScannerView } from './components/ScannerView';
import { SitesView } from './components/SitesView';
import { VpnMonitorView } from './components/VpnMonitorView';
import { IncidentsView } from './components/IncidentsView';
import { HistoryView } from './components/HistoryView';
import { SpeedTestView } from './components/SpeedTestView';
import { VideoQualityView } from './components/VideoQualityView';

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);
  const [dataLoading, setDataLoading] = useState(false);

  const [activeTab, setActiveTab] = useState<NavTab>('scanner');

  const [sites, setSites] = useState<Site[]>([]);
  const [scans, setScans] = useState<ScanRecord[]>([]);
  const [vpnProfiles, setVpnProfiles] = useState<VpnProfile[]>([]);
  const [subscriptions, setSubscriptions] = useState<VpnSubscription[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);

  const [connection, setConnection] = useState<ClientConnectionInfo | null>(null);
  const [connLoading, setConnLoading] = useState(false);

  const [prefillIncidentScan, setPrefillIncidentScan] = useState<ScanRecord | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const showToast = useCallback(
    (type: ToastItem['type'], message: string) => {
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev, { id, type, message }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4200);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshConnection = useCallback(async () => {
    setConnLoading(true);
    try {
      const info = await detectCurrentConnection('live');
      setConnection(info);
    } finally {
      setConnLoading(false);
    }
  }, []);

  const applyBootstrap = useCallback(
    (payload: AuthBootstrapPayload) => {
      setStoredToken(payload.token);
      setUser(payload.user);
      if (payload.sites) setSites(payload.sites);
      if (payload.scans) setScans(payload.scans);
      if (payload.profiles) setVpnProfiles(payload.profiles);
      if (payload.subscriptions) setSubscriptions(payload.subscriptions);
      if (payload.incidents) setIncidents(payload.incidents);
      refreshConnection();
    },
    [refreshConnection]
  );

  const loadWorkspaceData = useCallback(async () => {
    setDataLoading(true);
    try {
      const [sitesRes, scansRes, vpnRes, incRes, subRes] = await Promise.all([
        apiFetch<{ sites: Site[] }>('/api/sites'),
        apiFetch<{ scans: ScanRecord[] }>('/api/scans'),
        apiFetch<{ profiles: VpnProfile[] }>('/api/vpn-profiles'),
        apiFetch<{ incidents: Incident[] }>('/api/incidents'),
        apiFetch<{ subscriptions: VpnSubscription[] }>('/api/vpn-subscriptions'),
      ]);
      setSites(sitesRes.sites);
      setScans(scansRes.scans);
      setVpnProfiles(vpnRes.profiles);
      setIncidents(incRes.incidents);
      setSubscriptions(subRes.subscriptions);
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
      setSites((prev) =>
        prev.map((s) => {
          const hit = byId.get(s.id);
          if (!hit) return s;
          return {
            ...s,
            last_status: hit.status,
            last_latency_ms: hit.latency_ms,
            last_checked_at: scan.created_at,
          };
        })
      );
    }
  };

  const handleQuickReportIncident = (scan: ScanRecord) => {
    setPrefillIncidentScan(scan);
    setActiveTab('incidents');
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-bg text-primary flex flex-col items-center justify-center gap-4 app-aurora">
        <div className="w-14 h-14 rounded-2xl bg-accent/15 border border-accent/30 flex items-center justify-center shadow-glow">
          <Radar className="w-7 h-7 text-accent animate-pulse" />
        </div>
        <div className="flex items-center gap-2 text-sm text-tertiary font-medium">
          <Loader2 className="w-4 h-4 animate-spin text-accent" />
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
          vpnOnline: vpnProfiles.filter((p) => p.status === 'online').length,
          vpnTotal: vpnProfiles.length,
          activeIncidents: incidents.filter((i) => i.status === 'active').length,
          scans: scans.length,
        }}
        showToast={showToast}
      >
        {dataLoading && sites.length === 0 ? (
          <div className="space-y-4 animate-pulse">
            <div className="h-14 rounded-2xl bg-surface-3/60" />
            <div className="h-72 rounded-3xl bg-surface-3/60" />
            <div className="grid sm:grid-cols-3 gap-3">
              <div className="h-24 rounded-2xl bg-surface-3/60" />
              <div className="h-24 rounded-2xl bg-surface-3/60" />
              <div className="h-24 rounded-2xl bg-surface-3/60" />
            </div>
          </div>
        ) : (
          <>
            {/* Все вкладки остаются смонтированными, чтобы фоновые задачи
                (скан, замер скорости) не прерывались при переключении. */}
            <div className={activeTab === 'scanner' ? '' : 'hidden'}>
              <ScannerView
                user={user}
                sites={sites}
                latestScan={scans[0] || null}
                connection={connection}
                onConnectionDetected={setConnection}
                onScanSaved={handleScanSaved}
                onQuickReportIncident={handleQuickReportIncident}
                onNavigateSites={() => setActiveTab('sites')}
                showToast={showToast}
              />
            </div>

            <div className={activeTab === 'sites' ? '' : 'hidden'}>
              <SitesView sites={sites} setSites={setSites} showToast={showToast} />
            </div>

            <div className={activeTab === 'vpn' ? '' : 'hidden'}>
              <VpnMonitorView
                profiles={vpnProfiles}
                setProfiles={setVpnProfiles}
                subscriptions={subscriptions}
                setSubscriptions={setSubscriptions}
                connection={connection}
                connLoading={connLoading}
                onRefreshConnection={refreshConnection}
                showToast={showToast}
              />
            </div>

            <div className={activeTab === 'incidents' ? '' : 'hidden'}>
              <IncidentsView
                user={user}
                incidents={incidents}
                setIncidents={setIncidents}
                prefillFromScan={prefillIncidentScan}
                onClearPrefill={() => setPrefillIncidentScan(null)}
                showToast={showToast}
              />
            </div>

            <div className={activeTab === 'history' ? '' : 'hidden'}>
              <HistoryView
                scans={scans}
                setScans={setScans}
                onGoToScanner={() => setActiveTab('scanner')}
                showToast={showToast}
              />
            </div>

            <div className={activeTab === 'speed' ? '' : 'hidden'}>
              <SpeedTestView showToast={showToast} />
            </div>

            <div className={activeTab === 'video' ? '' : 'hidden'}>
              <VideoQualityView showToast={showToast} />
            </div>
          </>
        )}
      </Layout>
    </>
  );
}
export default App;
