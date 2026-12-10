import fs from "node:fs";
import path from "node:path";

export interface ProviderRecord {
  id: number;
  owner_key: string;
  name: string;
  url: string;
  type: string;
  is_active: number;
  user_agent: string;
  created_at: number;
}

export interface ExtensionRecord {
  owner_key: string;
  value: string;
  display_name: string;
  installed: number;
  installed_at: number;
}

export interface WatchHistoryRecord {
  id: number;
  owner_key: string;
  item_key: string;
  title: string;
  subtitle: string;
  poster: string;
  stream_url: string;
  media_type: string;
  provider_url: string;
  scraper_value: string;
  meta_link: string;
  position_sec: number;
  duration_sec: number;
  updated_at: number;
}

export interface BookmarkRecord {
  id: number;
  owner_key: string;
  item_key: string;
  title: string;
  poster: string;
  media_type: string;
  provider_url: string;
  scraper_value: string;
  meta_link: string;
  stream_url: string;
  created_at: number;
}

export interface ChannelFavoriteRecord {
  owner_key: string;
  url: string;
  name: string;
  logo: string;
  group_name: string;
  source: string;
  headers: Record<string, string>;
  sort_order: number;
  created_at: number;
}

export interface CustomGroupChannelRecord {
  group_id: number;
  url: string;
  name: string;
  logo: string;
  source: string;
  headers: Record<string, string>;
  added_at: number;
}

export interface CustomGroupRecord {
  id: number;
  owner_key: string;
  name: string;
  created_at: number;
}

export interface HiddenChannelRecord {
  owner_key: string;
  url: string;
  name: string;
  created_at: number;
}

export interface UserRecord {
  id: number;
  name: string;
  email: string;
  password_hash: string;
  role: string;
  is_verified: number;
  is_active: number;
  last_ip: string;
  last_location: string;
  last_login_at: number;
  created_at: number;
}

export interface OtpRecord {
  id: number;
  email: string;
  purpose: string;
  code_hash: string;
  attempts: number;
  expires_at: number;
  used: number;
  created_at: number;
}

export interface VisitorLogRecord {
  id: number;
  ip: string;
  country: string;
  region: string;
  city: string;
  isp: string;
  path: string;
  method: string;
  user_email: string;
  user_agent: string;
  created_at: number;
}

export interface AuditLogRecord {
  id: number;
  actor_email: string;
  action: string;
  target: string;
  ip: string;
  details: string;
  created_at: number;
}

interface PersistedState {
  seq: {
    provider: number;
    history: number;
    bookmark: number;
    customGroup: number;
    user: number;
    otp: number;
    visitor: number;
    audit: number;
  };
  settings: Record<string, string>;
  userSettings: Record<string, Record<string, string>>;
  providers: ProviderRecord[];
  extensions: ExtensionRecord[];
  watchHistory: WatchHistoryRecord[];
  bookmarks: BookmarkRecord[];
  channelFavorites: ChannelFavoriteRecord[];
  customGroups: CustomGroupRecord[];
  customGroupChannels: CustomGroupChannelRecord[];
  hiddenChannels: HiddenChannelRecord[];
  users: UserRecord[];
  otpCodes: OtpRecord[];
  visitorLogs: VisitorLogRecord[];
  auditLogs: AuditLogRecord[];
}

const DEFAULT_SETTINGS: Record<string, string> = {
  dns_mode: "cloudflare",
  custom_doh_url: "",
  theme: "amoled",
  tv_mode: "auto",
  selected_vega_provider: "",
  prefer_h264: "true",
};

const DATA_FILE = path.resolve(process.cwd(), ".data", "iptvmine-state.json");

function createEmptyState(): PersistedState {
  return {
    seq: {
      provider: 1,
      history: 1,
      bookmark: 1,
      customGroup: 1,
      user: 1,
      otp: 1,
      visitor: 1,
      audit: 1,
    },
    settings: { ...DEFAULT_SETTINGS },
    userSettings: {},
    providers: [],
    extensions: [],
    watchHistory: [],
    bookmarks: [],
    channelFavorites: [],
    customGroups: [],
    customGroupChannels: [],
    hiddenChannels: [],
    users: [],
    otpCodes: [],
    visitorLogs: [],
    auditLogs: [],
  };
}

