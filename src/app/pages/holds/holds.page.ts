import {
  Component,
  inject,
  ChangeDetectionStrategy,
  OnDestroy,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  IonicModule,
  ModalController,
  ActionSheetController,
  type ActionSheetButton,
} from '@ionic/angular/lazy';
import { finalize, Subscription, type Observable } from 'rxjs';

import { Globals, type AspenPickupLocationOption } from '../../globals';
import { ToastService } from '../../services/toast.service';
import {
  AuthService,
  type ActiveProfileSession,
} from '../../services/auth.service';
import {
  HoldsService,
  type AspenHold,
  type HoldTarget,
  type HoldAction,
  type HoldChange,
  holdId,
  applyHoldChange,
  pickupUpdate,
  canManageHold,
  holdDisplayState,
} from '../../services/holds.service';
import { ItemDetailComponent } from '../../components/item-detail/item-detail.component';
import { AspenSearchHit } from '../../services/search.service';
import { MelcatManageModalComponent } from '../../components/melcat-manage-modal/melcat-manage-modal.component';
import { FormatFamilyService } from '../../services/format-family.service';

@Component({
  standalone: true,
  selector: 'app-holds',
  templateUrl: './holds.page.html',
  styleUrls: ['./holds.page.scss'],
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [CommonModule, IonicModule],
})
export class HoldsPage implements OnDestroy {
  globals = inject(Globals);
  private toast = inject(ToastService);
  private auth = inject(AuthService);
  private holds = inject(HoldsService);
  private modal = inject(ModalController);
  private actionSheet = inject(ActionSheetController);
  private formatFamily = inject(FormatFamilyService);
  private refreshSubscription?: Subscription;
  private displayedSession: ActiveProfileSession | null = null;
  private holdOperations = new Subscription();

  loading = false;
  hydratedFromCache = false;
  private holdActionBusyKeys = new Set<number>();
  readonly melcatPlaceholderImage = 'assets/images/melcat-logo-square.png';
  query = '';

  // We’re only showing ILS holds here (per your direction)
  ilsReady: AspenHold[] = [];
  ilsNotReady: AspenHold[] = [];

  ngOnDestroy() {
    this.refreshSubscription?.unsubscribe();
    this.holdOperations.unsubscribe();
  }

  async ionViewWillEnter() {
    await this.loadCacheThenRefresh();
  }

  ionViewDidLeave() {
    this.refreshSubscription?.unsubscribe();
  }

  async loadCacheThenRefresh() {
    const snap = this.auth.snapshot();
    const session = this.auth.captureActiveProfileSession();
    this.prepareAccount(session);
    if (!snap.isLoggedIn || !snap.activeAccountId) {
      this.ilsReady = [];
      this.ilsNotReady = [];
      return;
    }

    try {
      const cached = await this.holds.getCachedHolds(snap.activeAccountId);
      if (!this.auth.isActiveProfileSession(session)) return;
      if (cached?.holds?.length) {
        this.hydratedFromCache = true;
        this.partitionIlsHolds(cached.holds);
      } else {
        this.hydratedFromCache = false;
      }
    } catch {
      if (!this.auth.isActiveProfileSession(session)) return;
      this.hydratedFromCache = false;
    }

    // 2) Refresh from network
    this.refresh();
  }

  refresh(ev?: any, opts?: { suppressErrorToast?: boolean; force?: boolean }) {
    const snap = this.auth.snapshot();
    const session = this.auth.captureActiveProfileSession();
    this.prepareAccount(session);
    if (this.loading) {
      ev?.target?.complete?.();
      return;
    }

    if (!snap.isLoggedIn || !snap.activeAccountId) {
      ev?.target?.complete?.();
      return;
    }

    this.loading = true;

    const holds$ =
      ev || opts?.force
        ? this.holds.fetchFreshActiveHolds(true)
        : this.holds.fetchActiveHolds();

    this.refreshSubscription = holds$
      .pipe(
        finalize(() => {
          this.loading = false;
          ev?.target?.complete?.();
        })
      )
      .subscribe({
        next: async (allHolds) => {
          if (!this.auth.isActiveProfileSession(session)) return;
          const ilsOnly = (allHolds ?? []).filter(
            (h) => h?.type === 'ils' || h?.source === 'ils'
          );
          this.partitionIlsHolds(ilsOnly);
          this.syncProfileHoldCountsFromList(ilsOnly);

          try {
            await this.holds.setCachedHolds(snap.activeAccountId!, ilsOnly);
          } catch {
            // ignore cache write failures
          }
        },
        error: () => {
          if (!this.auth.isActiveProfileSession(session)) return;
          if (!opts?.suppressErrorToast) {
            this.toast.presentToast('Could not refresh holds.');
          }
        },
      });
  }

