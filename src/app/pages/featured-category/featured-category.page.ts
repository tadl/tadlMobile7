import {
  Component,
  inject,
  ChangeDetectionStrategy,
  OnDestroy,
} from '@angular/core';

import { ActivatedRoute, Router } from '@angular/router';
import {
  IonicModule,
  ModalController,
  ActionSheetController,
  AlertController,
  type ActionSheetButton,
} from '@ionic/angular/lazy';
import { EMPTY, Subscription, finalize, switchMap } from 'rxjs';

import { Globals } from '../../globals';
import { ToastService } from '../../services/toast.service';
import {
  FeaturedService,
  type FeaturedRecord,
} from '../../services/featured.service';
import { ItemDetailComponent } from '../../components/item-detail/item-detail.component';
import type { AspenSearchHit } from '../../services/search.service';
import { ListsService, type AspenUserList } from '../../services/lists.service';
import { HoldsService } from '../../services/holds.service';
import {
  AuthService,
  type ActiveProfileSession,
} from '../../services/auth.service';
import { FormatFamilyService } from '../../services/format-family.service';
import { ListLookupService } from '../../services/list-lookup.service';
import {
  HoldSupportService,
  HoldTargetOption,
} from '../../services/hold-support.service';

@Component({
  standalone: true,
  selector: 'app-featured-category',
  templateUrl: './featured-category.page.html',
  styleUrls: ['./featured-category.page.scss'],
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [IonicModule],
})
export class FeaturedCategoryPage implements OnDestroy {
  globals = inject(Globals);
  private route = inject(ActivatedRoute);
  private featured = inject(FeaturedService);
  private toast = inject(ToastService);
  private modalCtrl = inject(ModalController);
  private actionSheetController = inject(ActionSheetController);
  private alertCtrl = inject(AlertController);
  private listsService = inject(ListsService);
  private listLookup = inject(ListLookupService);
  private holds = inject(HoldsService);
  private auth = inject(AuthService);
  private formatFamily = inject(FormatFamilyService);
  private holdSupport = inject(HoldSupportService);
  private router = inject(Router);

  loading = false;
  loadingMore = false;

  categoryId = '';
  categoryTitle = 'Featured';
  items: FeaturedRecord[] = [];
  page = 1;
  totalPages = 1;
  pageSize = 20;
  infiniteDisabled = true;
  private readonly rowActions = new Map<string, ActiveProfileSession>();
  private readonly pages = new Map<number, FeaturedRecord[]>();
  private pageRequest?: Subscription;
  private destroyed = false;

  ngOnDestroy() {
    this.destroyed = true;
    this.pageRequest?.unsubscribe();
  }

  ionViewDidLeave() {
    this.pageRequest?.unsubscribe();
  }

  ionViewWillEnter() {
    this.categoryId = (this.route.snapshot.paramMap.get('id') ?? '')
      .toString()
      .trim();
    const label = (this.route.snapshot.queryParamMap.get('label') ?? '')
      .toString()
      .trim();
    if (label) this.categoryTitle = label;
    this.refresh();
  }

  refresh(ev?: any) {
    this.pageRequest?.unsubscribe();
    this.pages.clear();
    this.items = [];
    this.infiniteDisabled = true;
    this.page = 1;
    this.totalPages = 1;
    if (!this.categoryId) {
      this.toast.presentToast('Invalid featured category.');
      ev?.target?.complete?.();
      return;
    }
    this.loadPage(1, ev);
  }

  loadMore(ev: any) {
    if (
      this.loadingMore ||
      this.loading ||
      this.infiniteDisabled ||
      this.page >= this.totalPages
    ) {
      ev?.target?.complete?.();
      return;
    }
    this.loadPage(this.page + 1, ev);
  }