let state: PersistedState = createEmptyState();
let persistTimer: NodeJS.Timeout | null = null;

function nowSec(): number {
  return Date.now() / 1000;
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
      fs.writeFileSync(DATA_FILE, JSON.stringify(state), "utf-8");
    } catch {
      // Ephemeral/read-only fs fallback: keep state in memory
    }
  }, 250);
}

export function initDb(): void {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf-8"));
      if (parsed && typeof parsed === "object") {
        const empty = createEmptyState();
        state = {
          ...empty,
          ...parsed,
          seq: { ...empty.seq, ...(parsed.seq || {}) },
          settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
          userSettings: parsed.userSettings || {},
        };
      }
    }
  } catch {
    state = createEmptyState();
  }
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    if (!(k in state.settings)) state.settings[k] = v;
  }
}

export function getSetting(key: string, defaultVal = "", ownerKey = "global"): string {
  if (ownerKey !== "global") {
    const map = state.userSettings[ownerKey];
    if (map && key in map) return map[key];
    return defaultVal;
  }
  return key in state.settings ? state.settings[key] : defaultVal;
}

export function setSetting(key: string, value: string, ownerKey = "global"): void {
  if (ownerKey !== "global") {
    if (!state.userSettings[ownerKey]) state.userSettings[ownerKey] = {};
    state.userSettings[ownerKey][key] = String(value);
  } else {
    state.settings[key] = String(value);
  }
  schedulePersist();
}

export function setSettingIfAbsent(key: string, value: string, ownerKey = "global"): void {
  if (ownerKey !== "global") {
    if (!state.userSettings[ownerKey]) state.userSettings[ownerKey] = {};
    if (!(key in state.userSettings[ownerKey])) {
      state.userSettings[ownerKey][key] = String(value);
      schedulePersist();
    }
  } else if (!(key in state.settings)) {
    state.settings[key] = String(value);
    schedulePersist();
  }
}

export function getAllSettings(ownerKey = "global"): Record<string, string> {
  const base = { ...DEFAULT_SETTINGS };
  const src = ownerKey !== "global" ? state.userSettings[ownerKey] || {} : state.settings;
  for (const [k, v] of Object.entries(src)) {
    base[k] = v;
  }
  return base;
}

export function listProviders(
  providerType?: string | null,
  activeOnly = false,
  ownerKey = "global"
): ProviderRecord[] {
  const upper = providerType ? providerType.toUpperCase() : null;
  return state.providers
    .filter((p) => {
      if (p.owner_key !== ownerKey) return false;
      if (upper && p.type.toUpperCase() !== upper) return false;
      if (activeOnly && !p.is_active) return false;
      return true;
    })
    .sort((a, b) => b.created_at - a.created_at)
    .map((p) => ({ ...p }));
}

export function addProvider(
  name: string,
  url: string,
  providerType = "IPTV",
  userAgent = "",
  ownerKey = "global"
): ProviderRecord {
  const cleanUrl = url.trim();
  const cleanName = (name || "").trim() || cleanUrl;
  const cleanType = (providerType || "IPTV").toUpperCase();
  const existing = state.providers.find(
    (p) => p.owner_key === ownerKey && p.url === cleanUrl
  );
  if (existing) {
    existing.name = cleanName;
    existing.type = cleanType;
    existing.user_agent = userAgent.trim();
    existing.is_active = 1;
    schedulePersist();
    return { ...existing };
  }
  const rec: ProviderRecord = {
    id: state.seq.provider++,
    owner_key: ownerKey,
    name: cleanName,
    url: cleanUrl,
    type: cleanType,
    is_active: 1,
    user_agent: userAgent.trim(),
    created_at: nowSec(),
  };
  state.providers.push(rec);
  schedulePersist();
  return { ...rec };
}

