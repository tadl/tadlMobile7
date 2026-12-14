// src/app/services/holds.service.ts
import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import {
  Observable,
  catchError,
  of,
  map,
  switchMap,
  from,
  throwError,
  concat,
  filter,
  tap,
  finalize,
  shareReplay,
  timer,
} from 'rxjs';

import { Globals, type AspenPickupLocationOption } from '../globals';
import { AuthService, type ActiveProfileSession } from './auth.service';
import { AccountStoreService } from './account-store.service';
import { AppCacheService } from './app-cache.service';
import { DiscoveryUrlService } from './discovery-url.service';
import { UserApiQueueService } from './user-api-queue.service';
import { AccountPreferencesService } from './account-preferences.service';

export interface AspenHold {
  id: number; // transactionId-ish
  type: string; // "ils"
  source: string; // "ils"
  recordId?: number;
  groupedWorkId?: string;

  title?: string;
  author?: string;
  coverUrl?: string;
  linkUrl?: string;

  available?: boolean;
  frozen?: boolean;
  status?: string;
  statusMessage?: string;

  position?: number;
  holdQueueLength?: number;
  create?: number;
  createTime?: number;
  availableDate?: number;
  availableTime?: number;
  expirationDate?: number;
  expire?: number;

  pickupLocationId?: string;
  pickupLocationName?: string;

  cancelable?: boolean;
  cancelId?: number;

  canFreeze?: boolean;
  freezable?: boolean;
  allowFreezeHolds?: string;

  [k: string]: any;
}

export interface PatronHoldsResponse {
  success: boolean;
  message?: string;
  holds: {
    available: Record<string, AspenHold> | AspenHold[];
    unavailable: Record<string, AspenHold> | AspenHold[];
  };
  sortMethods?: any;
}

export interface AspenMutationResult {
  success: boolean;
  title?: string;
  message?: string;
  raw?: any;
}