  private prepareAccount(session: ActiveProfileSession | null) {
    if (this.auth.isActiveProfileSession(this.displayedSession)) return;
    this.refreshSubscription?.unsubscribe();
    this.holdOperations.unsubscribe();
    this.holdOperations = new Subscription();
    this.displayedSession = session;
    this.ilsReady = [];
    this.ilsNotReady = [];
    this.hydratedFromCache = false;
    this.holdActionBusyKeys.clear();
  }

  private partitionIlsHolds(holds: AspenHold[]) {
    const ready: AspenHold[] = [];
    const notReady: AspenHold[] = [];

    for (const h of holds ?? []) {
      if (holdDisplayState(h) === 'ready') ready.push(h);
      else notReady.push(h);
    }

    ready.sort((a, b) => {
      const byAvailable =
        this.holdAvailableSortValue(b) - this.holdAvailableSortValue(a);
      if (byAvailable !== 0) return byAvailable;
      return this.holdTitle(a).localeCompare(this.holdTitle(b), undefined, {
        sensitivity: 'base',
      });
    });

    notReady.sort((a, b) => {
      const aFrozen = holdDisplayState(a) === 'frozen';
      const bFrozen = holdDisplayState(b) === 'frozen';
      if (aFrozen !== bFrozen) return aFrozen ? 1 : -1;

      const byPlaced =
        this.holdPlacedSortValue(b) - this.holdPlacedSortValue(a);
      if (byPlaced !== 0) return byPlaced;

      const aPos = Number(a?.position ?? Number.MAX_SAFE_INTEGER);
      const bPos = Number(b?.position ?? Number.MAX_SAFE_INTEGER);
      if (aPos !== bPos) return aPos - bPos;

      return this.holdTitle(a).localeCompare(this.holdTitle(b), undefined, {
        sensitivity: 'base',
      });
    });

    this.ilsReady = ready;
    this.ilsNotReady = notReady;
  }

  setQuery(value: string | null | undefined) {
    this.query = (value ?? '').toString();
  }

  get filteredIlsReady(): AspenHold[] {
    return this.filterHolds(this.ilsReady);
  }

  get filteredIlsNotReady(): AspenHold[] {
    return this.filterHolds(this.ilsNotReady);
  }

  get hasAnyVisibleData(): boolean {
    return (
      this.filteredIlsReady.length > 0 || this.filteredIlsNotReady.length > 0
    );
  }

  get hasActiveQuery(): boolean {
    return this.normalizedQuery.length > 0;
  }

  private get normalizedQuery(): string {
    return this.query.trim().toLocaleLowerCase();
  }

  private filterHolds(holds: AspenHold[]): AspenHold[] {
    const query = this.normalizedQuery;
    if (!query) return holds;

    return (holds ?? []).filter((hold) => {
      const haystack = `${this.holdTitle(hold)} ${this.holdAuthor(
        hold
      )}`.toLocaleLowerCase();
      return haystack.includes(query);
    });
  }

  private holdPlacedSortValue(h: AspenHold): number {
    return Number((h as any)?.create ?? (h as any)?.createTime ?? 0);
  }

  private holdAvailableSortValue(h: AspenHold): number {
    return Number(
      (h as any)?.availableDate ??
        (h as any)?.availableTime ??
        (h as any)?.expirationDate ??
        (h as any)?.expire ??
        0
    );
  }

  holdTitle(h: AspenHold): string {
    const raw = (h?.title ?? '').toString().trim();
    if (!raw) return 'Untitled';
    return (
      raw
        .replace(/\s*\/+\s*$/, '')
        .replace(/\s+:\s+/g, ': ')
        .trim() || raw
    );
  }

  holdAuthor(h: AspenHold): string {
    const a = (h?.author ?? '').toString().trim();
    return a.replace(/\s+$/, '');
  }

  mediaIconNameForHold(h: AspenHold): string {
    return this.formatFamily.iconNameForItem({
      format: h?.['format'],
      itemList: h?.['itemList'],
    });
  }

  holdStatus(h: AspenHold): string {
    switch (holdDisplayState(h)) {
      case 'ready':
        return 'Ready for pickup';
      case 'frozen':
        return 'Frozen';
      default:
        return 'Pending';
    }
  }