export function updateProvider(
  providerId: number,
  fields: Record<string, any>,
  ownerKey = "global"
): ProviderRecord | null {
  const rec = state.providers.find(
    (p) => p.id === providerId && p.owner_key === ownerKey
  );
  if (!rec) return null;
  if ("name" in fields) rec.name = String(fields.name ?? "");
  if ("url" in fields) rec.url = String(fields.url ?? "");
  if ("type" in fields) rec.type = String(fields.type ?? "IPTV").toUpperCase();
  if ("is_active" in fields) rec.is_active = fields.is_active ? 1 : 0;
  if ("user_agent" in fields) rec.user_agent = String(fields.user_agent ?? "");
  schedulePersist();
  return { ...rec };
}

export function deleteProvider(providerId: number, ownerKey = "global"): boolean {
  const idx = state.providers.findIndex(
    (p) => p.id === providerId && p.owner_key === ownerKey
  );
  if (idx === -1) return false;
  state.providers.splice(idx, 1);
  schedulePersist();
  return true;
}

export function getInstalledExtensions(ownerKey = "global"): string[] {
  return state.extensions
    .filter((e) => e.owner_key === ownerKey && e.installed === 1)
    .sort((a, b) => a.installed_at - b.installed_at)
    .map((e) => e.value);
}

export function setExtensionInstalled(
  value: string,
  installed: boolean,
  displayName = "",
  ownerKey = "global"
): void {
  const idx = state.extensions.findIndex(
    (e) => e.owner_key === ownerKey && e.value === value
  );
  if (installed) {
    if (idx !== -1) {
      state.extensions[idx].installed = 1;
      if (displayName) state.extensions[idx].display_name = displayName;
    } else {
      state.extensions.push({
        owner_key: ownerKey,
        value,
        display_name: displayName,
        installed: 1,
        installed_at: nowSec(),
      });
    }
  } else if (idx !== -1) {
    state.extensions.splice(idx, 1);
  }
  schedulePersist();
}

export function listWatchHistory(limit = 50, ownerKey = "global"): WatchHistoryRecord[] {
  return state.watchHistory
    .filter((h) => h.owner_key === ownerKey)
    .sort((a, b) => b.updated_at - a.updated_at)
    .slice(0, limit)
    .map((h) => ({ ...h }));
}

export function upsertWatchHistory(item: Record<string, any>, ownerKey = "global"): WatchHistoryRecord {
  const now = nowSec();
  const itemKey = String(
    item.item_key || item.meta_link || item.stream_url || item.title || "unknown"
  );
  const existing = state.watchHistory.find(
    (h) => h.owner_key === ownerKey && h.item_key === itemKey
  );
  if (existing) {
    existing.title = String(item.title || "Untitled");
    existing.subtitle = String(item.subtitle || "");
    if (item.poster) existing.poster = String(item.poster);
    existing.stream_url = String(item.stream_url || "");
    existing.position_sec = Number(item.position_sec || 0) || 0;
    existing.duration_sec = Number(item.duration_sec || 0) || 0;
    existing.updated_at = now;
    schedulePersist();
    return { ...existing };
  }
  const rec: WatchHistoryRecord = {
    id: state.seq.history++,
    owner_key: ownerKey,
    item_key: itemKey,
    title: String(item.title || "Untitled"),
    subtitle: String(item.subtitle || ""),
    poster: String(item.poster || ""),
    stream_url: String(item.stream_url || ""),
    media_type: String(item.media_type || "movie"),
    provider_url: String(item.provider_url || ""),
    scraper_value: String(item.scraper_value || ""),
    meta_link: String(item.meta_link || ""),
    position_sec: Number(item.position_sec || 0) || 0,
    duration_sec: Number(item.duration_sec || 0) || 0,
    updated_at: now,
  };
  state.watchHistory.push(rec);
  schedulePersist();
  return { ...rec };
}

export function clearWatchHistory(itemId?: number | null, ownerKey = "global"): void {
  if (itemId !== undefined && itemId !== null && !Number.isNaN(itemId)) {
    state.watchHistory = state.watchHistory.filter(
      (h) => !(h.id === itemId && h.owner_key === ownerKey)
    );
  } else {
    state.watchHistory = state.watchHistory.filter((h) => h.owner_key !== ownerKey);
  }
  schedulePersist();
}