  private loadPage(page: number, ev?: any) {
    const session = this.auth.captureActiveProfileSession();
    const categoryId = this.categoryId;
    this.loading = page === 1;
    this.loadingMore = page > 1;
    const isCurrent = () =>
      !this.destroyed &&
      this.categoryId === categoryId &&
      (session
        ? this.auth.isActiveProfileSession(session)
        : !this.auth.captureActiveProfileSession());
    this.pageRequest = this.featured
      .fetchBrowseCategoryPage(categoryId, page, this.pageSize)
      .pipe(
        finalize(() => {
          this.loading = this.loadingMore = false;
          ev?.target?.complete?.();
        })
      )
      .subscribe({
        next: (res) => {
          if (!isCurrent()) return;
          if (!res?.success || !Array.isArray(res.items)) {
            this.toast.presentToast(
              res?.message || 'Could not load featured titles.'
            );
            return;
          }
          this.categoryTitle = res.title?.trim() || this.categoryTitle;
          this.page = page;
          this.totalPages = Number(res.pageTotal || page);
          // A page can emit twice. A fresh empty page also replaces the cached rows.
          this.pages.set(page, res.items);
          this.items = Array.from(this.pages.values()).flat();
          this.infiniteDisabled = this.page >= this.totalPages;
        },
        error: () => {
          if (isCurrent())
            this.toast.presentToast('Could not load featured titles.');
        },
      });
  }

  coverUrl(i: FeaturedRecord): string {
    return (i?.image ?? '').toString().trim();
  }

  titleText(i: FeaturedRecord): string {
    return (i?.title ?? '').toString().trim() || 'Untitled';
  }

  authorText(i: FeaturedRecord): string {
    return (i?.author ?? '').toString().trim();
  }

  async openRecord(i: FeaturedRecord) {
    const isEvent = (i?.type ?? '').toString().trim().toLowerCase() === 'event';
    const url = (i?.url ?? '').toString().trim();
    if (isEvent && url) {
      await this.globals.open_page(url);
      return;
    }

    const hit = this.asSearchHit(i);
    if (!hit) {
      this.toast.presentToast(
        'No record link available for this featured item.'
      );
      return;
    }

    await this.openRecordDetails(hit);
  }

  async openRecordActions(i: FeaturedRecord, ev?: Event) {
    ev?.stopPropagation();

    const isEvent = (i?.type ?? '').toString().trim().toLowerCase() === 'event';
    const eventUrl = (i?.url ?? '').toString().trim();
    if (isEvent && eventUrl) {
      const sheet = await this.actionSheetController.create({
        header: this.titleText(i),
        buttons: [
          {
            text: 'Open Event',
            handler: () => this.globals.open_page(eventUrl),
          },
          { text: 'Close', role: 'cancel' },
        ],
      });
      await sheet.present();
      return;
    }

    const hit = this.asSearchHit(i);
    if (!hit) {
      this.toast.presentToast(
        'No record link available for this featured item.'
      );
      return;
    }

    const session = this.auth.captureActiveProfileSession();
    const buttons: ActionSheetButton[] = [];
    if (session && this.canPlaceHoldFromHit(hit)) {
      const hasCachedHold = await this.hasCachedHoldForGroupedWork(hit);
      if (!this.isCurrentActionSession(session)) return;
      if (hasCachedHold) {
        buttons.push({
          text: 'On hold',
          cssClass: 'action-sheet-disabled-option',
          handler: () => false,
        });
      } else {
        buttons.push({
          text: 'Place Hold',
          handler: () => this.placeHoldFromHit(hit, session),
        });
      }
    }

    buttons.push(
      {
        text: 'View Details',
        handler: () => this.openRecordDetails(hit),
      },
      { text: 'Close', role: 'cancel' }
    );

    if (session) {
      const hasLists = await this.canAddToList();
      if (!this.isCurrentActionSession(session)) return;
      buttons.splice(buttons.length - 2, 0, {
        text: hasLists ? 'Add to List' : 'New List',
        handler: () => this.addHitToList(hit, session),
      });
    }

    const sheet = await this.actionSheetController.create({
      header: hit.title || 'Featured Item',
      buttons,
    });
    if (this.destroyed || (session && !this.isCurrentActionSession(session))) {
      sheet.remove();
      return;
    }
    await sheet.present();
  }