  holdStatusClass(h: AspenHold): string {
    switch (holdDisplayState(h)) {
      case 'ready':
        return 'status-ready';
      case 'frozen':
        return 'status-suspended';
      default:
        return 'status-active';
    }
  }

  holdIsFrozen(h: AspenHold): boolean {
    return holdDisplayState(h) === 'frozen';
  }

  readyPickupDeadline(h: AspenHold): string {
    if (!this.holdIsReady(h)) return '';

    const raw = Number((h as any)?.expirationDate ?? (h as any)?.expire ?? 0);
    if (!Number.isFinite(raw) || raw <= 0) return '';

    const date = new Date(raw > 1e12 ? raw : raw * 1000);
    if (Number.isNaN(date.getTime())) return '';

    return `Pick up by ${this.formatDeadlineDate(date)}`;
  }

  showMelcatPlaceholder(h: AspenHold): boolean {
    return !h?.coverUrl && this.isMelcatHold(h);
  }

  private actionSession(): ActiveProfileSession | null {
    if (
      this.displayedSession &&
      !this.auth.isActiveProfileSession(this.displayedSession)
    ) {
      this.refresh();
      return null;
    }
    return this.auth.captureActiveProfileSession();
  }

  async openHold(h: AspenHold) {
    const session = this.actionSession();
    if (!session) return;
    if (this.isMelcatHold(h)) {
      await this.openMelcatManager('hold', h);
      return;
    }

    const key = (h?.groupedWorkId ?? '').toString().trim();
    if (!key) {
      this.toast.presentToast('This hold is missing a grouped work id.');
      return;
    }

    const hit: AspenSearchHit = {
      key,
      title: this.holdTitle(h),
      author: this.holdAuthor(h) || undefined,
      coverUrl: h?.coverUrl,
      summary: undefined,
      language: undefined,
      format: h?.['format'], // TS4111-safe
      itemList: [],
      catalogUrl: `${
        this.globals.aspen_discovery_base
      }/GroupedWork/${encodeURIComponent(key)}`,
      raw: h,
    };

    const m = await this.modal.create({
      component: ItemDetailComponent,
      componentProps: { hit, circulationSession: session },
    });

    if (!this.auth.isActiveProfileSession(session)) {
      m.remove();
      return;
    }
    this.globals.modal_open = true;
    m.onDidDismiss().then(({ data }) => {
      if (!this.auth.isActiveProfileSession(session) || !data?.refreshHolds)
        return;
      // Details may have been opened with just one row. Only apply explicit changes.
      const changes: HoldChange[] = data.holdChanges ?? [];
      if (changes.length) {
        const rows = changes.reduce(applyHoldChange, [
          ...this.ilsReady,
          ...this.ilsNotReady,
        ]);
        this.partitionIlsHolds(rows);
        void this.persistLocalHolds();
      }
      if (!changes.length || data.reloadHolds)
        this.refresh(undefined, { force: true });
    });

    await m.present();
  }

  async openHoldActions(h: AspenHold, ev?: Event) {
    ev?.stopPropagation();
    ev?.preventDefault();

    if (this.isHoldActionBusy(h)) return;

    if (this.isMelcatHold(h)) {
      const sheet = await this.actionSheet.create({
        header: this.holdTitle(h),
        buttons: [
          {
            text: 'Manage hold',
            handler: () => this.openMelcatManager('hold', h),
          },
          { text: 'Close', role: 'cancel' },
        ],
      });
      await sheet.present();
      return;
    }

    const session = this.actionSession();
    if (!session) return;
    const id = holdId(h);
    const buttons: ActionSheetButton[] = [];
    if (id) {
      const target = { session, id };
      const action = this.holdIsFrozen(h) ? 'thaw' : 'freeze';
      if (canManageHold(h, action)) {
        buttons.push({
          text: action === 'thaw' ? 'Thaw hold' : 'Freeze hold',
          handler: () => this.toggleHoldFrozen(target, action),
        });
      }
      if (canManageHold(h, 'pickup')) {
        buttons.push({
          text: 'Change pickup location',
          handler: () => this.changePickupLocation(target),
        });
      }
      if (canManageHold(h, 'cancel')) {
        buttons.push({
          text: 'Cancel Hold',
          role: 'destructive',
          handler: () => {
            // Wait for the first sheet to dismiss before presenting the next one.
            setTimeout(() => void this.confirmCancelHold(target), 0);
          },
        });
      }
    }
    buttons.push(
      {
        text: 'View details',
        handler: () => {
          if (!this.auth.isActiveProfileSession(session)) return;
          const current = id ? this.findHold(id) : h;
          if (current) void this.openHold(current);
        },
      },
      { text: 'Close', role: 'cancel' }
    );
    const sheet = await this.actionSheet.create({
      header: this.holdTitle(h),
      buttons,
    });
    if (this.auth.isActiveProfileSession(session)) await sheet.present();
  }