export function listBookmarks(ownerKey = "global"): BookmarkRecord[] {
  return state.bookmarks
    .filter((b) => b.owner_key === ownerKey)
    .sort((a, b) => b.created_at - a.created_at)
    .map((b) => ({ ...b }));
}

export function toggleBookmark(
  item: Record<string, any>,
  ownerKey = "global"
): { bookmarked: boolean; item_key: string } {
  const itemKey = String(
    item.item_key || item.meta_link || item.stream_url || item.title || "unknown"
  );
  const idx = state.bookmarks.findIndex(
    (b) => b.owner_key === ownerKey && b.item_key === itemKey
  );
  if (idx !== -1) {
    state.bookmarks.splice(idx, 1);
    schedulePersist();
    return { bookmarked: false, item_key: itemKey };
  }
  state.bookmarks.push({
    id: state.seq.bookmark++,
    owner_key: ownerKey,
    item_key: itemKey,
    title: String(item.title || "Untitled"),
    poster: String(item.poster || ""),
    media_type: String(item.media_type || "movie"),
    provider_url: String(item.provider_url || ""),
    scraper_value: String(item.scraper_value || ""),
    meta_link: String(item.meta_link || ""),
    stream_url: String(item.stream_url || ""),
    created_at: nowSec(),
  });
  schedulePersist();
  return { bookmarked: true, item_key: itemKey };
}

export function listChannelFavorites(ownerKey = "global"): Array<Record<string, any>> {
  return state.channelFavorites
    .filter((f) => f.owner_key === ownerKey)
    .sort((a, b) => a.sort_order - b.sort_order || a.created_at - b.created_at)
    .map((f) => ({
      owner_key: f.owner_key,
      url: f.url,
      name: f.name,
      logo: f.logo,
      group: f.group_name,
      source: f.source,
      headers: { ...(f.headers || {}) },
      sort_order: f.sort_order,
      created_at: f.created_at,
    }));
}

export function toggleChannelFavorite(
  ch: Record<string, any>,
  ownerKey = "global"
): { favorited: boolean; url?: string } {
  const url = String(ch.url || "").trim();
  if (!url) return { favorited: false };
  const idx = state.channelFavorites.findIndex(
    (f) => f.owner_key === ownerKey && f.url === url
  );
  if (idx !== -1) {
    state.channelFavorites.splice(idx, 1);
    schedulePersist();
    return { favorited: false, url };
  }
  state.channelFavorites.push({
    owner_key: ownerKey,
    url,
    name: String(ch.name || "Channel"),
    logo: String(ch.logo || ""),
    group_name: String(ch.group || "Favorites"),
    source: String(ch.source || ""),
    headers: ch.headers && typeof ch.headers === "object" ? { ...ch.headers } : {},
    sort_order: state.channelFavorites.filter((f) => f.owner_key === ownerKey).length,
    created_at: nowSec(),
  });
  schedulePersist();
  return { favorited: true, url };
}

export function reorderChannelFavorites(orderedUrls: string[], ownerKey = "global"): void {
  orderedUrls.forEach((url, idx) => {
    const fav = state.channelFavorites.find(
      (f) => f.owner_key === ownerKey && f.url === url
    );
    if (fav) fav.sort_order = idx;
  });
  schedulePersist();
}

export function listCustomGroups(ownerKey = "global"): Array<Record<string, any>> {
  return state.customGroups
    .filter((g) => g.owner_key === ownerKey)
    .sort((a, b) => a.id - b.id)
    .map((g) => ({
      ...g,
      channels: state.customGroupChannels
        .filter((c) => c.group_id === g.id)
        .sort((a, b) => a.added_at - b.added_at)
        .map((c) => ({
          ...c,
          group: g.name,
          headers: { ...(c.headers || {}) },
        })),
    }));
}

