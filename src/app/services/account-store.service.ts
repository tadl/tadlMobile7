// src/app/services/account-store.service.ts
import { Injectable } from '@angular/core';
import { Preferences } from '@capacitor/preferences';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';
import { backendStorageKey } from './backend-storage';

export interface StoredAccountMeta {
  id: string;            // stable internal id (uuid-ish)
  label: string;         // display label in UI (e.g. "WILLIAM ROCKWOOD")
  username: string;      // Aspen login username (e.g. "768661" or barcode)
  lastUsedAt?: number;   // unix seconds
}

export interface StoredAccount extends StoredAccountMeta {
  // password is not stored here; it lives in secure storage
}

@Injectable({ providedIn: 'root' })
export class AccountStoreService {
  private readonly accountsIndexKey = backendStorageKey('accounts:index');
  private readonly activeAccountKey = backendStorageKey('accounts:active');
  private readonly profileCachePrefix = backendStorageKey('accounts:profile:');
  private readonly passwordPrefix = backendStorageKey('accounts:password:');
  private passwordCache = new Map<string, string>();
  private passwordLoads = new Map<string, Promise<string | null>>();

  // ---------- Accounts index (Preferences) ----------

  async listAccounts(): Promise<StoredAccountMeta[]> {
    const { value } = await Preferences.get({ key: this.accountsIndexKey });
    if (!value) return [];
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        const normalized = await this.normalizeAccounts(parsed as StoredAccountMeta[]);
        return normalized;
      }
    } catch {
      // ignore
    }
    return [];
  }

  async upsertAccountMeta(meta: Omit<StoredAccountMeta, 'id'> & { id?: string }): Promise<StoredAccountMeta> {
    const accounts = await this.listAccounts();

    // Find by id (preferred) or by username fallback
    let acct: StoredAccountMeta | undefined;
    if (meta.id) acct = accounts.find(a => a.id === meta.id);
    if (!acct) acct = accounts.find(a => a.username === meta.username);

    const now = Math.floor(Date.now() / 1000);

    if (!acct) {
      acct = {
        id: meta.id ?? this.newId(),
        username: meta.username,
        label: meta.label,
        lastUsedAt: now,
      };
      accounts.unshift(acct);
    } else {
      acct.username = meta.username;
      acct.label = meta.label;
      acct.lastUsedAt = now;
    }

    // Move the canonical account to the top, then collapse any duplicate ids/usernames.
    const rest = accounts.filter(a => a.id !== acct.id);
    const normalized = await this.normalizeAccounts([acct, ...rest], acct.id);
    return normalized.find(a => a.id === acct.id) ?? acct;
  }

  async removeAccount(accountId: string, options?: { clearActive?: boolean }): Promise<void> {
    const accounts = await this.listAccounts();
    const next = accounts.filter(a => a.id !== accountId);
    await Preferences.set({ key: this.accountsIndexKey, value: JSON.stringify(next) });

    // remove password
    await this.deletePassword(accountId);

    // clear active if needed
    if (options?.clearActive !== false) {
      const active = await this.getActiveAccountId();
      if (active === accountId) {
        await this.setActiveAccountId(null);
      }
    }

    // clear cached profile
    await this.clearCachedProfile(accountId);
  }

  // ---------- Password (Secure Storage) ----------

  async setPassword(accountId: string, password: string): Promise<void> {
    await SecureStoragePlugin.set({
      key: this.passwordPrefix + accountId,
      value: password,
    });
    this.passwordCache.set(accountId, password);
    this.passwordLoads.delete(accountId);
  }

  async getPassword(accountId: string): Promise<string | null> {
    if (!accountId) return null;

    if (this.passwordCache.has(accountId)) {
      return this.passwordCache.get(accountId) ?? null;
    }

    const existingLoad = this.passwordLoads.get(accountId);
    if (existingLoad) return existingLoad;

    const load: Promise<string | null> = SecureStoragePlugin.get({ key: this.passwordPrefix + accountId })
      .then(({ value }) => {
        // A later save, removal or sign-out supersedes this read.
        if (this.passwordLoads.get(accountId) !== load) {
          return this.passwordCache.get(accountId) ?? null;
        }
        if (value) this.passwordCache.set(accountId, value);
        return value || null;
      })
      .catch(() => null)
      .finally(() => {
        if (this.passwordLoads.get(accountId) === load) this.passwordLoads.delete(accountId);
      });
    this.passwordLoads.set(accountId, load);
    return load;
  }

  async deletePassword(accountId: string): Promise<void> {
    try {
      await SecureStoragePlugin.remove({ key: this.passwordPrefix + accountId });
    } catch {
      // ignore
    }
    this.passwordCache.delete(accountId);
    this.passwordLoads.delete(accountId);
  }

  async prewarmPassword(accountId: string): Promise<void> {
    if (!accountId) return;
    await this.getPassword(accountId);
  }

  async prewarmActivePassword(): Promise<void> {
    const activeId = await this.getActiveAccountId();
    if (!activeId) return;
    await this.prewarmPassword(activeId);
  }

  clearPasswordCache(accountId?: string): void {
    if (accountId) {
      this.passwordCache.delete(accountId);
      this.passwordLoads.delete(accountId);
      return;
    }
    this.passwordCache.clear();
    this.passwordLoads.clear();
  }

  // ---------- Active account ----------

  async getActiveAccountId(): Promise<string | null> {
    const { value } = await Preferences.get({ key: this.activeAccountKey });
    return value ?? null;
  }

  async setActiveAccountId(accountId: string | null): Promise<void> {
    if (accountId) {
      await Preferences.set({ key: this.activeAccountKey, value: accountId });
    } else {
      await Preferences.remove({ key: this.activeAccountKey });
      this.clearPasswordCache();
    }
  }

  async getActiveAccountMeta(): Promise<StoredAccountMeta | null> {
    const id = await this.getActiveAccountId();
    if (!id) return null;
    const accounts = await this.listAccounts();
    return accounts.find(a => a.id === id) ?? null;
  }

  // ---------- Cached profile (Preferences) ----------

  async cacheProfile(accountId: string, profile: any): Promise<void> {
    const sanitized = this.sanitizeProfile(profile);
    await Preferences.set({
      key: this.profileCachePrefix + accountId,
      value: JSON.stringify(sanitized),
    });
  }

  async getCachedProfile(accountId: string): Promise<any | null> {
    const { value } = await Preferences.get({ key: this.profileCachePrefix + accountId });
    if (!value) return null;
    try {
      const parsed = JSON.parse(value);
      const sanitized = this.sanitizeProfile(parsed);

      // Backfill sanitized value so any legacy cached sensitive fields are removed at rest.
      if (JSON.stringify(parsed) !== JSON.stringify(sanitized)) {
        await Preferences.set({
          key: this.profileCachePrefix + accountId,
          value: JSON.stringify(sanitized),
        });
      }

      return sanitized;
    } catch {
      return null;
    }
  }

  async clearCachedProfile(accountId: string): Promise<void> {
    await Preferences.remove({ key: this.profileCachePrefix + accountId });
  }

  // ---------- Helpers ----------

  private newId(): string {
    // no crypto dependency; good enough as internal key
    return 'acct_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
  }

  private async normalizeAccounts(accounts: StoredAccountMeta[], preferredId?: string): Promise<StoredAccountMeta[]> {
    const seenIds = new Set<string>();
    const seenUsernames = new Set<string>();
    const duplicateIds: string[] = [];
    const ordered = [...(accounts ?? [])] as Array<StoredAccountMeta & Record<string, any>>;

    if (preferredId) {
      ordered.sort((a, b) => {
        if (a?.id === preferredId) return -1;
        if (b?.id === preferredId) return 1;
        return 0;
      });
    }

    const normalized: StoredAccountMeta[] = [];

    for (const account of ordered) {
      const id = (account?.id ?? '').toString().trim();
      const username = (account?.username ?? '').toString().trim();
      if (!id || !username) {
        if (id) duplicateIds.push(id);
        continue;
      }
      if (seenIds.has(id) || seenUsernames.has(username)) {
        duplicateIds.push(id);
        continue;
      }
      seenIds.add(id);
      seenUsernames.add(username);
      // Migrate any legacy in-index password fields into secure storage and strip them from Preferences.
      const migratedPassword = this.extractLegacyPassword(account);
      if (migratedPassword) {
        const existing = await this.getPassword(id);
        if (!existing) {
          await this.setPassword(id, migratedPassword);
        }
      }

      normalized.push({
        id,
        username,
        label: (account?.label ?? '').toString(),
        lastUsedAt: Number.isFinite(Number(account?.lastUsedAt))
          ? Number(account.lastUsedAt)
          : undefined,
      });
    }

    await Preferences.set({ key: this.accountsIndexKey, value: JSON.stringify(normalized) });

    for (const duplicateId of duplicateIds) {
      // Repeated index entries may still point to the surviving account.
      if (!duplicateId || seenIds.has(duplicateId)) continue;
      await this.deletePassword(duplicateId);
      await this.clearCachedProfile(duplicateId);
      const active = await this.getActiveAccountId();
      if (active === duplicateId) {
        await this.setActiveAccountId(null);
      }
    }

    return normalized;
  }

  private extractLegacyPassword(input: Record<string, any> | null | undefined): string | null {
    if (!input || typeof input !== 'object') return null;
    const candidates = ['password', 'cat_password', 'ils_password', 'passwd', 'pwd'];
    for (const key of candidates) {
      const raw = input[key];
      const value = (raw ?? '').toString().trim();
      if (value) return value;
    }
    return null;
  }

  // Persist only the fields used by offline cards, the welcome screen and
  // circulation counters. Never copy linked profiles, session or contact data.
  private sanitizeProfile(profile: unknown): Record<string, string | number> | null {
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return null;
    const result: Record<string, string | number> = {};
    const fields = [
      'id', 'unique_ils_id', 'ils_barcode', 'ils_username', 'username',
      'firstname', 'lastname', 'displayName', 'fullname', 'numLists',
      'numCheckedOut', 'numCheckedOutIls', 'checkouts', 'numOverdue',
      'numHolds', 'numHoldsIls', 'holds', 'numHoldsAvailable',
      'numHoldsAvailableIls', 'holds_ready', 'numHoldsRequested',
      'numHoldsRequestedIls', 'finesVal', 'fines',
    ];
    for (const key of fields) {
      const value = (profile as Record<string, unknown>)[key];
      if (typeof value === 'string' || typeof value === 'number') result[key] = value;
    }
    return Object.keys(result).length ? result : null;
  }
}