  private findHold(id: number): AspenHold | undefined {
    return (
      this.ilsReady.find((h) => holdId(h) === id) ??
      this.ilsNotReady.find((h) => holdId(h) === id)
    );
  }

  private resolveAction(
    target: HoldTarget,
    action: HoldAction
  ): AspenHold | null {
    if (
      !this.auth.isActiveProfileSession(target.session) ||
      this.holdOperations.closed ||
      this.holdActionBusyKeys.has(target.id)
    )
      return null;
    const hold = this.findHold(target.id);
    if (hold && canManageHold(hold, action)) return hold;
    this.toast.presentToast(
      'This hold has changed. Please check its current status.'
    );
    this.refresh(undefined, { force: true });
    return null;
  }

  private runHoldAction<T>(
    target: HoldTarget,
    request: Observable<T>,
    failure: string,
    next: (value: T) => void
  ) {
    const { id, session } = target;
    this.holdActionBusyKeys.add(id);
    this.holdOperations.add(
      request
        .pipe(finalize(() => this.holdActionBusyKeys.delete(id)))
        .subscribe({
          next: (value) => {
            if (this.auth.isActiveProfileSession(session)) next(value);
          },
          error: () => {
            if (this.auth.isActiveProfileSession(session))
              this.toast.presentToast(failure);
          },
        })
    );
  }

  private applyChange(change: HoldChange) {
    this.partitionIlsHolds(
      applyHoldChange([...this.ilsReady, ...this.ilsNotReady], change)
    );
    void this.persistLocalHolds();
  }

  private toggleHoldFrozen(target: HoldTarget, action: 'freeze' | 'thaw') {
    const hold = this.resolveAction(target, action);
    if (!hold) return;
    const frozen = action === 'freeze';
    const failure = `Could not ${action} hold.`;
    this.runHoldAction(
      target,
      this.holds.setHoldFrozen(hold, frozen),
      failure,
      (update) => {
        if (!update) {
          this.toast.presentToast(failure);
          return;
        }
        this.applyChange({ id: target.id, update });
        this.toast.presentToast(
          `Hold ${frozen ? 'frozen' : 'thawed'}: ${this.holdTitle(hold)}`
        );
      }
    );
  }

  private async changePickupLocation(target: HoldTarget) {
    const hold = this.resolveAction(target, 'pickup');
    if (!hold) return;
    const currentName = hold.pickupLocationName ?? hold['currentPickupName'];
    const buttons: ActionSheetButton[] = this.globals.pickupLocations.map(
      (loc) => ({
        text:
          loc.code === hold['currentPickupId']
            ? `${loc.name} (Current)`
            : loc.name,
        handler: () => this.changePickupLocationNow(target, loc),
      })
    );
    buttons.push({ text: 'Close', role: 'cancel' });
    const sheet = await this.actionSheet.create({
      header: 'Choose pickup location',
      subHeader: currentName ? `Currently: ${currentName}` : undefined,
      buttons,
    });
    if (this.auth.isActiveProfileSession(target.session)) await sheet.present();
  }

  private changePickupLocationNow(
    target: HoldTarget,
    loc: AspenPickupLocationOption
  ) {
    const hold = this.resolveAction(target, 'pickup');
    if (!hold) return;
    const failure = 'Could not change pickup location.';
    const location = this.globals.pickupAspenNewLocation(loc);
    this.runHoldAction(
      target,
      this.holds.changeHoldPickUpLocation(target.id, location, null),
      failure,
      (res) => {
        if (!res.success) {
          this.toast.presentToast(res.message || failure);
          return;
        }
        this.applyChange({ id: target.id, update: pickupUpdate(loc) });
        this.toast.presentToast(
          `Pickup location updated for ${this.holdTitle(hold)}: ${loc.name}`
        );
      }
    );
  }

  private cancelHoldNow(target: HoldTarget) {
    const hold = this.resolveAction(target, 'cancel');
    if (!hold) return;
    const failure = 'Could not cancel hold.';
    this.runHoldAction(target, this.holds.cancelHold(hold), failure, (res) => {
      if (!res.success) {
        this.toast.presentToast(res.message || failure);
        return;
      }
      const wasReady = this.holdIsReady(hold);
      this.applyChange({ id: target.id, update: null });
      this.auth.adjustActiveProfileCounts({
        holds: -1,
        holdsReady: wasReady ? -1 : 0,
        holdsRequested: wasReady ? 0 : -1,
      });
      this.toast.presentToast(`Hold cancelled: ${this.holdTitle(hold)}`);
    });
  }