export function createCustomGroup(name: string, ownerKey = "global"): CustomGroupRecord {
  const clean = String(name || "").trim();
  if (!clean) throw new Error("Group name is required");
  const existing = state.customGroups.find(
    (g) => g.owner_key === ownerKey && g.name === clean
  );
  if (existing) return { ...existing };
  const grp: CustomGroupRecord = {
    id: state.seq.customGroup++,
    owner_key: ownerKey,
    name: clean,
    created_at: nowSec(),
  };
  state.customGroups.push(grp);
  schedulePersist();
  return { ...grp };
}

export function deleteCustomGroup(groupId: number, ownerKey = "global"): boolean {
  const idx = state.customGroups.findIndex(
    (g) => g.id === groupId && g.owner_key === ownerKey
  );
  if (idx === -1) return false;
  state.customGroups.splice(idx, 1);
  state.customGroupChannels = state.customGroupChannels.filter(
    (c) => c.group_id !== groupId
  );
  schedulePersist();
  return true;
}

export function setChannelInCustomGroup(
  groupId: number,
  ch: Record<string, any>,
  member = true,
  ownerKey = "global"
): Record<string, any> {
  const url = String(ch.url || "").trim();
  if (!url) return { ok: false };
  const owned = state.customGroups.find(
    (g) => g.id === groupId && g.owner_key === ownerKey
  );
  if (!owned) return { ok: false };
  const idx = state.customGroupChannels.findIndex(
    (c) => c.group_id === groupId && c.url === url
  );
  if (member) {
    const rec: CustomGroupChannelRecord = {
      group_id: groupId,
      url,
      name: String(ch.name || "Channel"),
      logo: String(ch.logo || ""),
      source: String(ch.source || ""),
      headers: ch.headers && typeof ch.headers === "object" ? { ...ch.headers } : {},
      added_at: nowSec(),
    };
    if (idx !== -1) state.customGroupChannels[idx] = rec;
    else state.customGroupChannels.push(rec);
  } else if (idx !== -1) {
    state.customGroupChannels.splice(idx, 1);
  }
  schedulePersist();
  return { ok: true, group_id: groupId, url, member };
}

export function listHiddenChannels(ownerKey = "global"): HiddenChannelRecord[] {
  return state.hiddenChannels
    .filter((h) => h.owner_key === ownerKey)
    .sort((a, b) => b.created_at - a.created_at)
    .map((h) => ({ ...h }));
}

export function setChannelHidden(
  url: string,
  hidden = true,
  name = "",
  ownerKey = "global"
): Record<string, any> {
  const clean = String(url || "").trim();
  if (!clean) return { ok: false };
  const idx = state.hiddenChannels.findIndex(
    (h) => h.owner_key === ownerKey && h.url === clean
  );
  if (hidden) {
    const rec: HiddenChannelRecord = {
      owner_key: ownerKey,
      url: clean,
      name,
      created_at: nowSec(),
    };
    if (idx !== -1) state.hiddenChannels[idx] = rec;
    else state.hiddenChannels.push(rec);
  } else if (idx !== -1) {
    state.hiddenChannels.splice(idx, 1);
  }
  schedulePersist();
  return { ok: true, url: clean, hidden };
}

export function exportBackup(ownerKey = "global"): Record<string, any> {
  return {
    version: "2.6.1",
    exported_at: nowSec(),
    settings: getAllSettings(ownerKey),
    providers: listProviders(null, false, ownerKey),
    extensions: getInstalledExtensions(ownerKey),
    favorites: listChannelFavorites(ownerKey),
    bookmarks: listBookmarks(ownerKey),
  };
}

