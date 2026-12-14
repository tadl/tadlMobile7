import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { ModalController, ActionSheetController, AlertController } from '@ionic/angular/lazy';
import { CheckoutHistoryPage } from '../pages/checkout-history/checkout-history.page';
import { AccountPreferencesPage } from '../pages/account-preferences/account-preferences.page';
import { Globals } from '../globals';
import { AuthService } from './auth.service';
import { AccountStoreService } from './account-store.service';
import { AccountPreferencesService } from './account-preferences.service';
import { HistoryService } from './history.service';
import { HistorySettingsService } from './history-settings.service';
import { ToastService } from './toast.service';
import { FormatFamilyService } from './format-family.service';

describe('Coordinated history UI', () => {
  let history: jasmine.SpyObj<HistoryService>;
  let settings: jasmine.SpyObj<HistorySettingsService>;
  let prefs: jasmine.SpyObj<AccountPreferencesService>;
  let snapshot: any;
  let changes: Subject<void>;

  beforeEach(() => {
    changes = new Subject();
    snapshot = { isLoggedIn: true, activeAccountId: 'synthetic-account' };
    history = jasmine.createSpyObj('HistoryService', ['fetchReadingHistoryPage']);
    settings = jasmine.createSpyObj('HistorySettingsService', ['update', 'status']);
    prefs = jasmine.createSpyObj('AccountPreferencesService', ['persistPreferencesForAccount']);
    prefs.persistPreferencesForAccount.and.resolveTo();
    TestBed.configureTestingModule({ providers: [
      { provide: Globals, useValue: { legacyPickupLibraryToAspenLocationId: {} } },
      { provide: AuthService, useValue: {
        snapshot: () => snapshot,
        authState: () => changes,
        captureActiveProfileSession: () => ({ accountId: snapshot.activeAccountId, revision: 1 }),
        isActiveProfileSession: (session: {accountId: string}) => snapshot.activeAccountId === session.accountId,
      } },
      { provide: AccountStoreService, useValue: {} },
      { provide: AccountPreferencesService, useValue: prefs },
      { provide: HistoryService, useValue: history },
      { provide: HistorySettingsService, useValue: settings },
      { provide: ToastService, useValue: { presentToast: jasmine.createSpy() } },
      { provide: FormatFamilyService, useValue: {} },
      { provide: ModalController, useValue: {} },
      { provide: ActionSheetController, useValue: {} },
      { provide: AlertController, useValue: {} },
    ] });
  });

  it('retries a transient failed login exactly once without the cache', () => {
    history.fetchReadingHistoryPage.and.returnValue(of({
      success: false, items: [], totalResults: 0, pageCurrent: 1, pageTotal: 1,
      sort: 'checkedOut', message: 'Login unsuccessful',
    }));
    const page = TestBed.runInInjectionContext(() => new CheckoutHistoryPage());
    page.ionViewWillEnter();
    expect(history.fetchReadingHistoryPage.calls.allArgs().map(args => args[4])).toEqual([true, false]);
    expect(page.loading).toBeFalse();
    page.ionViewDidLeave();
  });

  it('stops polling and clears the history message on an account switch', fakeAsync(() => {
    history.fetchReadingHistoryPage.and.returnValue(of({
      success: true, items: [], totalResults: 0, pageCurrent: 1, pageTotal: 1,
      sort: 'checkedOut', historyStatus: 'pending', message: 'Importing.',
    }));
    const page = TestBed.runInInjectionContext(() => new CheckoutHistoryPage());
    page.ionViewWillEnter();
    snapshot.activeAccountId = 'another-account';
    changes.next();
    tick(5000);
    expect(history.fetchReadingHistoryPage).toHaveBeenCalledTimes(1);
    expect(page.historyMessage).toBe('');
    expect(page.loading).toBeFalse();
  }));

  it('shows import status and stops polling when the history view is left', fakeAsync(() => {
    history.fetchReadingHistoryPage.and.returnValue(of({
      success: true, items: [], totalResults: 0, pageCurrent: 1, pageTotal: 1,
      sort: 'checkedOut', historyStatus: 'importing', message: 'Importing history.',
    }));
    const page = TestBed.runInInjectionContext(() => new CheckoutHistoryPage());
    page.ionViewWillEnter();
    expect(page.historyMessage).toBe('Importing history.');
    tick(5000);
    expect(history.fetchReadingHistoryPage).toHaveBeenCalledTimes(2);
    page.ionViewDidLeave();
    tick(6000);
    expect(history.fetchReadingHistoryPage).toHaveBeenCalledTimes(2);
    expect(page.items).toEqual([]);
    expect(page.loading).toBeFalse();
  }));

  it('waits through a five-minute Aspen import queue and displays the completed history', fakeAsync(() => {
    let ready = false;
    history.fetchReadingHistoryPage.and.callFake(() => of({
      success: true,
      items: ready ? [{ title: 'Example history book', groupedWorkId: 'example-work' }] : [],
      totalResults: ready ? 1 : 0, pageCurrent: 1, pageTotal: 1,
      sort: 'checkedOut', historyStatus: ready ? 'ready' : 'importing',
      message: ready ? '' : 'Importing history.',
    }));
    const page = TestBed.runInInjectionContext(() => new CheckoutHistoryPage());
    page.ionViewWillEnter();
    tick(305000);
    expect(page.loading).toBeTrue();
    expect(page.items).toEqual([]);
    expect(page.historyMessage).toBe('Importing history.');

    ready = true;
    tick(5000);
    expect(page.loading).toBeFalse();
    expect(page.items.map(item => item.title)).toEqual(['Example history book']);
    expect(page.historyMessage).toBe('');
    const callsAfterCompletion = history.fetchReadingHistoryPage.calls.count();
    tick(10000);
    expect(history.fetchReadingHistoryPage.calls.count()).toBe(callsAfterCompletion);
  }));

  it('only persists a preference after both systems confirm it', fakeAsync(() => {
    settings.update.and.returnValue(of({
      success: true, complete: false, historyStatus: 'pending', message: 'Pending.',
    }));
    settings.status.and.returnValues(
      of({ success: true, complete: false, historyStatus: 'pending', message: 'Pending.' }),
      of({ success: true, complete: true, historyStatus: 'disabled', message: 'History is off.' }),
    );
    const page = TestBed.runInInjectionContext(() => new AccountPreferencesPage());
    Object.assign(page as any, {
      session: { accountId: 'synthetic-account', revision: 1 }, activeUsername: 'synthetic-user',
      activePassword: 'synthetic-password', preferences: { keep_circ_history: true },
    });
    spyOn<any>(page, 'refreshPreferencesFromServer').and.resolveTo();
    page.updateCircHistory(false);
    tick(0);
    expect(prefs.persistPreferencesForAccount).not.toHaveBeenCalled();
    expect(page.saving).toBeTrue();
    tick(5000);
    expect(page.preferences?.keep_circ_history).toBeFalse();
    expect(prefs.persistPreferencesForAccount).toHaveBeenCalledTimes(1);
    expect(page.historyRetryEnabled).toBeNull();
    expect(page.saving).toBeFalse();
  }));

  it('offers retry without persisting a successful opt-out on partial failure', () => {
    settings.update.and.returnValue(of({
      success: false, complete: false, historyStatus: 'error', message: 'Not confirmed.',
    }));
    const page = TestBed.runInInjectionContext(() => new AccountPreferencesPage());
    Object.assign(page as any, {
      session: { accountId: 'synthetic-account', revision: 1 }, activeUsername: 'synthetic-user',
      activePassword: 'synthetic-password', preferences: { keep_circ_history: true },
    });
    spyOn<any>(page, 'refreshPreferencesFromServer').and.resolveTo();
    page.updateCircHistory(false);
    expect(prefs.persistPreferencesForAccount).not.toHaveBeenCalled();
    expect(page.historyRetryEnabled).toBeFalse();
    expect(page.historyUpdateMessage).toBe('Not confirmed.');
    expect(page.saving).toBeFalse();
  });

  it('waits for a queued import before confirming a pending opt-out', fakeAsync(() => {
    let complete = false;
    settings.update.and.returnValue(of({
      success: true, complete: false, historyStatus: 'importing', message: 'Waiting for import.',
    }));
    settings.status.and.callFake(() => of({
      success: true, complete, historyStatus: complete ? 'disabled' : 'importing',
      message: complete ? 'History is off.' : 'Waiting for import.',
    }));
    const page = TestBed.runInInjectionContext(() => new AccountPreferencesPage());
    Object.assign(page, {
      session: { accountId: 'synthetic-account', revision: 1 }, activeUsername: 'synthetic-user',
      activePassword: 'synthetic-password', preferences: { keep_circ_history: true },
    });
    spyOn<any>(page, 'refreshPreferencesFromServer').and.resolveTo();
    page.updateCircHistory(false);
    tick(305000);
    expect(page.saving).toBeTrue();
    expect(prefs.persistPreferencesForAccount).not.toHaveBeenCalled();

    complete = true;
    tick(5000);
    expect(page.saving).toBeFalse();
    expect(page.preferences?.keep_circ_history).toBeFalse();
    expect(prefs.persistPreferencesForAccount).toHaveBeenCalledTimes(1);
    expect(page.historyRetryEnabled).toBeNull();
  }));
});