/** The Evergreen hold identifier used for mutations, never a shared record/work ID. */
export function holdId(hold?: AspenHold | null): number | null {
  const id = Number(hold?.cancelId ?? hold?.id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export interface HoldChange {
  id: number;
  update: Partial<AspenHold> | null; // null means cancelled
}

export interface HoldTarget {
  session: ActiveProfileSession;
  id: number;
}

export function applyHoldChange(
  rows: AspenHold[],
  change: HoldChange
): AspenHold[] {
  if (!change.update) return rows.filter((h) => holdId(h) !== change.id);
  return rows.map((h) =>
    holdId(h) === change.id ? { ...h, ...change.update } : h
  );
}

export function pickupUpdate(
  location: AspenPickupLocationOption
): Partial<AspenHold> {
  return {
    currentPickupId: location.code,
    currentPickupName: location.name,
    pickupLocationId: String(location.id),
    pickupLocationName: location.name,
  };
}

export function holdDisplayState(h: AspenHold): 'ready' | 'active' | 'frozen' {
  const status = `${h.statusMessage ?? ''} ${h.status ?? ''}`;
  if (
    h.available === true ||
    (/\bready\b/i.test(status) && !/\bnot ready\b/i.test(status))
  )
    return 'ready';
  if (h.frozen ?? /frozen|suspend/i.test(status)) return 'frozen';
  return 'active';
}

export type HoldAction = 'freeze' | 'thaw' | 'pickup' | 'cancel';

export function canManageHold(h: AspenHold, action: HoldAction): boolean {
  if (!holdId(h) || !(Number(h.recordId) > 0)) return false;
  if (action === 'cancel') return h.cancelable !== false;
  const state = holdDisplayState(h);
  if (state === 'ready') return false;
  if (action === 'pickup') return true;
  if (action === 'thaw') return state === 'frozen';
  return (
    state === 'active' &&
    (h.canFreeze === true ||
      h.freezable === true ||
      String(h.allowFreezeHolds).trim() === '1')
  );
}

const PREF_HOLDS_CACHE_PREFIX = 'accounts:holds:'; // + accountId
const SUSPICIOUS_EMPTY_HOLDS_CACHE_THRESHOLD = 10;
const SUSPICIOUS_EMPTY_HOLDS_RETRY_DELAY_MS = 750;
const HOLD_MUTATION_VERIFY_DELAY_MS = 3500;
const HELPER_BACKED_HOLD_MUTATION_METHODS = new Set([
  'freezeHold',
  'activateHold',
  'changeHoldPickUpLocation',
]);

@Injectable({ providedIn: 'root' })
export class HoldsService {
  private http = inject(HttpClient);
  private globals = inject(Globals);
  private auth = inject(AuthService);
  private accounts = inject(AccountStoreService);
  private cache = inject(AppCacheService);
  private discoveryUrls = inject(DiscoveryUrlService);
  private userApiQueue = inject(UserApiQueueService);
  private preferences = inject(AccountPreferencesService);

  private readonly activeFetches = new Map<string, Observable<AspenHold[]>>();

  // ---------- Cache ----------

  async getCachedHolds(
    accountId: string
  ): Promise<{ holds: AspenHold[] } | null> {
    const holds = await this.cache.read<AspenHold[]>(
      PREF_HOLDS_CACHE_PREFIX + accountId
    );
    if (!Array.isArray(holds)) return null;
    return { holds };
  }

  async setCachedHolds(accountId: string, holds: AspenHold[]): Promise<void> {
    await this.cache.write(
      PREF_HOLDS_CACHE_PREFIX + accountId,
      (holds ?? []).map((hold) => this.normalizeHold(hold))
    );
  }

  // ---------- Fetch holds ----------

  /**
   * POST /API/UserAPI?method=getPatronHolds
   * Body: username/password (x-www-form-urlencoded)
   */
  fetchActiveHolds(): Observable<AspenHold[]> {
    const snap = this.auth.snapshot();
    if (!snap.isLoggedIn || !snap.activeAccountId || !snap.activeAccountMeta) {
      return from([[]]);
    }

    const cacheKey = PREF_HOLDS_CACHE_PREFIX + snap.activeAccountId;
    const cached$ = from(this.cache.read<AspenHold[]>(cacheKey)).pipe(
      filter((v): v is AspenHold[] => Array.isArray(v))
    );

    const session = this.auth.captureActiveProfileSession();
    if (!session) return from([[]]);
    const sessionKey = `${session.revision}:${session.accountId}`;
    let network$ = this.activeFetches.get(sessionKey);
    if (!network$) {
      network$ = this.fetchHoldsNetwork(snap, cacheKey).pipe(
        finalize(() => {
          this.activeFetches.delete(sessionKey);
        }),
        shareReplay({ bufferSize: 1, refCount: true })
      );
      this.activeFetches.set(sessionKey, network$);
    }

    return concat(cached$, network$);
  }

  fetchFreshActiveHolds(refreshHolds = true): Observable<AspenHold[]> {
    const snap = this.auth.snapshot();
    if (!snap.isLoggedIn || !snap.activeAccountId || !snap.activeAccountMeta) {
      return from([[]]);
    }

    const cacheKey = PREF_HOLDS_CACHE_PREFIX + snap.activeAccountId;
    return this.fetchHoldsNetwork(snap, cacheKey, refreshHolds);
  }

  async removeCachedHold(hold: AspenHold): Promise<void> {
    const session = this.auth.captureActiveProfileSession();
    const id = holdId(hold);
    if (!id || !session) return;
    const cached = await this.getCachedHolds(session.accountId);
    if (!cached || !this.auth.isActiveProfileSession(session)) return;
    await this.setCachedHolds(
      session.accountId,
      cached.holds.filter((candidate) => holdId(candidate) !== id)
    );
  }

  async upsertCachedHold(hold: AspenHold): Promise<void> {
    const session = this.auth.captureActiveProfileSession();
    if (!session) return;
    const cached = await this.getCachedHolds(session.accountId);
    if (!this.auth.isActiveProfileSession(session)) return;
    const current = [...(cached?.holds ?? [])];
    const id = holdId(hold);
    const index = current.findIndex((candidate) =>
      id
        ? holdId(candidate) === id
        : !holdId(candidate) &&
          !!hold.recordId &&
          !!hold.groupedWorkId &&
          candidate.recordId === hold.recordId &&
          candidate.groupedWorkId === hold.groupedWorkId
    );
    // A just-placed hold may not have an ID yet. It must never replace a real hold.
    if (index === -1) current.unshift(hold);
    else current[index] = { ...current[index], ...hold };
    await this.setCachedHolds(session.accountId, current);
  }

  private normalizeHoldCollection(input: any): AspenHold[] {
    if (!input) return [];
    if (Array.isArray(input)) return input as AspenHold[];

    if (typeof input === 'object') {
      return Object.values(input) as AspenHold[];
    }

    return [];
  }

  private normalizeHold(hold: AspenHold): AspenHold {
    const raw: any = hold ?? {};
    return {
      id: Number(raw?.id ?? raw?.cancelId ?? 0) || 0,
      type: (raw?.type ?? 'ils').toString(),
      source: (raw?.source ?? 'ils').toString(),
      recordId: Number(raw?.recordId ?? 0) || undefined,
      groupedWorkId: this.stringOrUndefined(raw?.groupedWorkId),
      title: this.stringOrUndefined(raw?.title),
      author: this.stringOrUndefined(raw?.author),
      coverUrl: this.discoveryUrls.normalize(raw?.coverUrl),
      linkUrl: this.stringOrUndefined(raw?.linkUrl),
      available: this.boolOrUndefined(raw?.available),
      frozen: this.boolOrUndefined(raw?.frozen),
      status: this.stringOrUndefined(raw?.status),
      statusMessage: this.stringOrUndefined(raw?.statusMessage),
      position: this.numberOrUndefined(raw?.position),
      holdQueueLength: this.numberOrUndefined(raw?.holdQueueLength),
      create: this.numberOrUndefined(raw?.create),
      createTime: this.numberOrUndefined(raw?.createTime),
      availableDate: this.numberOrUndefined(raw?.availableDate),
      availableTime: this.numberOrUndefined(raw?.availableTime),
      pickupLocationId: this.stringOrUndefined(raw?.pickupLocationId),
      pickupLocationName: this.stringOrUndefined(raw?.pickupLocationName),
      currentPickupId: this.stringOrUndefined(raw?.currentPickupId),
      currentPickupName: this.stringOrUndefined(raw?.currentPickupName),
      cancelable: this.boolOrUndefined(raw?.cancelable),
      cancelId: this.numberOrUndefined(raw?.cancelId),
      canFreeze: this.boolOrUndefined(raw?.canFreeze),
      freezable: this.boolOrUndefined(raw?.freezable),
      allowFreezeHolds: this.stringOrUndefined(raw?.allowFreezeHolds),
      expirationDate: this.numberOrUndefined(raw?.expirationDate),
      expire: this.numberOrUndefined(raw?.expire),
      format: this.compactFormat(raw?.format),
    };
  }

  // ---------- Place hold (ILS item hold) ----------

  /**
   * Place an item-level hold for the active user.
   * Aspen/LiDA does this by calling UserAPI "placeHold" with holdType=item.
   */
  placeHold(
    recordId: string,
    pickupBranch: string,
    sublocation: string | null
  ): Observable<AspenMutationResult> {
    const rid = (recordId ?? '').toString().trim();
    const pb = (pickupBranch ?? '').toString().trim();
    if (!rid) return throwError(() => new Error('missing_record_id'));
    if (!pb) return throwError(() => new Error('missing_pickup_branch'));

    return this.callUserApiMutation('placeHold', {
      itemSource: 'ils',
      pickupBranch: pb,
      sublocation: (sublocation ?? '').toString(),
      holdType: 'item',
      recordId: rid,
      useHoldNotificationPreferences: 'true',
    });
  }

  // ---------- Hold actions ----------

  /**
   * Freeze (suspend) a hold.
   *
   * IMPORTANT: This now preserves “indefinite” freezes by only sending
   * reactivationDate when the caller supplies a date.
   */
  freezeHold(
    hold: AspenHold,
    selectedReactivationDate?: Date | string | null
  ): Observable<AspenMutationResult> {
    const id = holdId(hold);
    if (!id) return throwError(() => new Error('missing_hold_id'));
    const recordId = this.pickRecordId(hold);
    if (!recordId) return throwError(() => new Error('missing_record_id'));

    // Explicitly-typed payload so TS allows payload.reactivationDate
    const payload: {
      holdId: string;
      recordId: string;
      itemSource: string;
      reactivationDate?: string;
    } = {
      holdId: String(id),
      recordId: String(recordId),
      itemSource: this.pickItemSource(hold),
    };

    const reactivationDate = this.computeReactivationDate(
      selectedReactivationDate
    );
    if (selectedReactivationDate != null && !reactivationDate) {
      return throwError(() => new Error('invalid_reactivation_date'));
    }
    if (reactivationDate) {
      payload.reactivationDate = reactivationDate;
    }

    return this.callUserApiMutation('freezeHold', payload);
  }

  /**
   * Explicit helper for an indefinite freeze.
   * (No reactivationDate param will be sent.)
   */
  freezeHoldIndefinitely(hold: AspenHold): Observable<AspenMutationResult> {
    return this.freezeHold(hold, null);
  }

  thawHold(hold: AspenHold): Observable<AspenMutationResult> {
    const id = holdId(hold);
    if (!id) return throwError(() => new Error('missing_hold_id'));
    const recordId = this.pickRecordId(hold);
    if (!recordId) return throwError(() => new Error('missing_record_id'));

    return this.callUserApiMutation('activateHold', {
      holdId: String(id),
      recordId: String(recordId),
      itemSource: this.pickItemSource(hold),
    });
  }

  /** Retry only the read after an ambiguous transport error, never the mutation. */
  setHoldFrozen(
    hold: AspenHold,
    frozen: boolean
  ): Observable<Partial<AspenHold> | null> {
    const session = this.auth.captureActiveProfileSession();
    const request = frozen ? this.freezeHold(hold) : this.thawHold(hold);
    const status = frozen ? 'Frozen' : 'Pending';
    return request.pipe(
      map((result) =>
        result.success ? { frozen, status, statusMessage: status } : null
      ),
      catchError(() =>
        this.auth.isActiveProfileSession(session)
          ? this.verifyHoldFrozenStateAfterDelay(hold, frozen)
          : of(null)
      )
    );
  }

  verifyHoldFrozenStateAfterDelay(
    hold: AspenHold,
    expectedFrozen: boolean,
    delayMs = HOLD_MUTATION_VERIFY_DELAY_MS
  ): Observable<AspenHold | null> {
    const session = this.auth.captureActiveProfileSession();
    const id = holdId(hold);
    if (!session || !id) return of(null);
    return timer(delayMs).pipe(
      switchMap(() =>
        this.auth.isActiveProfileSession(session)
          ? this.fetchFreshActiveHolds(true)
          : of([] as AspenHold[])
      ),
      map((holds) => {
        if (!this.auth.isActiveProfileSession(session)) return null;
        const match = holds.find((candidate) => holdId(candidate) === id);
        if (!match) return null;
        const status = `${match.statusMessage ?? ''} ${match.status ?? ''}`;
        const frozen =
          match.frozen ??
          (/frozen|suspend/i.test(status)
            ? true
            : /active|pending|ready/i.test(status)
            ? false
            : undefined);
        return frozen === expectedFrozen ? match : null;
      })
    );
  }

  cancelHold(hold: AspenHold): Observable<AspenMutationResult> {
    const cancelId = holdId(hold);
    if (!cancelId) return throwError(() => new Error('missing_cancel_id'));
    const recordId = this.pickRecordId(hold);
    if (!recordId) return throwError(() => new Error('missing_record_id'));

    return this.callUserApiMutation('cancelHold', {
      cancelId: String(cancelId),
      recordId: String(recordId),
      itemSource: this.pickItemSource(hold),
    });
  }

  /**
   * Change pickup location.
   *
   * Aspen expects `newLocation` in the form "<locationId>_<pickupBranchCode>" (e.g. "2_TADL-EBB")
   * and your build validates `pickupBranch`, which must be the code portion (e.g. "TADL-EBB").
   */
  changeHoldPickUpLocation(
    holdId: number,
    newLocation: string,
    newSublocation: string | null
  ): Observable<AspenMutationResult> {
    if (!Number.isSafeInteger(holdId) || holdId <= 0)
      return throwError(() => new Error('missing_hold_id'));
    const loc = (newLocation ?? '').trim();
    if (!loc) return throwError(() => new Error('missing_new_location'));

    const sub = (newSublocation ?? '').toString();

    // Accept either "TADL-EBB" or "2_TADL-EBB"
    const pickupBranch = this.extractPickupBranchCode(loc);

    return this.callUserApiMutation('changeHoldPickUpLocation', {
      holdId: String(holdId),

      // required by Aspen:
      newLocation: loc,
      newSublocation: sub,

      // required by your build's validatePickupBranch():
      pickupBranch,

      // compatibility aliases (harmless if ignored):
      sublocation: sub,
      newPickupBranch: pickupBranch,
    });
  }

  private extractPickupBranchCode(newLocation: string): string {
    const s = (newLocation ?? '').trim();
    const parts = s.split('_');
    if (parts.length >= 2) {
      return parts.slice(1).join('_').trim();
    }
    return s;
  }

  private fetchHoldsNetwork(
    snap: ReturnType<AuthService['snapshot']>,
    cacheKey: string,
    refreshHolds = true
  ): Observable<AspenHold[]> {
    const session = this.auth.captureActiveProfileSession();
    if (!session) return throwError(() => new Error('not_logged_in'));
    return from(
      Promise.all([
        this.preferences.getCachedToken(snap.activeAccountId!),
        this.accounts.getPassword(snap.activeAccountId!),
        this.cache.read<AspenHold[]>(cacheKey),
      ])
    ).pipe(
      switchMap(([token, password, cached]) => {
        if (!token && !password)
          return throwError(() => new Error('missing_auth'));
        const cachedHolds = Array.isArray(cached) ? cached : [];

        return this.userApiQueue.run(snap.activeAccountId, () =>
          this.requestPatronHolds(
            session,
            snap,
            token,
            password,
            refreshHolds
          ).pipe(
            switchMap((r) => {
              const holds = this.holdsFromResponse(r);
              if (!this.isSuspiciousEmptyHolds(holds, cachedHolds))
                return from([holds]);

              return timer(SUSPICIOUS_EMPTY_HOLDS_RETRY_DELAY_MS).pipe(
                switchMap(() =>
                  this.requestPatronHolds(session, snap, token, password, true)
                ),
                map((retryResponse) => this.holdsFromResponse(retryResponse))
              );
            }),
            tap((holds) => {
              if (!this.auth.isActiveProfileSession(session)) return;
              this.cache.write(cacheKey, holds).catch(() => {});
            })
          )
        );
      })
    );
  }

  private requestPatronHolds(
    session: ActiveProfileSession,
    snap: ReturnType<AuthService['snapshot']>,
    token: string | null,
    password: string | null,
    refreshHolds = true
  ): Observable<PatronHoldsResponse> {
    if (!this.auth.isActiveProfileSession(session))
      return throwError(() => new Error('session_changed'));
    let params = new HttpParams().set('method', 'getPatronHolds');
    if (refreshHolds) params = params.set('refreshHolds', 'true');

    const body = this.authBodyFor(snap, token, password);

    const headers = new HttpHeaders({
      'Content-Type': 'application/x-www-form-urlencoded',
    });

    return this.http
      .post<any>(`${this.globals.aspen_api_base}/UserAPI`, body.toString(), {
        params,
        headers,
      })
      .pipe(
        map((raw) => (raw?.result ?? raw) as PatronHoldsResponse),
        tap((result) => this.persistReturnedHelperToken(session, result))
      );
  }

  private holdsFromResponse(r: PatronHoldsResponse): AspenHold[] {
    const available = r?.holds?.available;
    const unavailable = r?.holds?.unavailable;
    if (
      r?.success !== true ||
      !available ||
      typeof available !== 'object' ||
      !unavailable ||
      typeof unavailable !== 'object'
    ) {
      throw new Error(
        typeof r?.message === 'string' ? r.message : 'Could not refresh holds.'
      );
    }
    const all = [
      ...this.normalizeHoldCollection(available),
      ...this.normalizeHoldCollection(unavailable),
    ];
    if (all.some((h) => !h?.type && !h?.source)) {
      throw new Error('Malformed hold collection.');
    }
    return all
      .filter((h) => h?.type === 'ils' || h?.source === 'ils')
      .map((hold) => this.normalizeHold(hold));
  }

  private isSuspiciousEmptyHolds(
    holds: AspenHold[],
    cachedHolds: AspenHold[]
  ): boolean {
    return (
      holds.length === 0 &&
      cachedHolds.length >= SUSPICIOUS_EMPTY_HOLDS_CACHE_THRESHOLD
    );
  }

  // ---------- Core mutation plumbing ----------

  private callUserApiMutation(
    method: string,
    extraParams: Record<string, string>
  ): Observable<AspenMutationResult> {
    const snap = this.auth.snapshot();
    const session = this.auth.captureActiveProfileSession();
    if (
      !session ||
      !snap.isLoggedIn ||
      !snap.activeAccountId ||
      !snap.activeAccountMeta
    ) {
      return throwError(() => new Error('not_logged_in'));
    }

    return from(
      Promise.all([
        this.preferences.getCachedToken(snap.activeAccountId),
        this.accounts.getPassword(snap.activeAccountId),
      ])
    ).pipe(
      switchMap(([token, password]) => {
        if (!token && !password)
          return throwError(() => new Error('missing_auth'));

        let params = new HttpParams().set('method', method);
        if (HELPER_BACKED_HOLD_MUTATION_METHODS.has(method)) {
          params = params.set('userApiBackend', 'helper');
        }
        for (const [k, v] of Object.entries(extraParams)) {
          params = params.set(k, (v ?? '').toString());
        }

        const body = this.authBodyFor(snap, token, password);

        const headers = new HttpHeaders({
          'Content-Type': 'application/x-www-form-urlencoded',
        });

        return this.userApiQueue.run(snap.activeAccountId, () => {
          if (!this.auth.isActiveProfileSession(session))
            return throwError(() => new Error('session_changed'));
          return this.http
            .post<any>(
              `${this.globals.aspen_api_base}/UserAPI`,
              body.toString(),
              { params, headers }
            )
            .pipe(
              map((raw) => raw?.result ?? raw),
              tap((r) => this.persistReturnedHelperToken(session, r)),
              map((r: any) => {
                const success = r?.success === true;
                return {
                  success,
                  title: typeof r?.title === 'string' ? r.title : undefined,
                  message:
                    typeof r?.message === 'string' ? r.message : undefined,
                  raw: r,
                } satisfies AspenMutationResult;
              })
            );
        });
      })
    );
  }

  private authBodyFor(
    snap: ReturnType<AuthService['snapshot']>,
    token: string | null,
    password: string | null
  ): URLSearchParams {
    const body = new URLSearchParams();
    if (token) body.set('token', token);
    body.set('username', snap.activeAccountMeta!.username);
    if (password) body.set('password', password);
    return body;
  }

  private persistReturnedHelperToken(
    session: ActiveProfileSession,
    result: any
  ): void {
    const token = (result?.helperToken ?? result?.token ?? '')
      .toString()
      .trim();
    if (!token || !this.auth.isActiveProfileSession(session)) return;
    this.preferences
      .persistTokenForAccount(session.accountId, token)
      .catch(() => {});
  }

  // ---------- Small helpers ----------

  private stringOrUndefined(value: any): string | undefined {
    const text = (value ?? '').toString().trim();
    return text || undefined;
  }

  private numberOrUndefined(value: any): number | undefined {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }

  private boolOrUndefined(value: any): boolean | undefined {
    if (value === true || value === false) return value;
    const text = (value ?? '').toString().trim().toLowerCase();
    if (['true', '1', 'yes'].includes(text)) return true;
    if (['false', '0', 'no'].includes(text)) return false;
    return undefined;
  }

  private compactFormat(value: any): string | string[] | undefined {
    if (Array.isArray(value)) {
      const items = value
        .map((item) => this.stringOrUndefined(item))
        .filter((item): item is string => !!item);
      return items.length ? items : undefined;
    }
    return this.stringOrUndefined(value);
  }

  private pickRecordId(hold: AspenHold): number | null {
    const n = Number((hold as any)?.recordId);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  private pickItemSource(hold: AspenHold): string {
    const s = ((hold as any)?.source ?? (hold as any)?.type ?? 'ils')
      .toString()
      .trim();
    return s || 'ils';
  }

  /** Date-only values are calendar dates, independent of the device time zone. */
  private computeReactivationDate(
    selected: Date | string | null | undefined
  ): string | null {
    if (selected == null) return null;
    if (selected instanceof Date) {
      return Number.isFinite(selected.getTime())
        ? this.formatYmd(selected)
        : null;
    }

    const date = selected.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const parsed = new Date(`${date}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === date
      ? date
      : null;
  }

  private formatYmd(dt: Date): string {
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
}
