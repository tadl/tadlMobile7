import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable, from, map, of, switchMap, throwError } from 'rxjs';

import { AuthService, type ActiveProfileSession } from './auth.service';
import { Globals } from '../globals';
import { AppCacheService } from './app-cache.service';

export interface AccountPreferences {
  username: string;
  hold_shelf_alias: string;
  day_phone: string;
  evening_phone: string;
  other_phone: string;
  email: string;
  melcat_id: string;
  pickup_library: string;
  default_search: string;
  keep_circ_history: boolean;
  keep_hold_history: boolean;
  email_notify: boolean;
  phone_notify: boolean;
  text_notify: boolean;
  phone_notify_number: string;
  text_notify_number: string;
}

export interface PreferencesPayload {
  token: string;
  preferences: AccountPreferences;
  raw: any;
}

export interface PreferencesUpdateResult {
  success: boolean;
  message: string;
  token?: string;
  preferences?: AccountPreferences;
  raw: any;
}

@Injectable({ providedIn: 'root' })
export class AccountPreferencesService {
  private auth = inject(AuthService);
  private http = inject(HttpClient);
  private globals = inject(Globals);
  private cache = inject(AppCacheService);

  getCachedPreferences(accountId: string): Promise<AccountPreferences | null> {
    const id = (accountId ?? '').trim();
    if (!id) return Promise.resolve(null);
    return this.cache.read<AccountPreferences>(this.preferencesCacheKey(id));
  }

  getCachedToken(accountId: string): Promise<string | null> {
    const id = (accountId ?? '').trim();
    if (!id) return Promise.resolve(null);
    return this.cache.read<string>(this.tokenCacheKey(id));
  }

  parsePayload(raw: unknown): PreferencesPayload | null {
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      typeof value === 'object' && value !== null && !Array.isArray(value);
    if (!isRecord(raw) || this.failed(raw)) return null;
    const root = raw['result'] ?? raw;
    if (!isRecord(root) || this.failed(root)) return null;
    const preferences = root['preferences'];
    if (!isRecord(preferences) || !Object.prototype.hasOwnProperty.call(preferences, 'pickup_library')) return null;
    const pickup = preferences['pickup_library'];
    if (pickup !== null && typeof pickup !== 'string' &&
      !(typeof pickup === 'number' && Number.isSafeInteger(pickup) && pickup >= 0)) return null;
    const user = root['user'];
    const token = isRecord(user) && typeof user['token'] === 'string' ? user['token'].trim() : '';
    return { token, preferences: this.normalizePreferences(preferences), raw };
  }

  fetchByCredentials(
    username: string,
    password: string
  ): Observable<PreferencesPayload> {
    const params = new HttpParams()
      .set('username', (username ?? '').trim())
      .set('password', (password ?? '').trim());

    return this.http.post<unknown>(this.preferencesFetchUrl(), params).pipe(
      map((raw) => {
        const payload = this.parsePayload(raw);
        if (!payload) throw new Error('Could not load account preferences.');
        return payload;
      })
    );
  }

  fetchForAccount(
    accountId: string,
    username: string,
    password: string
  ): Observable<PreferencesPayload> {
    const id = (accountId ?? '').trim();
    if (!id) return this.fetchByCredentials(username, password);

    const session = this.auth.captureActiveProfileSession();
    return this.fetchByCredentials(username, password).pipe(
      switchMap(res => this.isCurrent(session, id)
        ? from(this.persistAccountCache(id, res)).pipe(map(() => res))
        : of(res))
    );
  }

  updateByToken(
    token: string,
    values: Record<string, string | number | boolean>,
    username?: string,
    password?: string
  ): Observable<PreferencesUpdateResult> {
    let params = new HttpParams().set('token', (token ?? '').trim());
    const user = (username ?? '').trim();
    const pass = (password ?? '').trim();
    if (user) params = params.set('username', user);
    if (pass) params = params.set('password', pass);

    for (const [key, value] of Object.entries(values ?? {})) {
      params = params.set(key, `${value}`);
    }

    if (!params.has('v')) {
      params = params.set('v', '5');
    }

    return this.http.post<any>(this.preferencesUpdateUrl(), params).pipe(
      map((raw) => {
        const root = raw?.result ?? raw ?? {};
        const user = root?.user ?? {};
        const prefs = this.parsePayload(raw)?.preferences;
        const success = this.inferSuccess(root) && !this.failed(raw);
        const message = this.extractMessage(this.failed(raw) ? raw : root, success);

        return {
          success,
          message,
          token: (user?.token ?? '').toString().trim(),
          preferences: prefs,
          raw,
        } satisfies PreferencesUpdateResult;
      })
    );
  }

