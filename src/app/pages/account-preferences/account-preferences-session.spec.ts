import { TestBed, fakeAsync, flushMicrotasks } from '@angular/core/testing';
import { ActionSheetController, AlertController } from '@ionic/angular/lazy';
import { BehaviorSubject, Subject, of, throwError } from 'rxjs';

import { Globals } from '../../globals';
import { AuthService, type ActiveProfileSession } from '../../services/auth.service';
import { AccountStoreService } from '../../services/account-store.service';
import { AccountPreferencesService } from '../../services/account-preferences.service';
import { ToastService } from '../../services/toast.service';
import { HistorySettingsService } from '../../services/history-settings.service';
import { AccountPreferencesPage } from './account-preferences.page';

describe('Account preferences session isolation', () => {
  let state: BehaviorSubject<string>;
  let revision: number;
  let page: AccountPreferencesPage;
  let fetch: jasmine.Spy;
  let update: jasmine.Spy;
  let saveUsername: jasmine.Spy;
  let savePassword: jasmine.Spy;
  let create: jasmine.Spy;
  let submit: (values?: Record<string, string>) => void;
  const payload = (id: string) => ({
    token: 'synthetic-token',
    preferences: { username: id, pickup_library: '1', keep_circ_history: true, email_notify: false },
  });
  const change = (id: string) => {
    revision++;
    state.next(id);
  };
  const current = (session: ActiveProfileSession) =>
    session.accountId === state.value && session.revision === revision;

  beforeEach(() => {
    state = new BehaviorSubject('a');
    revision = 1;
    fetch = jasmine.createSpy().and.callFake((id: string) => of(payload(id)));
    update = jasmine.createSpy().and.returnValue(of({ success: true }));
    saveUsername = jasmine.createSpy().and.resolveTo();
    savePassword = jasmine.createSpy().and.resolveTo();
    create = jasmine.createSpy().and.callFake(async ({ buttons }) => {
      submit = buttons.find((button: {role: string}) => button.role !== 'cancel').handler;
      return { present: async () => {}, dismiss: async () => {} };
    });
    TestBed.configureTestingModule({ providers: [
      { provide: Globals, useValue: { locationRegistry: [
        { evergreenId: 1, pickupEnabled: true }, { evergreenId: 2, pickupEnabled: true },
      ] } },
      { provide: AuthService, useValue: {
        snapshot: () => ({ activeAccountMeta: { id: state.value, username: state.value } }),
        authState: () => state.asObservable(),
        captureActiveProfileSession: () => state.value ? { accountId: state.value, revision } : null,
        isActiveProfileSession: current,
        updateActiveAccountUsername: saveUsername,
        updatePasswordForSession: savePassword,
      } },
      { provide: AccountPreferencesService, useValue: {
        fetchForAccount: fetch, updateForAccount: update,
        getCachedPreferences: async (id: string) => payload(id).preferences,
      } },
      { provide: AccountStoreService, useValue: { getPassword: async (id: string) => id + '-password' } },
      { provide: ToastService, useValue: { presentToast: jasmine.createSpy() } },
      { provide: HistorySettingsService, useValue: {} },
      { provide: ActionSheetController, useValue: { create } },
      { provide: AlertController, useValue: { create } },
    ] });
    page = TestBed.runInInjectionContext(() => new AccountPreferencesPage());
  });

  afterEach(() => page.ngOnDestroy());

  function open() {
    page.ionViewWillEnter();
    flushMicrotasks();
  }

  function editPassword() {
    void page.updatePassword();
    flushMicrotasks();
    submit({ new_password1: 'Synthetic1', new_password2: 'Synthetic1', current_password: 'a-password' });
  }

  it('drops obsolete reads, clears the form immediately and blocks editing cached settings', fakeAsync(() => {
    const old = new Subject();
    fetch.and.returnValues(old, of(payload('b')));
    open();
    expect(page.loading).toBeTrue();
    page.onPickupLibraryChanged(new CustomEvent('ionChange', { detail: { value: '2' } }));
    expect(update).not.toHaveBeenCalled();
    change('b');
    expect(page.preferences).toBeNull();
    old.next(payload('old-username'));
    flushMicrotasks();
    expect(page.preferences?.username).toBe('b');
    expect(saveUsername).not.toHaveBeenCalled();
    change('');
    expect(page.preferences).toBeNull();
  }));

  for (const ids of [['b'], ['b', 'a'], ['']]) {
    it('ignores a password success after switching to ' + (ids.join(' then ') || 'signed out'), fakeAsync(() => {
      const pending = new Subject();
      update.and.returnValue(pending);
      open();
      editPassword();
      expect(update).toHaveBeenCalledTimes(1);
      ids.forEach(change);
      pending.next({ success: true });
      flushMicrotasks();
      expect(savePassword).not.toHaveBeenCalled();
      expect(page.preferences?.username ?? '').toBe(state.value);
    }));
  }

  it('waits for password storage before refreshing with the confirmed credential', fakeAsync(() => {
    let finish!: () => void;
    savePassword.and.returnValue(new Promise<void>(resolve => finish = resolve));
    open();
    editPassword();
    flushMicrotasks();
    expect(savePassword).toHaveBeenCalledOnceWith({accountId: 'a', revision: 1}, 'Synthetic1');
    expect(fetch).toHaveBeenCalledTimes(1);
    finish();
    flushMicrotasks();
    expect(fetch.calls.mostRecent().args).toEqual(['a', 'a', 'Synthetic1']);
  }));

  it('cancels an obsolete dialog and shows a second deletion prompt after cancellation', fakeAsync(() => {
    open();
    void page.updatePassword();
    flushMicrotasks();
    change('b');
    flushMicrotasks();
    submit({ new_password1: 'Synthetic1', new_password2: 'Synthetic1', current_password: 'a-password' });
    expect(update).not.toHaveBeenCalled();
    const event = { detail: { checked: false }, target: { checked: false } } as unknown as CustomEvent;
    void page.onKeepCircHistoryToggle(event);
    flushMicrotasks();
    expect((event.target as HTMLIonToggleElement).checked).toBeTrue();
    void page.onKeepCircHistoryToggle(event);
    flushMicrotasks();
    expect(create).toHaveBeenCalledTimes(3);
    expect(page.preferences?.keep_circ_history).toBeTrue();
  }));

  it('sends one changed notification field and reconciles a timeout with one read', fakeAsync(() => {
    update.and.returnValue(throwError(() => new Error('timeout')));
    open();
    page.onToggleNotify('email_notify', true);
    flushMicrotasks();
    expect(update).toHaveBeenCalledOnceWith('a', 'a', 'a-password', 'synthetic-token',
      { notify_prefs_changed: true, email_notify: true });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(page.saving).toBeFalse();
  }));
});
