import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import {
  ActionSheetController,
  AlertController,
  ModalController,
} from '@ionic/angular/lazy';
import { of, Subject, throwError } from 'rxjs';

import { ItemDetailComponent } from '../components/item-detail/item-detail.component';
import { HoldsPage } from '../pages/holds/holds.page';
import { Globals } from '../globals';
import { AuthService, type ActiveProfileSession } from './auth.service';
import { AccountStoreService } from './account-store.service';
import { AccountPreferencesService } from './account-preferences.service';
import { AppCacheService } from './app-cache.service';
import { CheckoutsService } from './checkouts.service';
import { FormatFamilyService } from './format-family.service';
import {
  HoldsService,
  type AspenHold,
  type AspenMutationResult,
} from './holds.service';
import { HoldSupportService } from './hold-support.service';
import { ItemService } from './item.service';
import { ListsService } from './lists.service';
import { ListLookupService } from './list-lookup.service';
import { ToastService } from './toast.service';

describe('Managing multiple holds for one work', () => {
  let session: ActiveProfileSession;
  let sheets: jasmine.SpyObj<ActionSheetController>;
  let holds: HoldsService;
  let detail: ItemDetailComponent;
  let page: HoldsPage;
  let paperback: AspenHold;
  let audio: AspenHold;
  let toast: jasmine.Spy;
  let cached: AspenHold[];
  let requests: jasmine.Spy[];

  beforeEach(() => {
    session = { accountId: 'synthetic-a', revision: 1 };
    paperback = {
      id: 51,
      cancelId: 501,
      recordId: 601,
      groupedWorkId: 'example',
      source: 'ils',
      type: 'ils',
      format: 'Paperback',
      canFreeze: true,
      frozen: false,
    };
    audio = {
      ...paperback,
      id: 52,
      cancelId: 502,
      recordId: 602,
      format: 'Audiobook',
    };
    cached = [paperback, audio];
    toast = jasmine.createSpy('toast');
    sheets = jasmine.createSpyObj('ActionSheetController', ['create']);
    sheets.create.and.resolveTo(
      jasmine.createSpyObj<HTMLIonActionSheetElement>('Sheet', ['present'])
    );
    let dismiss!: (value: unknown) => void;
    const dismissed = new Promise((resolve) => (dismiss = resolve));
    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthService,
          useValue: {
            snapshot: () => ({
              isLoggedIn: true,
              activeAccountId: session.accountId,
            }),
            captureActiveProfileSession: () => session,
            isActiveProfileSession: (candidate: ActiveProfileSession | null) =>
              candidate?.accountId === session.accountId &&
              candidate?.revision === session.revision,
            adjustActiveProfileCounts: jasmine.createSpy(),
          },
        },
        {
          provide: Globals,
          useValue: {
            pickupLocations: [
              { id: 801, code: 'EXAMPLE', name: 'Example Branch' },
            ],
            pickupAspenNewLocation: () => '801_EXAMPLE',
          },
        },
        {
          provide: AppCacheService,
          useValue: {
            read: async () => cached,
            write: async (_key: string, rows: AspenHold[]) => {
              cached = rows;
            },
          },
        },
        { provide: ToastService, useValue: { presentToast: toast } },
        {
          provide: ModalController,
          useValue: {
            create: async () => ({
              present: async () => {},
              onDidDismiss: () => dismissed,
            }),
            dismiss: (data: unknown) => dismiss({ data }),
          },
        },
        { provide: ActionSheetController, useValue: sheets },
        ...[
          AccountStoreService,
          AccountPreferencesService,
          CheckoutsService,
          FormatFamilyService,
          ItemService,
          ListsService,
          ListLookupService,
          HoldSupportService,
          Router,
          AlertController,
          HttpClient,
        ].map((provide) => ({ provide, useValue: {} })),
      ],
    });
    holds = TestBed.inject(HoldsService);
    requests = [
      spyOn(holds, 'freezeHold').and.returnValue(of({ success: true })),
      spyOn(holds, 'thawHold').and.returnValue(of({ success: true })),
      spyOn(holds, 'changeHoldPickUpLocation').and.returnValue(
        of({ success: true })
      ),
      spyOn(holds, 'cancelHold').and.returnValue(of({ success: true })),
    ];
    spyOn(holds, 'fetchFreshActiveHolds').and.callFake(() => of(cached));
    page = TestBed.runInInjectionContext(() => new HoldsPage());
    page.ilsNotReady = [paperback, audio];
    detail = TestBed.runInInjectionContext(() => new ItemDetailComponent());
    detail.hit = {
      key: 'example',
      title: 'Example',
      itemList: [],
      raw: paperback,
    };
    detail.hold = paperback;
    detail.holdsForItem = [paperback];
  });

  function choose(text: string) {
    tick();
    const buttons = sheets.create.calls.mostRecent().args[0]!.buttons!;
    const choice = buttons.find(
      (button) => typeof button !== 'string' && button.text === text
    );
    if (!choice || typeof choice === 'string' || !choice.handler)
      throw new Error('Missing action ' + text);
    choice.handler();
    tick();
  }

  for (const [index, action] of [
    'Freeze',
    'Thaw',
    'Change pickup location',
    'Cancel Hold',
  ].entries()) {
    const nested =
      index === 2 ? 'Example Branch' : index === 3 ? 'Cancel Hold' : null;

    it(
      action +
        ' never submits for a sibling after the selected hold disappears',
      fakeAsync(() => {
        const fresh = new Subject<AspenHold[]>();
        spyOn(holds, 'fetchActiveHolds').and.returnValue(fresh);
        detail.holdsForItem = [];
        detail.hold = null;
        (
          detail as unknown as { refreshHoldForThisItem(): void }
        ).refreshHoldForThisItem();
        paperback.frozen = audio.frozen = index === 1;
        fresh.next([paperback]);
        void detail.openHoldManager();
        tick();
        if (nested) choose(action);
        fresh.next([audio]);
        expect(detail.hold as AspenHold | null).toBe(audio);
        choose(nested ?? action);
        for (const request of requests) expect(request).not.toHaveBeenCalled();
        expect(detail.hold as AspenHold | null).toBe(audio);
      })
    );

    it(
      action +
        ' updates only the original hold on dismissal of a single-row modal',
      fakeAsync(() => {
        paperback.frozen = index === 1;
        void page.openHold(paperback);
        tick();
        void detail.openHoldManager();
        choose(action);
        if (nested) choose(nested);
        const request = requests[index];
        if (index === 2)
          expect(request).toHaveBeenCalledOnceWith(501, '801_EXAMPLE', null);
        else
          expect(request).toHaveBeenCalledOnceWith(
            jasmine.objectContaining({ cancelId: 501 })
          );
        detail.close();
        tick();
        for (const rows of [page.ilsNotReady, cached]) {
          expect(rows.length).toBe(index === 3 ? 1 : 2);
          const other = rows.find((h) => h.cancelId === 502);
          expect(other?.frozen).toBeFalse();
          expect(other?.pickupLocationId).toBeUndefined();
          const original = rows.find((h) => h.cancelId === 501);
          if (index === 3) expect(original).toBeUndefined();
          else if (index === 2) expect(original?.pickupLocationId).toBe('801');
          else expect(original?.frozen).toBe(index === 0);
        }
        expect(detail.holdActionBusy).toBeFalse();
      })
    );

    it(
      action + ' rechecks the exact row before dispatch from My Holds',
      fakeAsync(() => {
        paperback.frozen = index === 1;
        void page.openHoldActions(paperback);
        tick();
        if (nested) choose(action);
        page.ilsNotReady = [audio];
        choose(nested ?? (index < 2 ? action + ' hold' : action));
        for (const request of requests) expect(request).not.toHaveBeenCalled();
      })
    );

    it(
      action + ' cannot cross a session boundary on either screen',
      fakeAsync(() => {
        paperback.frozen = index === 1;
        void detail.openHoldManager();
        tick();
        session = { ...session, revision: 2 };
        choose(action);
        void page.openHoldActions(paperback);
        tick();
        session = { ...session, revision: 3 };
        choose(index < 2 ? action + ' hold' : action);
        expect(sheets.create).toHaveBeenCalledTimes(2);
        for (const request of requests) expect(request).not.toHaveBeenCalled();
      })
    );
  }

  it('does not substitute a sibling when the format picker outlives a refresh', fakeAsync(() => {
    detail.holdsForItem = [paperback, audio];
    void detail.openHoldManager();
    tick();
    detail.hold = audio;
    detail.holdsForItem = [audio];
    cached = [audio];
    choose('Paperback • Pending');
    expect(sheets.create).toHaveBeenCalledTimes(1);
    expect(detail.hold).toBe(audio);
    for (const request of requests) expect(request).not.toHaveBeenCalled();
  }));

  for (const frozen of [false, true]) {
    it(
      'keeps the original format when only the sibling has the requested ' +
        (frozen ? 'frozen' : 'active') +
        ' state',
      fakeAsync(() => {
        paperback.frozen = !frozen;
        audio.frozen = frozen;
        cached = [audio, paperback];
        requests[frozen ? 0 : 1].and.returnValue(
          throwError(() => new Error('timeout'))
        );
        void detail.openHoldManager();
        choose(frozen ? 'Freeze' : 'Thaw');
        expect(detail.holdActionBusy).toBeTrue();
        tick(3500);
        expect(detail.hold).toBe(paperback);
        expect(detail.hold?.frozen).toBe(!frozen);
        expect(detail.holdActionBusy).toBeFalse();
        expect(toast).toHaveBeenCalledWith(
          frozen ? 'Could not freeze hold.' : 'Could not thaw hold.'
        );
      })
    );
  }

  it('does not freeze a now-ready hold or reverse a completed freeze', fakeAsync(() => {
    void detail.openHoldManager();
    detail.holdsForItem = [{ ...paperback, available: true }];
    choose('Freeze');
    void page.openHoldActions(paperback);
    page.ilsNotReady = [{ ...paperback, frozen: true }];
    choose('Freeze hold');
    for (const request of requests) expect(request).not.toHaveBeenCalled();
  }));

  it('preserves the other selection and cache when pickup succeeds after a refresh', fakeAsync(() => {
    const pending = new Subject<AspenMutationResult>();
    requests[2].and.returnValue(pending);
    void detail.openHoldManager();
    choose('Change pickup location');
    choose('Example Branch');
    detail.holdsForItem = [audio, { ...paperback, frozen: true }];
    detail.hold = audio;
    pending.next({ success: true });
    pending.complete();
    tick();
    expect(detail.hold as AspenHold | null).toBe(audio);
    expect(cached[0].pickupLocationId).toBe('801');
    expect(cached[0].frozen).toBeTrue();
    expect(cached[1].pickupLocationId).toBeUndefined();
  }));

  for (const screen of ['details', 'list']) {
    for (const frozen of [false, true]) {
      it(
        screen +
          ' releases busy state after a mutation and verification both fail, or on unsubscribe',
        fakeAsync(() => {
          paperback.frozen = frozen;
          const action = frozen ? 'Thaw' : 'Freeze';
          const request = requests[frozen ? 1 : 0];
          request.and.returnValue(throwError(() => new Error('timeout')));
          const retry = new Subject<AspenHold | null>();
          spyOn(holds, 'verifyHoldFrozenStateAfterDelay').and.returnValues(
            throwError(() => new Error('unavailable')),
            retry
          );
          const view = screen === 'details' ? detail : page;
          const busy = () =>
            screen === 'details'
              ? detail.holdActionBusy
              : page.isHoldActionBusy(paperback);
          const run = () => {
            if (screen === 'details') {
              void detail.openHoldManager();
              choose(action);
            } else {
              void page.openHoldActions(paperback);
              choose(action + ' hold');
            }
          };
          run();
          expect(busy()).toBeFalse();
          expect(toast).toHaveBeenCalledWith(
            'Could not ' + action.toLowerCase() + ' hold.'
          );
          run();
          expect(busy()).toBeTrue();
          view.ngOnDestroy();
          expect(busy()).toBeFalse();
          expect(retry.observed).toBeFalse();
        })
      );
    }
  }
});