  updateForAccount(
    accountId: string,
    username: string,
    password: string,
    currentToken: string,
    values: Record<string, string | number | boolean>
  ): Observable<PreferencesUpdateResult> {
    const id = (accountId ?? '').trim();
    const user = (username ?? '').trim();
    const pass = (password ?? '').trim();
    const inMemoryToken = (currentToken ?? '').trim();

    const session = this.auth.captureActiveProfileSession();
    const token$ = inMemoryToken ? of(inMemoryToken) : from(this.getCachedToken(id));
    return token$.pipe(
      switchMap(token => {
        if (!this.isCurrent(session, id)) return throwError(() => new Error('Account changed.'));
        // The proxy handles expired tokens. Never replay a mutation after an
        // ambiguous response, even if a fresh credentials read succeeds.
        return this.updateByToken(token ?? '', values, user, pass);
      })
    );
  }

  private isCurrent(session: ActiveProfileSession | null, id: string): boolean {
    const current = this.auth.captureActiveProfileSession();
    return !!session && session.accountId === id && current?.accountId === id &&
      current.revision === session.revision;
  }

  async persistTokenForAccount(
    accountId: string,
    token: string
  ): Promise<void> {
    const id = (accountId ?? '').trim();
    const t = (token ?? '').trim();
    if (!id || !t) return;
    await this.cache.write(this.tokenCacheKey(id), t);
  }

  async persistPreferencesForAccount(
    accountId: string,
    preferences: AccountPreferences
  ): Promise<void> {
    const id = (accountId ?? '').trim();
    if (!id || !preferences) return;
    await this.cache.write(this.preferencesCacheKey(id), preferences);
  }

  private normalizePreferences(input: any): AccountPreferences {
    return {
      username: (input?.username ?? '').toString(),
      hold_shelf_alias: (input?.hold_shelf_alias ?? '').toString(),
      day_phone: (input?.day_phone ?? '').toString(),
      evening_phone: (input?.evening_phone ?? '').toString(),
      other_phone: (input?.other_phone ?? '').toString(),
      email: (input?.email ?? '').toString(),
      melcat_id: (input?.melcat_id ?? '').toString(),
      pickup_library: (input?.pickup_library ?? '').toString(),
      default_search: (input?.default_search ?? '').toString(),
      keep_circ_history: this.toBool(input?.keep_circ_history),
      keep_hold_history: this.toBool(input?.keep_hold_history),
      email_notify: this.toBool(input?.email_notify),
      phone_notify: this.toBool(input?.phone_notify),
      text_notify: this.toBool(input?.text_notify),
      phone_notify_number: (input?.phone_notify_number ?? '').toString(),
      text_notify_number: (input?.text_notify_number ?? '').toString(),
    };
  }

  private toBool(v: any): boolean {
    if (typeof v === 'boolean') return v;
    const s = `${v ?? ''}`.toLowerCase().trim();
    return s === 'true' || s === '1' || s === 'yes';
  }

  private failed(root: any): boolean {
    return !root || typeof root !== 'object' || !!root.error || root.ok === false ||
      ('success' in root && root.success !== true) ||
      (Array.isArray(root.messages) && root.messages.some((msg: { error?: unknown, success?: unknown }) =>
        !!msg?.error || msg?.success === false));
  }

  private extractMessage(root: any, success: boolean): string {
    const messages = Array.isArray(root?.messages) ? root.messages : [];
    const first = messages.find((msg: {error?: string}) => msg?.error) ?? messages[0] ?? {};
    if (typeof first?.error === 'string' && first.error.trim())
      return first.error.trim();
    if (success && typeof first?.success === 'string' && first.success.trim())
      return first.success.trim();
    if (typeof root?.message === 'string' && root.message.trim())
      return root.message.trim();
    if (typeof root?.error === 'string' && root.error.trim())
      return root.error.trim();
    return '';
  }

  private inferSuccess(root: any): boolean {
    if (this.failed(root)) return false;
    const messages = Array.isArray(root.messages) ? root.messages : [];
    return root.success === true || messages.some((m: { success?: unknown }) =>
      m?.success === true || (typeof m?.success === 'string' && !!m.success.trim()));
  }

  private async persistAccountCache(
    accountId: string,
    payload: PreferencesPayload
  ): Promise<void> {
    const id = (accountId ?? '').trim();
    if (!id) return;

    const writes: Promise<void>[] = [];
    const token = (payload?.token ?? '').toString().trim();
    if (token) {
      writes.push(this.cache.write(this.tokenCacheKey(id), token));
    }
    if (this.looksLikeValidPreferences(payload?.preferences)) {
      writes.push(this.cache.write(this.preferencesCacheKey(id), payload.preferences));
    }
    // Complete warmup only after both writes settle; fresh server data remains
    // usable even when optional local storage is unavailable.
    await Promise.allSettled(writes);
  }

  private looksLikeValidPreferences(
    prefs: AccountPreferences | null | undefined
  ): boolean {
    if (!prefs) return false;
    return !!prefs.username || !!prefs.email || !!prefs.pickup_library;
  }

  private tokenCacheKey(accountId: string): string {
    return `preferences:token:${accountId}`;
  }

  private preferencesCacheKey(accountId: string): string {
    return `preferences:data:${accountId}`;
  }

  private preferencesFetchUrl(): string {
    return `${this.globals.aspen_api_base}/Preferences`;
  }

  private preferencesUpdateUrl(): string {
    return `${this.globals.aspen_api_base}/Preferences/update_preferences`;
  }
}