export function importBackup(data: Record<string, any>, ownerKey = "global"): Record<string, number> {
  const counts = { providers: 0, settings: 0, favorites: 0, bookmarks: 0 };
  for (const [k, v] of Object.entries(data.settings || {})) {
    setSetting(String(k), String(v), ownerKey);
    counts.settings += 1;
  }
  for (const p of data.providers || []) {
    if (p?.url) {
      addProvider(p.name || "Provider", p.url, p.type || "IPTV", p.user_agent || "", ownerKey);
      counts.providers += 1;
    }
  }
  for (const ext of data.extensions || []) {
    if (typeof ext === "string" && ext.trim()) {
      setExtensionInstalled(ext.trim(), true, "", ownerKey);
    }
  }
  for (const fav of data.favorites || []) {
    if (fav?.url) {
      const exists = state.channelFavorites.some(
        (f) => f.owner_key === ownerKey && f.url === fav.url
      );
      if (!exists) {
        toggleChannelFavorite(fav, ownerKey);
        counts.favorites += 1;
      }
    }
  }
  for (const bm of data.bookmarks || []) {
    if (bm?.item_key || bm?.meta_link || bm?.title) {
      const key = String(bm.item_key || bm.meta_link || bm.stream_url || bm.title);
      const exists = state.bookmarks.some(
        (b) => b.owner_key === ownerKey && b.item_key === key
      );
      if (!exists) {
        toggleBookmark(bm, ownerKey);
        counts.bookmarks += 1;
      }
    }
  }
  return counts;
}

// ── Users, OTP, Visitor Analytics & Admin Audit Logs ─────────────────────────

export function createUser(
  name: string,
  email: string,
  passwordHash: string,
  role = "user",
  isVerified = 0
): UserRecord {
  const cleanEmail = email.trim().toLowerCase();
  const user: UserRecord = {
    id: state.seq.user++,
    name: name.trim(),
    email: cleanEmail,
    password_hash: passwordHash,
    role,
    is_verified: isVerified ? 1 : 0,
    is_active: 1,
    last_ip: "",
    last_location: "",
    last_login_at: 0,
    created_at: nowSec(),
  };
  state.users.push(user);
  schedulePersist();
  return { ...user };
}

export function getUserByEmail(email: string): UserRecord | null {
  const clean = String(email || "").trim().toLowerCase();
  const hit = state.users.find((u) => u.email === clean);
  return hit ? { ...hit } : null;
}

export function getUserById(userId: number): UserRecord | null {
  const hit = state.users.find((u) => u.id === userId);
  return hit ? { ...hit } : null;
}

export function listUsers(search = "", limit = 200): Array<Omit<UserRecord, "password_hash">> {
  const q = search.trim().toLowerCase();
  return state.users
    .filter((u) => !q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q))
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, limit)
    .map(({ password_hash: _ph, ...rest }) => ({ ...rest }));
}

export function updateUserFields(userId: number, updates: Record<string, any>): UserRecord | null {
  const user = state.users.find((u) => u.id === userId);
  if (!user) return null;
  const allowed = [
    "name",
    "role",
    "is_verified",
    "is_active",
    "last_ip",
    "last_location",
    "last_login_at",
    "password_hash",
  ] as const;
  for (const key of allowed) {
    if (key in updates) {
      (user as any)[key] = updates[key];
    }
  }
  schedulePersist();
  return { ...user };
}

export function deleteUser(userId: number): boolean {
  const idx = state.users.findIndex((u) => u.id === userId);
  if (idx === -1) return false;
  const email = state.users[idx].email;
  const ownerKey = `user:${userId}`;
  state.users.splice(idx, 1);
  state.otpCodes = state.otpCodes.filter((o) => o.email !== email);
  state.providers = state.providers.filter((p) => p.owner_key !== ownerKey);
  state.extensions = state.extensions.filter((e) => e.owner_key !== ownerKey);
  delete state.userSettings[ownerKey];
  state.watchHistory = state.watchHistory.filter((h) => h.owner_key !== ownerKey);
  state.bookmarks = state.bookmarks.filter((b) => b.owner_key !== ownerKey);
  state.channelFavorites = state.channelFavorites.filter((f) => f.owner_key !== ownerKey);
  const ownedGroupIds = new Set(
    state.customGroups.filter((g) => g.owner_key === ownerKey).map((g) => g.id)
  );
  state.customGroups = state.customGroups.filter((g) => g.owner_key !== ownerKey);
  state.customGroupChannels = state.customGroupChannels.filter(
    (c) => !ownedGroupIds.has(c.group_id)
  );
  state.hiddenChannels = state.hiddenChannels.filter((h) => h.owner_key !== ownerKey);
  schedulePersist();
  return true;
}

