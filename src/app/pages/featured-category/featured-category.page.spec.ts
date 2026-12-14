import { TestBed, fakeAsync, flushMicrotasks } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import {
  provideHttpClientTesting,
  HttpTestingController,
} from '@angular/common/http/testing';
import { ActivatedRoute, Router } from '@angular/router';
import {
  ActionSheetController,
  AlertController,
  ModalController,
} from '@ionic/angular/lazy';
import { of, Subject } from 'rxjs';
import { Globals } from '../../globals';
import {
  AuthService,
  type ActiveProfileSession,
} from '../../services/auth.service';
import { AccountStoreService } from '../../services/account-store.service';
import { AppCacheService } from '../../services/app-cache.service';
import {
  FeaturedService,
  type FeaturedRecord,
} from '../../services/featured.service';
import { FormatFamilyService } from '../../services/format-family.service';
import { HoldsService } from '../../services/holds.service';
import {
  HoldSupportService,
  type HoldTargetOption,
} from '../../services/hold-support.service';
import { ListLookupService } from '../../services/list-lookup.service';
import {
  ListsService,
  type AspenListMutationResult,
} from '../../services/lists.service';
import { ToastService } from '../../services/toast.service';
import { FeaturedCategoryPage } from './featured-category.page';

describe('Featured category', () => {
  let http: HttpTestingController;
  let session: ActiveProfileSession;
  let page: FeaturedCategoryPage;
  let sheets: jasmine.SpyObj<ActionSheetController>;
  let support: jasmine.SpyObj<HoldSupportService>;
  let holds: jasmine.SpyObj<HoldsService>;
  let lookup: jasmine.SpyObj<ListLookupService>;
  let lists: jasmine.SpyObj<ListsService>;
  let cache: jasmine.SpyObj<AppCacheService>;
  let toast: jasmine.Spy;
  const record: FeaturedRecord = { key: 'work', title: 'Example', raw: {} };
  const book: HoldTargetOption = {
    label: 'Book',
    recordId: '101',
    formatLabel: 'Book',
  };
  const firstList = { id: '301', title: 'Example list' };
  const index = {
    lists: [firstList],
    lastListUsed: null,
    membershipsByRecordId: {},
    membershipIndexUpdatedAt: null,
  };
  const switchAccount = () => {
    session = { accountId: 'synthetic-b', revision: session.revision + 1 };
  };

  beforeEach(() => {
    session = { accountId: 'synthetic-a', revision: 1 };
    sheets = jasmine.createSpyObj('ActionSheetController', ['create']);
    sheets.create.and.resolveTo(
      jasmine.createSpyObj<HTMLIonActionSheetElement>('Sheet', [
        'present',
        'remove',
        'onDidDismiss',
      ])
    );
    support = jasmine.createSpyObj('HoldSupportService', [
      'hasCachedHoldForGroupedKey',
      'holdTargetsWithStatus',
      'defaultPickupBranchCode',
      'cacheOptimisticPlacedHold',
    ]);
    support.hasCachedHoldForGroupedKey.and.resolveTo(false);
    support.holdTargetsWithStatus.and.resolveTo([book]);
    support.defaultPickupBranchCode.and.resolveTo('EXAMPLE');
    support.cacheOptimisticPlacedHold.and.resolveTo();
    holds = jasmine.createSpyObj('HoldsService', ['placeHold']);
    holds.placeHold.and.returnValue(of({ success: true }));
    lists = jasmine.createSpyObj('ListsService', [
      'createList',
      'addTitlesToList',
    ]);
    lists.createList.and.returnValue(of({ success: true, listId: '301' }));
    lists.addTitlesToList.and.returnValue(of({ success: true }));
    lookup = jasmine.createSpyObj('ListLookupService', [
      'lookup',
      'hasLists',
      'upsertMembership',
      'replaceLists',
      'cachedMembershipsForRecord',
    ]);
    lookup.hasLists.and.resolveTo(true);
    lookup.lookup.and.resolveTo(index);
    lookup.cachedMembershipsForRecord.and.returnValue([]);
    cache = jasmine.createSpyObj('AppCacheService', ['read', 'write']);
    cache.read.and.resolveTo(null);
    cache.write.and.resolveTo();
    toast = jasmine.createSpy();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        {
          provide: Globals,
          useValue: {
            aspen_api_base: 'https://example.org/API',
            pickupLocations: [{ name: 'Example', code: 'EXAMPLE' }],
          },
        },
        {
          provide: AuthService,
          useValue: {
            snapshot: () => ({
              isLoggedIn: true,
              activeAccountId: session.accountId,
              activeAccountMeta: { username: session.accountId },
            }),
            captureActiveProfileSession: () => ({ ...session }),
            isActiveProfileSession: (value: ActiveProfileSession | null) =>
              value?.accountId === session.accountId &&
              value.revision === session.revision,
            adjustActiveProfileCounts: jasmine.createSpy(),
          },
        },
        {
          provide: AccountStoreService,
          useValue: { getPassword: async () => 'synthetic-password' },
        },
        { provide: AppCacheService, useValue: cache },
        { provide: ListLookupService, useValue: lookup },
        { provide: ListsService, useValue: lists },
        { provide: HoldSupportService, useValue: support },
        { provide: HoldsService, useValue: holds },
        {
          provide: FormatFamilyService,
          useValue: { hasPhysicalHoldableFormat: () => true },
        },
        {
          provide: ToastService,
          useValue: { presentToast: toast, presentHoldPlacedToast: toast },
        },
        { provide: ActionSheetController, useValue: sheets },
        ...[ModalController, AlertController, ActivatedRoute, Router].map(
          (provide) => ({ provide, useValue: {} })
        ),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    page = TestBed.runInInjectionContext(() => new FeaturedCategoryPage());
    page.categoryId = 'synthetic-category';
  });
  afterEach(() => http.verify());

  function choose(label: string) {
    flushMicrotasks();
    const choice = sheets.create.calls
      .mostRecent()
      .args[0]!.buttons!.find((b) => typeof b !== 'string' && b.text === label);
    if (!choice || typeof choice === 'string' || !choice.handler)
      throw new Error('Missing action ' + label);
    choice.handler();
    flushMicrotasks();
  }

  it('drops a hold if the session changes while resolving formats, including back to the same account', fakeAsync(() => {
    let resolve!: (targets: HoldTargetOption[]) => void;
    support.holdTargetsWithStatus.and.returnValue(
      new Promise((done) => (resolve = done))
    );
    void page.openRecordActions(record);
    choose('Place Hold');
    session = { ...session, revision: session.revision + 2 };
    resolve([book]);
    flushMicrotasks();
    expect(support.defaultPickupBranchCode).not.toHaveBeenCalled();
    expect(holds.placeHold).not.toHaveBeenCalled();
  }));

  it('does not let a stale pickup choice dispatch a write', fakeAsync(() => {
    support.defaultPickupBranchCode.and.resolveTo(null);
    void page.openRecordActions(record);
    choose('Place Hold');
    switchAccount();
    choose('Example');
    expect(holds.placeHold).not.toHaveBeenCalled();
  }));

  it('does not update another session after a late hold response', fakeAsync(() => {
    const response = new Subject<{ success: boolean }>();
    holds.placeHold.and.returnValue(response);
    void page.openRecordActions(record);
    choose('Place Hold');
    expect(holds.placeHold).toHaveBeenCalledOnceWith('101', 'EXAMPLE', null);
    switchAccount();
    response.next({ success: true });
    response.complete();
    expect(support.cacheOptimisticPlacedHold).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  }));

  it('ignores a list picker from the previous session', fakeAsync(() => {
    lookup.lookup.and.resolveTo({
      ...index,
      lists: [firstList, { id: '302', title: 'Other list' }],
    });
    void page.openRecordActions(record);
    choose('Add to List');
    switchAccount();
    choose(firstList.title);
    expect(lists.addTitlesToList).not.toHaveBeenCalled();
  }));

  it('ignores an earlier addition without releasing the new session’s row', fakeAsync(() => {
    const pending = new Subject<AspenListMutationResult>();
    const current = new Subject<AspenListMutationResult>();
    lists.addTitlesToList.and.returnValues(pending, current);
    void page.openRecordActions(record);
    choose('Add to List');
    expect(page.rowActionBusy(record)).toBeTrue();
    switchAccount();
    expect(page.rowActionBusy(record)).toBeFalse();
    void page.openRecordActions(record);
    choose('Add to List');
    pending.next({ success: true });
    pending.complete();
    expect(lookup.upsertMembership).not.toHaveBeenCalled();
    expect(page.rowActionBusy(record)).toBeTrue();
    current.next({ success: true });
    current.complete();
    expect(lookup.upsertMembership).toHaveBeenCalledOnceWith(
      'work',
      '301',
      'Example list'
    );
    expect(page.rowActionBusy(record)).toBeFalse();
  }));

  for (const stale of [false, true]) {
    it(
      stale
        ? 'stops after list creation if the session changes'
        : 'creates a list and adds the title as one busy operation',
      fakeAsync(() => {
        lookup.hasLists.and.resolveTo(false);
        lookup.lookup.and.resolveTo({ ...index, lists: [] });
        const pending = new Subject<AspenListMutationResult>();
        lists.createList.and.returnValue(pending);
        const prompts = page as unknown as {
          promptListBasics(): Promise<{ title: string; description: string }>;
          promptVisibility(): Promise<boolean>;
        };
        spyOn(prompts, 'promptListBasics').and.resolveTo({
          title: 'New list',
          description: '',
        });
        spyOn(prompts, 'promptVisibility').and.resolveTo(false);
        void page.openRecordActions(record);
        choose('New List');
        expect(lists.createList).toHaveBeenCalledOnceWith(
          'New list',
          '',
          false
        );
        expect(page.rowActionBusy(record)).toBeTrue();
        if (stale) switchAccount();
        pending.next({ success: true, listId: '303' });
        pending.complete();
        if (stale) {
          expect(lookup.replaceLists).not.toHaveBeenCalled();
          expect(lists.addTitlesToList).not.toHaveBeenCalled();
          expect(lookup.upsertMembership).not.toHaveBeenCalled();
        } else {
          expect(lists.addTitlesToList).toHaveBeenCalledOnceWith('303', [
            'work',
          ]);
          expect(lookup.upsertMembership).toHaveBeenCalledOnceWith(
            'work',
            '303',
            'New list'
          );
        }
        expect(page.rowActionBusy(record)).toBeFalse();
      })
    );
  }

  function requestPage(number: number) {
    flushMicrotasks();
    return http.expectOne((req) => req.params.get('page') === String(number));
  }

  function startMore() {
    page.refresh();
    requestPage(1).flush({
      result: { success: true, page_total: 2, items: [record] },
    });
    cache.read.and.resolveTo({
      success: true,
      pageCurrent: 2,
      pageTotal: 2,
      items: [{ key: 'second', title: 'Cached' }],
    });
    page.loadMore(null);
    const request = requestPage(2);
    expect(page.items.map((r) => r.title)).toEqual(['Example', 'Cached']);
    return request;
  }

  for (const empty of [false, true]) {
    it(
      'replaces cached page two with ' +
        (empty ? 'an empty page' : 'fresh metadata'),
      fakeAsync(() => {
        const request = startMore();
        request.flush({
          result: {
            success: true,
            page_total: 2,
            items: empty ? [] : [{ key: 'second', title: 'Fresh' }],
          },
        });
        flushMicrotasks();
        expect(page.items.map((r) => r.title)).toEqual(
          empty ? ['Example'] : ['Example', 'Fresh']
        );
        expect(page.loadingMore).toBeFalse();
        expect(page.infiniteDisabled).toBeTrue();
      })
    );
  }

  it('cancels a pending second page when refreshing the category', fakeAsync(() => {
    const request = startMore();
    cache.read.and.resolveTo(null);
    page.refresh();
    expect(request.cancelled).toBeTrue();
    requestPage(1).flush({
      result: {
        success: true,
        page_total: 1,
        items: [{ key: 'new', title: 'New' }],
      },
    });
    flushMicrotasks();
    expect(page.items.map((r) => r.title)).toEqual(['New']);
    expect(page.loadingMore).toBeFalse();
  }));

  it('prevents an old category request from writing its cache or emitting to a newer session', fakeAsync(() => {
    const received = jasmine.createSpy();
    TestBed.inject(FeaturedService)
      .fetchBrowseCategoryPage('example')
      .subscribe(received);
    const request = requestPage(1);
    switchAccount();
    request.flush({ result: { success: true, items: [record] } });
    flushMicrotasks();
    expect(received).not.toHaveBeenCalled();
    expect(cache.write).not.toHaveBeenCalled();
  }));
});
