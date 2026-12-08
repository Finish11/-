import React, { useState } from 'react';
import {
  Radar,
  Globe,
  Shield,
  AlertOctagon,
  History,
  LogOut,
  RefreshCw,
  Sun,
  Moon,
  Settings,
  X,
  Check,
  Gauge,
  MonitorPlay,
} from 'lucide-react';
import {
  RUSSIAN_CARRIERS,
  RUSSIAN_REGIONS,
  type ClientConnectionInfo,
  type User,
} from '../types';
import { apiFetch } from '../lib/api';
import { IS_DEMO_BUILD } from '../lib/scanner';
import { useTheme, ACCENTS } from '../lib/theme';

export type NavTab =
  | 'scanner'
  | 'sites'
  | 'vpn'
  | 'incidents'
  | 'history'
  | 'speed'
  | 'video';

interface LayoutProps {
  user: User;
  onUserUpdate: (u: User) => void;
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  connection: ClientConnectionInfo | null;
  connLoading: boolean;
  onRefreshConnection: () => void;
  onLogout: () => void;
  counts: {
    sites: number;
    vpnOnline: number;
    vpnTotal: number;
    activeIncidents: number;
    scans: number;
  };
  showToast: (type: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  mobileLabel: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'scanner', label: 'Проверка сети', mobileLabel: 'Проверка', icon: Radar },
  { id: 'sites', label: 'Каталог сайтов', mobileLabel: 'Сайты', icon: Globe },
  { id: 'vpn', label: 'Мониторинг VPN', mobileLabel: 'VPN', icon: Shield },
  { id: 'incidents', label: 'Сбои и Белые списки', mobileLabel: 'Регионы', icon: AlertOctagon },
  { id: 'history', label: 'История замеров', mobileLabel: 'История', icon: History },
  { id: 'speed', label: 'Скорость интернета', mobileLabel: 'Скорость', icon: Gauge },
  { id: 'video', label: 'Качество видео', mobileLabel: 'Видео', icon: MonitorPlay },
];

const AccentPicker: React.FC<{ compact?: boolean }> = ({ compact }) => {
  const { accent, setAccent } = useTheme();
  return (
    <div
      className={`flex items-center ${compact ? 'gap-1.5' : 'gap-2'}`}
      role="radiogroup"
      aria-label="Акцентный цвет"
    >
      {ACCENTS.map((a) => {
        const active = a.id === accent;
        return (
          <button
            key={a.id}
            role="radio"
            aria-checked={active}
            title={a.label}
            aria-label={`Акцент: ${a.label}`}
            onClick={() => setAccent(a.id)}
            className={`rounded-full transition-transform duration-150 ${
              compact ? 'w-5 h-5' : 'w-6 h-6'
            } ${active ? 'scale-125 ring-2 ring-offset-2 ring-offset-transparent ring-[color:var(--accent)]' : 'hover:scale-110 opacity-80'}`}
            style={{ background: `linear-gradient(135deg, ${a.swatch}, ${a.swatch}88)` }}
          />
        );
      })}
    </div>
  );
};