  rowActionBusy(i: FeaturedRecord): boolean {
    const key = (i?.key ?? '').toString().trim();
    return this.rowActionBusyForKey(key);
  }

  trackByRecord(_idx: number, i: FeaturedRecord): string {
    return (i?.key ?? '').toString().trim() || `${_idx}`;
  }

  canPlaceHoldFromHit(hit: AspenSearchHit): boolean {
    return this.formatFamily.hasPhysicalHoldableFormat(hit);
  }

  mediaIconName(hit: AspenSearchHit): string {
    return this.formatFamily.iconNameForItem(hit);
  }

  mediaIconNameForRecord(i: FeaturedRecord): string {
    return this.formatFamily.iconNameForItem({
      format: (i as any)?.format,
      itemList: (i as any)?.itemList,
    });
  }

  private asSearchHit(i: FeaturedRecord): AspenSearchHit | null {
    const key = (i?.key ?? '').toString().trim();
    if (!key) return null;

    return {
      key,
      title: this.titleText(i),
      author: this.authorText(i) || undefined,
      coverUrl: this.coverUrl(i) || undefined,
      summary: (i?.summary ?? '').toString().trim() || undefined,
      language: undefined,
      format: undefined,
      itemList: Array.isArray(i?.itemList) ? (i.itemList as any) : [],
      catalogUrl: `${
        this.globals.aspen_discovery_base
      }/GroupedWork/${encodeURIComponent(key)}`,
      raw: i?.raw ?? i,
    };
  }

  private async openRecordDetails(hit: AspenSearchHit): Promise<void> {
    const modal = await this.modalCtrl.create({
      component: ItemDetailComponent,
      componentProps: { hit },
    });
    this.globals.modal_open = true;
    await modal.present();
  }

  private async addHitToList(
    hit: AspenSearchHit,
    session: ActiveProfileSession
  ): Promise<void> {
    if (!this.isCurrentActionSession(session)) return;
    const recordId = (hit?.key ?? '').toString().trim();
    if (!recordId) {
      this.toast.presentToast('This record is missing an id.');
      return;
    }

    let lists: AspenUserList[] = [];
    let lastListUsed: string | null = null;
    try {
      const lookup = await this.listLookup.lookup([]);
      if (!this.isCurrentActionSession(session)) return;
      lists = this.orderListsForAction(lookup.lists, lookup.lastListUsed);
      lastListUsed = lookup.lastListUsed;
    } catch {
      if (this.isCurrentActionSession(session))
        this.toast.presentToast('Could not load your lists.');
      return;
    }

    if (!lists.length) {
      await this.createListAndAddHit(hit, session);
      return;
    }

    if (lists.length === 1) {
      this.addRecordToNamedList(lists[0], hit, session);
      return;
    }

    const sheet = await this.actionSheetController.create({
      header: 'Add to which list?',
      subHeader: lastListUsed
        ? 'Most recently used list is shown first.'
        : undefined,
      buttons: [
        ...lists.map(
          (list): ActionSheetButton => ({
            text: this.actionListLabel(list),
            handler: () => this.addRecordToNamedList(list, hit, session),
          })
        ),
        { text: 'Close', role: 'cancel' },
      ],
    });
    if (!this.isCurrentActionSession(session)) {
      sheet.remove();
      return;
    }
    await sheet.present();
  }

  private actionListLabel(list: AspenUserList): string {
    const title = (list?.title ?? '').toString().trim() || 'Untitled list';
    const n = Number((list as any)?.numTitles ?? 0);
    const base = Number.isFinite(n) && n > 0 ? `${title} (${n})` : title;
    return base;
  }