  private async confirmCancelHold(target: HoldTarget) {
    const hold = this.resolveAction(target, 'cancel');
    if (!hold) return;
    const sheet = await this.actionSheet.create({
      header: 'Cancel hold?',
      subHeader: this.holdTitle(hold),
      buttons: [
        {
          text: 'Cancel Hold',
          role: 'destructive',
          handler: () => this.cancelHoldNow(target),
        },
        { text: 'Keep Hold', role: 'cancel' },
      ],
    });
    if (this.auth.isActiveProfileSession(target.session)) await sheet.present();
  }

  isHoldActionBusy(h: AspenHold): boolean {
    const id = holdId(h);
    return !!id && this.holdActionBusyKeys.has(id);
  }

  trackByHold(_idx: number, h: AspenHold) {
    return holdId(h) ?? h.recordId ?? h.groupedWorkId ?? _idx;
  }

  get hasAnyData(): boolean {
    return (
      (this.ilsReady?.length ?? 0) > 0 || (this.ilsNotReady?.length ?? 0) > 0
    );
  }

  private isMelcatHold(h: AspenHold | null | undefined): boolean {
    const recordId = ((h as any)?.recordId ?? '').toString().trim();
    if (recordId) return false;

    const grouped = ((h as any)?.groupedWorkId ?? '').toString().trim();
    const cover = ((h as any)?.coverUrl ?? '').toString().trim();
    return !grouped && !cover;
  }

  private async openMelcatManager(type: 'hold' | 'checkout', hold?: AspenHold) {
    const title = hold ? this.holdTitle(hold) : '';
    const author = hold ? this.holdAuthor(hold) : '';
    const format = this.holdFormatSummary(hold);

    const modal = await this.modal.create({
      component: MelcatManageModalComponent,
      componentProps: { type, title, author, format },
    });
    this.globals.modal_open = true;
    await modal.present();
  }

  private holdFormatSummary(hold?: AspenHold): string {
    const raw = (hold as any)?.format;
    if (Array.isArray(raw))
      return raw
        .map((x) => String(x).trim())
        .filter(Boolean)
        .join(', ');
    return (raw ?? '').toString().trim();
  }

  private async persistLocalHolds() {
    const snap = this.auth.snapshot();
    if (!snap.activeAccountId) return;
    await this.holds
      .setCachedHolds(snap.activeAccountId, [
        ...this.ilsReady,
        ...this.ilsNotReady,
      ])
      .catch(() => {});
  }

  private holdIsReady(h: AspenHold): boolean {
    return holdDisplayState(h) === 'ready';
  }

  private syncProfileHoldCountsFromList(holds: AspenHold[]) {
    const total = (holds ?? []).length;
    const ready = (holds ?? []).filter(
      (h) => holdDisplayState(h) === 'ready'
    ).length;
    const requested = Math.max(0, total - ready);

    const snap = this.auth.snapshot();
    const profile: any = snap?.profile ?? {};
    const currentTotal = this.toCount(
      profile?.numHolds ?? profile?.numHoldsIls ?? profile?.holds
    );
    const currentReady = this.toCount(
      profile?.numHoldsAvailable ??
        profile?.numHoldsAvailableIls ??
        profile?.holds_ready
    );
    const currentRequested = this.toCount(
      profile?.numHoldsRequested ?? profile?.numHoldsRequestedIls
    );

    this.auth.adjustActiveProfileCounts({
      holds: total - currentTotal,
      holdsReady: ready - currentReady,
      holdsRequested: requested - currentRequested,
    });
  }

  private toCount(value: any): number {
    const n = Number(value ?? 0);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }

  private formatDeadlineDate(date: Date): string {
    const month = new Intl.DateTimeFormat(undefined, { month: 'long' }).format(
      date
    );
    const day = date.getDate();
    return `${month} ${day}${this.ordinalSuffix(day)}`;
  }

  private ordinalSuffix(day: number): string {
    const mod100 = day % 100;
    if (mod100 >= 11 && mod100 <= 13) return 'th';
    switch (day % 10) {
      case 1:
        return 'st';
      case 2:
        return 'nd';
      case 3:
        return 'rd';
      default:
        return 'th';
    }
  }
}