export const Layout: React.FC<LayoutProps> = ({
  user,
  onUserUpdate,
  activeTab,
  onSelectTab,
  connection,
  connLoading,
  onRefreshConnection,
  onLogout,
  counts,
  showToast,
  children,
}) => {
  const { theme, toggleTheme } = useTheme();
  const [profileOpen, setProfileOpen] = useState(false);
  const [demoBanner, setDemoBanner] = useState(true);
  const [editName, setEditName] = useState(user.name);
  const [editRegion, setEditRegion] = useState(user.region);
  const [editCarrier, setEditCarrier] = useState(user.carrier);
  const [savingProfile, setSavingProfile] = useState(false);

  const badgeFor = (id: NavTab): { text: string; tone: string } | null => {
    switch (id) {
      case 'sites':
        return { text: String(counts.sites), tone: 'bg-surface-3/70 text-secondary border-line' };
      case 'vpn':
        return {
          text: `${counts.vpnOnline}/${counts.vpnTotal}`,
          tone:
            counts.vpnOnline > 0
              ? 'bg-success/10 text-success border-success/30'
              : 'bg-warning/10 text-warning border-warning/30',
        };
      case 'incidents':
        return counts.activeIncidents > 0
          ? { text: String(counts.activeIncidents), tone: 'bg-danger/10 text-danger border-danger/30' }
          : null;
      case 'history':
        return counts.scans > 0
          ? { text: String(counts.scans), tone: 'bg-surface-3/70 text-secondary border-line' }
          : null;
      default:
        return null;
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const res = await apiFetch<{ user: User }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName,
          region: editRegion,
          carrier: editCarrier,
        }),
      });
      onUserUpdate(res.user);
      setProfileOpen(false);
      showToast('success', 'Профиль обновлён');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Ошибка сохранения');
    } finally {
      setSavingProfile(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-bg text-primary transition-colors duration-300">
      {/* ==================== DESKTOP SIDEBAR ==================== */}
      <aside className="hidden lg:flex lg:w-72 lg:flex-col lg:fixed lg:inset-y-0 z-30 border-r border-line glass">
        {/* Brand */}
        <div className="p-5 flex items-center justify-between border-b border-line">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-accent/15 border border-accent/30 flex items-center justify-center relative shadow-glow">
              <Radar className="w-5 h-5 text-accent" />
              <span className="w-2 h-2 rounded-full bg-success absolute -top-0.5 -right-0.5 animate-pulse" />
            </div>
            <div>
              <div className="font-bold text-base tracking-tight leading-none">ПульсСети</div>
              <div className="text-[11px] text-tertiary mt-1">Анти-шатдаун & VPN Радар</div>
            </div>
          </div>
          <button
            onClick={toggleTheme}
            title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
            aria-label="Переключить тему"
            className="p-2 rounded-xl border border-line bg-surface text-tertiary hover:text-primary hover:border-line-strong transition-colors"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>

        {/* Live Connection Telemetry Card */}
        <div className="px-4 pt-4">
          <div
            className={`p-3.5 rounded-2xl border transition-colors duration-300 ${
              connection?.vpn_detected
                ? 'bg-warning/10 border-warning/30'
                : 'bg-surface-2 border-line'
            }`}
          >
            <div className="flex items-center justify-between mb-1.5">
              <span
                className={`inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider ${
                  connection?.vpn_detected ? 'text-warning' : 'text-success'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    connection?.vpn_detected ? 'bg-warning animate-pulse' : 'bg-success'
                  }`}
                />
                {connLoading
                  ? 'Проверка IP...'
                  : connection?.vpn_detected
                    ? 'VPN включён'
                    : 'Прямая сеть'}
              </span>
              <button
                onClick={onRefreshConnection}
                disabled={connLoading}
                title="Обновить статус подключения"
                aria-label="Обновить статус подключения"
                className="text-tertiary hover:text-accent transition-colors p-1"
              >
                <RefreshCw className={`w-4 h-4 ${connLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <div className="font-mono tnum text-xs font-semibold truncate">
              {connection?.ip || 'Определение...'}
            </div>
            <div className="text-[11px] text-tertiary truncate mt-0.5">
              {connection
                ? `${connection.country_name}${connection.city ? `, ${connection.city}` : ''} · ${connection.isp}`
                : 'Анализ маршрута...'}
            </div>
          </div>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Основная навигация">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            const badge = badgeFor(item.id);
            return (
              <button
                key={item.id}
                onClick={() => onSelectTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium border transition-all duration-200 ${
                  isActive
                    ? 'bg-accent/15 text-accent border-accent/30 shadow-glow'
                    : 'text-secondary hover:text-primary hover:bg-surface-2 border-transparent'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className={`w-4 h-4 ${isActive ? 'text-accent' : ''}`} />
                  <span>{item.label}</span>
                </span>
                {badge && (
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full border tnum ${badge.tone}`}
                  >
                    {badge.text}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Appearance + User Footer */}
        <div className="p-4 border-t border-line space-y-3">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-tertiary">
              Акцент
            </span>
            <AccentPicker />
          </div>
          <div className="flex items-center justify-between gap-2">
            <button
              onClick={() => {
                setEditName(user.name);
                setEditRegion(user.region);
                setEditCarrier(user.carrier);
                setProfileOpen(true);
              }}
              className="flex items-center gap-2.5 min-w-0 text-left group flex-1"
            >
              <div className="w-9 h-9 rounded-full bg-gradient-to-tr from-accent to-accent-2 text-accent-contrast font-bold text-xs flex items-center justify-center shrink-0">
                {user.name.slice(0, 2).toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold truncate group-hover:text-accent transition-colors flex items-center gap-1">
                  <span className="truncate">{user.name}</span>
                  <Settings className="w-3 h-3 opacity-50 shrink-0" />
                </div>
                <div className="text-[11px] text-tertiary truncate">
                  {user.carrier} · {user.region}
                </div>
              </div>
            </button>

            <button
              onClick={onLogout}
              title="Выйти / Сменить аккаунт"
              aria-label="Выйти"
              className="p-2 rounded-xl border border-line hover:bg-danger/10 hover:border-danger/30 text-tertiary hover:text-danger transition-colors"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* ==================== MOBILE TOP HEADER ==================== */}
      <header className="lg:hidden sticky top-0 z-30 px-4 py-2.5 border-b border-line glass pt-safe flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-accent/15 border border-accent/30 flex items-center justify-center shrink-0">
            <Radar className="w-4 h-4 text-accent" />
          </div>
          <div className="min-w-0">
            <div className="font-bold text-sm leading-none">ПульсСети</div>
            <div className="text-[10px] text-tertiary mt-0.5 truncate max-w-[130px]">
              {connection?.ip ? `${connection.country_code} · ${connection.ip}` : 'Проверка сети РФ'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={onRefreshConnection}
            className={`px-2 py-1.5 rounded-full text-[10px] font-bold border flex items-center gap-1.5 ${
              connection?.vpn_detected
                ? 'bg-warning/10 border-warning/30 text-warning'
                : 'bg-success/10 border-success/30 text-success'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                connection?.vpn_detected ? 'bg-warning animate-pulse' : 'bg-success'
              }`}
            />
            {connLoading ? 'IP...' : connection?.vpn_detected ? 'VPN ВКЛ' : 'БЕЗ VPN'}
          </button>

          <button
            onClick={toggleTheme}
            className="p-2 rounded-xl border border-line text-tertiary"
            aria-label={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* ==================== MAIN CONTENT ==================== */}
      <main className="flex-1 lg:pl-72 pb-24 lg:pb-10">
        {IS_DEMO_BUILD && demoBanner && (
          <div className="mb-4 flex items-start gap-2 rounded-2xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-[11px] sm:text-xs leading-snug text-warning">
            <span className="shrink-0">🧪</span>
            <span className="flex-1">
              <strong className="font-bold">Автономный демо-режим.</strong> Данные хранятся локально,
              живые замеры сайтов имитируются «как при белых списках». Полная версия с реальными
              проверками — в предпросмотре сайта.
            </span>
            <button
              type="button"
              onClick={() => setDemoBanner(false)}
              className="shrink-0 rounded-lg px-1.5 py-0.5 hover:bg-warning/20"
              aria-label="Скрыть"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7">{children}</div>
      </main>

      {/* ==================== MOBILE BOTTOM TAB BAR ==================== */}
      <nav
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-line glass pb-safe"
        aria-label="Основная навигация"
      >
        <div className="grid grid-cols-7 px-1 pt-1.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onSelectTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                aria-label={item.label}
                className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition-colors duration-200 relative min-h-[44px] ${
                  isActive ? 'text-accent' : 'text-tertiary'
                }`}
              >
                <div
                  className={`p-1 rounded-xl transition-colors ${
                    isActive ? 'bg-accent/15' : ''
                  }`}
                >
                  <Icon className="w-5 h-5" />
                </div>
                <span className="text-[9px] font-semibold mt-0.5 leading-tight">
                  {item.mobileLabel}
                </span>
                {item.id === 'incidents' && counts.activeIncidents > 0 && (
                  <span className="absolute top-1 right-2 w-2 h-2 rounded-full bg-danger" />
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* ==================== PROFILE EDIT MODAL ==================== */}
      {profileOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setProfileOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-3xl border border-line glass-strong p-6 shadow-pop"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Настройки профиля"
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold">Настройки профиля</h3>
              <button
                onClick={() => setProfileOpen(false)}
                className="p-1.5 rounded-xl text-tertiary hover:text-primary hover:bg-surface-2"
                aria-label="Закрыть"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveProfile} className="space-y-4">
              <div>
                <label htmlFor="profile-name" className="block text-xs text-tertiary mb-1">
                  Имя / Никнейм
                </label>
                <input
                  id="profile-name"
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="field"
                />
              </div>
              <div>
                <label htmlFor="profile-region" className="block text-xs text-tertiary mb-1">
                  Домашний регион РФ
                </label>
                <select
                  id="profile-region"
                  value={editRegion}
                  onChange={(e) => setEditRegion(e.target.value)}
                  className="field"
                >
                  {RUSSIAN_REGIONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="profile-carrier" className="block text-xs text-tertiary mb-1">
                  Основной оператор
                </label>
                <select
                  id="profile-carrier"
                  value={editCarrier}
                  onChange={(e) => setEditCarrier(e.target.value)}
                  className="field"
                >
                  {RUSSIAN_CARRIERS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setProfileOpen(false)}
                  className="px-4 py-2.5 rounded-xl text-sm text-tertiary hover:text-primary min-h-[44px]"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="btn btn-primary flex items-center gap-1.5"
                >
                  <Check className="w-4 h-4" />
                  {savingProfile ? 'Сохраняем...' : 'Сохранить'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