  private addRecordToNamedList(
    list: AspenUserList,
    hit: AspenSearchHit,
    session: ActiveProfileSession
  ): void {
    if (!this.isCurrentActionSession(session)) return;
    const listId = (list?.id ?? '').toString().trim();
    const recordId = (hit?.key ?? '').toString().trim();
    if (!listId || !recordId) return;
    if (this.rowActionBusyForKey(recordId)) return;
    if (
      this.listLookup
        .cachedMembershipsForRecord(recordId)
        .some((m) => m.listId === listId)
    ) {
      this.toast.presentToast('Already on this list.');
      return;
    }

    this.rowActions.set(recordId, session);
    this.listsService
      .addTitlesToList(listId, [recordId])
      .pipe(finalize(() => this.finishRowAction(recordId, session)))
      .subscribe({
        next: (res) => {
          if (!this.isCurrentActionSession(session)) return;
          if (res?.success !== true) {
            this.toast.presentToast(res?.message || 'Could not add to list.');
            return;
          }
          const listTitle =
            (list?.title ?? '').toString().trim() || 'Untitled list';
          this.listLookup.upsertMembership(recordId, listId, listTitle);
          this.toast.presentToast(res?.message || 'Added to list.');
        },
        error: () => {
          if (this.isCurrentActionSession(session))
            this.toast.presentToast('Could not add to list.');
        },
      });
  }

  private orderListsForAction(
    lists: AspenUserList[],
    lastListUsed: string | null
  ): AspenUserList[] {
    const preferred = (lastListUsed ?? '').toString().trim();
    if (!preferred) return (lists ?? []).slice();

    return (lists ?? []).slice().sort((a, b) => {
      const aId = (a?.id ?? '').toString().trim();
      const bId = (b?.id ?? '').toString().trim();
      if (aId === preferred && bId !== preferred) return -1;
      if (bId === preferred && aId !== preferred) return 1;
      return 0;
    });
  }

  private async canAddToList(): Promise<boolean> {
    try {
      return await this.listLookup.hasLists();
    } catch {
      return false;
    }
  }

  private async createListAndAddHit(
    hit: AspenSearchHit,
    session: ActiveProfileSession
  ): Promise<void> {
    const key = hit.key.trim();
    if (!key || !this.isCurrentActionSession(session)) return;
    const basics = await this.promptListBasics(session);
    if (!basics || !this.isCurrentActionSession(session)) return;
    const isPublic = await this.promptVisibility(session);
    if (
      isPublic === null ||
      !this.isCurrentActionSession(session) ||
      this.rowActionBusyForKey(key)
    )
      return;

    this.rowActions.set(key, session);
    let created: AspenUserList | undefined;
    const addFailed =
      'List created, but could not add this title. Please try again.';
    this.listsService
      .createList(basics.title, basics.description, isPublic)
      .pipe(
        switchMap((res) => {
          if (!this.isCurrentActionSession(session)) return EMPTY;
          if (res?.success !== true || !res.listId) {
            this.toast.presentToast(res?.message || 'Could not create list.');
            return EMPTY;
          }
          created = {
            id: res.listId,
            title: res.listTitle || basics.title,
            description: basics.description,
            public: isPublic,
            numTitles: 0,
          };
          this.listLookup.replaceLists([created]);
          return this.listsService.addTitlesToList(created.id, [key]);
        }),
        finalize(() => this.finishRowAction(key, session))
      )
      .subscribe({
        next: (res) => {
          if (!this.isCurrentActionSession(session) || !created) return;
          if (res?.success !== true) {
            this.toast.presentToast(addFailed);
            return;
          }
          this.listLookup.upsertMembership(
            key,
            String(created.id),
            created.title || basics.title
          );
          this.toast.presentToast(res.message || 'Added to list.');
        },
        error: () => {
          if (this.isCurrentActionSession(session))
            this.toast.presentToast(
              created ? addFailed : 'Could not create list.'
            );
        },
      });
  }