export function storeOtpCode(
  email: string,
  purpose: string,
  codeHash: string,
  ttlSeconds = 600
): void {
  const now = nowSec();
  const cleanEmail = email.trim().toLowerCase();
  for (const rec of state.otpCodes) {
    if (rec.email === cleanEmail && rec.purpose === purpose && rec.used === 0) {
      rec.used = 1;
    }
  }
  state.otpCodes.push({
    id: state.seq.otp++,
    email: cleanEmail,
    purpose,
    code_hash: codeHash,
    attempts: 0,
    expires_at: now + ttlSeconds,
    used: 0,
    created_at: now,
  });
  schedulePersist();
}

export function verifyOtpRecord(
  email: string,
  purpose: string,
  codeHash: string,
  maxAttempts = 5
): [boolean, string] {
  const now = nowSec();
  const cleanEmail = email.trim().toLowerCase();
  const active = state.otpCodes
    .filter((o) => o.email === cleanEmail && o.purpose === purpose && o.used === 0)
    .sort((a, b) => b.id - a.id)[0];
  if (!active) return [false, "No active OTP found. Please request a new code."];
  if (now > active.expires_at) {
    active.used = 1;
    schedulePersist();
    return [false, "OTP has expired. Please request a new code."];
  }
  if (active.attempts >= maxAttempts) {
    active.used = 1;
    schedulePersist();
    return [false, "Too many failed attempts. Please request a new code."];
  }
  if (active.code_hash !== codeHash) {
    active.attempts += 1;
    schedulePersist();
    return [false, "Invalid OTP code. Please try again."];
  }
  active.used = 1;
  schedulePersist();
  return [true, "Verified"];
}

export function addVisitorLog(
  ip: string,
  country: string,
  region: string,
  city: string,
  isp: string,
  reqPath: string,
  method: string,
  userEmail: string,
  userAgent: string
): void {
  state.visitorLogs.push({
    id: state.seq.visitor++,
    ip,
    country,
    region,
    city,
    isp,
    path: reqPath,
    method,
    user_email: userEmail,
    user_agent: (userAgent || "").slice(0, 240),
    created_at: nowSec(),
  });
  if (state.visitorLogs.length > 1000) {
    state.visitorLogs.splice(0, state.visitorLogs.length - 1000);
  }
  schedulePersist();
}

export function listVisitorLogs(search = "", limit = 200): VisitorLogRecord[] {
  const q = search.trim().toLowerCase();
  return state.visitorLogs
    .filter(
      (v) =>
        !q ||
        v.ip.toLowerCase().includes(q) ||
        v.country.toLowerCase().includes(q) ||
        v.city.toLowerCase().includes(q) ||
        v.path.toLowerCase().includes(q) ||
        v.user_email.toLowerCase().includes(q)
    )
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, limit)
    .map((v) => ({ ...v }));
}

export function clearVisitorLogs(): void {
  state.visitorLogs = [];
  schedulePersist();
}

export function addAuditLog(
  actorEmail: string,
  action: string,
  target = "",
  ip = "",
  details = ""
): void {
  state.auditLogs.push({
    id: state.seq.audit++,
    actor_email: (actorEmail || "").toLowerCase(),
    action,
    target,
    ip,
    details: details.slice(0, 300),
    created_at: nowSec(),
  });
  if (state.auditLogs.length > 500) {
    state.auditLogs.splice(0, state.auditLogs.length - 500);
  }
  schedulePersist();
}

export function listAuditLogs(limit = 150): AuditLogRecord[] {
  return state.auditLogs
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, limit)
    .map((a) => ({ ...a }));
}

export function getAdminOverviewStats(): Record<string, number> {
  const dayAgo = nowSec() - 86400;
  const uniqueIps = new Set(state.visitorLogs.map((v) => v.ip));
  return {
    total_users: state.users.length,
    verified_users: state.users.filter((u) => u.is_verified === 1).length,
    total_visits: state.visitorLogs.length,
    visits_24h: state.visitorLogs.filter((v) => v.created_at >= dayAgo).length,
    unique_ips: uniqueIps.size,
    guest_visits: state.visitorLogs.filter((v) => !v.user_email).length,
    audit_count: state.auditLogs.length,
  };
}
