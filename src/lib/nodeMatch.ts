/**
 * Сопоставление активного VPN-узла с подпиской по внешнему IP.
 *
 * Android не сообщает приложению, какой именно профиль включён в VPN-клиенте:
 * видно только сам факт туннеля и пакет клиента. Зато виден внешний IP. Поэтому
 * резолвим хосты узлов из подписки через DNS-over-HTTPS и ищем совпадение с
 * выходным адресом — это единственный честный способ узнать узел без root.
 *
 * Ответы DNS кэшируются на 6 часов: узел меняет адрес редко, а гонять запрос
 * на каждый замер незачем.
 */

import type { VpnProfile } from '../types';

const CACHE_KEY = 'pulsenet.dns.cache.v1';
const TTL_MS = 6 * 3600 * 1000;
const MAX_HOSTS = 24;

interface CacheEntry {
  ips: string[];
  at: number;
}

type Cache = Record<string, CacheEntry>;

function readCache(): Cache {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Cache) : {};
  } catch {
    return {};
  }
}

function writeCache(cache: Cache): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    // приватный режим — просто не кэшируем
  }
}

/** Достаёт A-записи хоста через публичный DNS-over-HTTPS. */
export async function resolveHostIps(host: string, timeoutMs = 4000): Promise<string[]> {
  const name = host.trim().toLowerCase();
  if (!name) return [];

  const cache = readCache();
  const hit = cache[name];
  if (hit && Date.now() - hit.at < TTL_MS && hit.ips.length > 0) return hit.ips;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(
      `https://dns.google/resolve?name=${encodeURIComponent(name)}&type=A`,
      { signal: controller.signal, headers: { Accept: 'application/dns-json' } }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { Answer?: Array<{ type: number; data: string }> };
    const ips = (data.Answer || [])
      .filter((answer) => answer.type === 1 && /^\d+\.\d+\.\d+\.\d+$/.test(answer.data))
      .map((answer) => answer.data);
    if (ips.length > 0) {
      cache[name] = { ips, at: Date.now() };
      writeCache(cache);
    }
    return ips;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export interface NodeMatch {
  profile: VpnProfile;
  /** Совпавший адрес */
  ip: string;
  /** Откуда взялось совпадение: поле server_ip или DNS-резолв хоста */
  source: 'server_ip' | 'dns';
  /** Что показать пользователю */
  reason: string;
}

const cleanIp = (value: string | undefined | null): string =>
  String(value || '').trim().replace(/^\[|\]$/g, '');

/** Резолвит хосты профилей пачками, чтобы не открывать десятки запросов разом. */
async function resolveAll(profiles: VpnProfile[]): Promise<Array<{ profile: VpnProfile; ips: string[] }>> {
  const targets = profiles
    .map((profile) => ({ profile, host: String((profile as { host?: string }).host || '').trim() }))
    .filter((item) => item.host && !/^\d+\.\d+\.\d+\.\d+$/.test(item.host) && !item.host.includes(':'))
    .slice(0, MAX_HOSTS);

  const out: Array<{ profile: VpnProfile; ips: string[] }> = [];
  const batchSize = 4;
  for (let i = 0; i < targets.length; i += batchSize) {
    const batch = targets.slice(i, i + batchSize);
    const resolved = await Promise.all(
      batch.map(async (item) => ({ profile: item.profile, ips: await resolveHostIps(item.host) }))
    );
    out.push(...resolved);
  }
  return out;
}

/**
 * Ищет профиль, чей адрес совпал с выходным IP.
 * Сначала проверяем явное поле server_ip, затем DNS-адреса хостов.
 */
export async function matchExitToProfile(
  profiles: VpnProfile[],
  exitIp: string | null | undefined
): Promise<NodeMatch | null> {
  const ip = cleanIp(exitIp);
  if (!ip || !/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return null;

  const byField = profiles.find((profile) => cleanIp(profile.server_ip) === ip);
  if (byField) {
    return {
      profile: byField,
      ip,
      source: 'server_ip',
      reason: `Внешний IP ${ip} совпал с адресом сервера «${byField.name}»`,
    };
  }

  const resolved = await resolveAll(profiles);
  const byDns = resolved.find((item) => item.ips.includes(ip));
  if (byDns) {
    return {
      profile: byDns.profile,
      ip,
      source: 'dns',
      reason: `Внешний IP ${ip} — это адрес хоста «${byDns.profile.name}»`,
    };
  }

  return null;
}

/** Сбрасывает кэш адресов (например, после обновления подписки). */
export function clearNodeCache(): void {
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    // приватный режим
  }
}