  private async promptListBasics(
    session: ActiveProfileSession
  ): Promise<{ title: string; description: string } | null> {
    let basics: { title: string; description: string } | null = null;
    const alert = await this.alertCtrl.create({
      header: 'Create List',
      inputs: [
        { name: 'title', type: 'text', placeholder: 'List title' },
        {
          name: 'description',
          type: 'textarea',
          placeholder: 'Description (optional)',
        },
      ],
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: 'Continue',
          handler: (data) => {
            if (!this.isCurrentActionSession(session)) return true;
            const title = (data?.title ?? '').toString().trim();
            if (!title) {
              this.toast.presentToast('List title is required.');
              return false;
            }
            basics = {
              title,
              description: (data?.description ?? '').toString().trim(),
            };
            return true;
          },
        },
      ],
    });
    if (!this.isCurrentActionSession(session)) {
      alert.remove();
      return null;
    }
    await alert.present();
    await alert.onDidDismiss();
    return basics;
  }

  private async promptVisibility(
    session: ActiveProfileSession
  ): Promise<boolean | null> {
    let isPublic: boolean | null = null;
    const alert = await this.alertCtrl.create({
      header: 'List Visibility',
      message: 'Choose whether this list is private or public.',
      inputs: [
        { type: 'radio', label: 'Private', value: 'private', checked: true },
        { type: 'radio', label: 'Public', value: 'public' },
      ],
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: 'Save',
          handler: (value) => {
            isPublic = value === 'public';
          },
        },
      ],
    });
    if (!this.isCurrentActionSession(session)) {
      alert.remove();
      return null;
    }
    await alert.present();
    await alert.onDidDismiss();
    return isPublic;
  }

  private async placeHoldFromHit(
    hit: AspenSearchHit,
    session: ActiveProfileSession
  ): Promise<void> {
    if (
      !this.isCurrentActionSession(session) ||
      this.rowActionBusyForKey(hit.key)
    )
      return;
    const holdTargets = await this.holdTargetsWithStatusForHit(hit);
    if (!this.isCurrentActionSession(session)) return;
    const availableTargets = holdTargets.filter((x) => !x.isOnHold);

    if (!availableTargets.length) {
      this.toast.presentToast('You already have all holdable formats on hold.');
      return;
    }

    let selectedTarget = availableTargets[0];
    if (holdTargets.length > 1) {
      const picked = await this.pickHoldTarget(holdTargets, session);
      if (!picked || !this.isCurrentActionSession(session)) return;
      selectedTarget = picked;
    }

    const defaultPickup = await this.holdSupport.defaultPickupBranchCode();
    if (!this.isCurrentActionSession(session)) return;
    const submit = (pickup: string) =>
      this.placeHoldNow(
        hit,
        selectedTarget.recordId,
        pickup,
        session,
        selectedTarget.formatLabel || selectedTarget.label
      );
    if (defaultPickup) {
      submit(defaultPickup);
      return;
    }
    const buttons: ActionSheetButton[] = this.globals.pickupLocations.map(
      (loc) => ({ text: loc.name, handler: () => submit(loc.code) })
    );
    buttons.push({ text: 'Close', role: 'cancel' });
    const sheet = await this.actionSheetController.create({
      header: 'Pick up where?',
      buttons,
    });
    if (!this.isCurrentActionSession(session)) {
      sheet.remove();
      return;
    }
    await sheet.present();
  }

  private placeHoldNow(
    hit: AspenSearchHit,
    recordId: string,
    pickupBranch: string,
    session: ActiveProfileSession,
    selectedFormatLabel?: string
  ): void {
    if (!this.isCurrentActionSession(session)) return;
    const key = (hit?.key ?? '').toString().trim();
    if (!key) return;
    if (this.rowActionBusyForKey(key)) return;

    this.rowActions.set(key, session);
    this.holds
      .placeHold(recordId, pickupBranch, null)
      .pipe(finalize(() => this.finishRowAction(key, session)))
      .subscribe({
        next: (res) => {
          if (!this.isCurrentActionSession(session)) return;
          if (res?.success !== true) {
            this.toast.presentToast(res?.message || 'Could not place hold.');
            return;
          }
          this.auth.adjustActiveProfileCounts({ holds: 1, holdsRequested: 1 });
          void this.holdSupport.cacheOptimisticPlacedHold(
            {
              groupedKey: hit.key,
              itemList: hit.itemList,
              rawItemList: (hit.raw as any)?.itemList,
              title: hit.title,
              author: hit.author,
              coverUrl: hit.coverUrl,
            },
            recordId,
            selectedFormatLabel
          );
          const title = (hit?.title ?? '').toString().trim() || 'this title';
          if (selectedFormatLabel) {
            void this.toast.presentHoldPlacedToast(
              `Hold placed: ${title} (${selectedFormatLabel})`,
              () => {
                void this.router.navigate(['/holds']);
              }
            );
            return;
          }
          void this.toast.presentHoldPlacedToast(
            `Hold placed: ${title}`,
            () => {
              void this.router.navigate(['/holds']);
            }
          );
        },
        error: () => {
          if (!this.isCurrentActionSession(session)) return;
          this.toast.presentToast('Could not place hold.');
        },
      });
  }

  private async holdTargetsWithStatusForHit(
    hit: AspenSearchHit
  ): Promise<HoldTargetOption[]> {
    if (!this.canPlaceHoldFromHit(hit)) return [];
    return this.holdSupport.holdTargetsWithStatus({
      groupedKey: hit.key,
      itemList: hit.itemList,
      rawItemList: (hit.raw as any)?.itemList,
      title: hit.title,
      author: hit.author,
      coverUrl: hit.coverUrl,
    });
  }

  private async pickHoldTarget(
    options: HoldTargetOption[],
    session: ActiveProfileSession
  ): Promise<HoldTargetOption | null> {
    let selected: HoldTargetOption | null = null;
    const sorted = [...options].sort((a, b) => {
      const aHeld = !!a.isOnHold;
      const bHeld = !!b.isOnHold;
      if (aHeld !== bHeld) return aHeld ? -1 : 1;
      return (a.label || '').localeCompare(b.label || '', undefined, {
        sensitivity: 'base',
      });
    });
    const sheet = await this.actionSheetController.create({
      header: 'Place hold on which format?',
      buttons: [
        ...sorted.map((opt): ActionSheetButton => {
          if (opt.isOnHold) {
            return {
              text: `${opt.formatLabel || opt.label} On hold`,
              cssClass: 'action-sheet-disabled-option',
              handler: () => false,
            };
          }
          return {
            text: opt.label,
            handler: () => {
              selected = opt;
            },
          };
        }),
        {
          text: 'Close',
          role: 'cancel',
        },
      ],
    });

    if (!this.isCurrentActionSession(session)) {
      sheet.remove();
      return null;
    }
    await sheet.present();
    await sheet.onDidDismiss();
    return selected;
  }

  private async hasCachedHoldForGroupedWork(
    hit: AspenSearchHit
  ): Promise<boolean> {
    return this.holdSupport.hasCachedHoldForGroupedKey(hit.key);
  }

  private isCurrentActionSession(session?: ActiveProfileSession): boolean {
    return (
      !this.destroyed && !!session && this.auth.isActiveProfileSession(session)
    );
  }

  private finishRowAction(key: string, session: ActiveProfileSession) {
    if (this.rowActions.get(key) === session) this.rowActions.delete(key);
  }

  private rowActionBusyForKey(key: string): boolean {
    return this.isCurrentActionSession(this.rowActions.get(key.trim()));
  }
}
