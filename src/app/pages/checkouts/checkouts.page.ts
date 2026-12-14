import { Component, inject, ChangeDetectionStrategy } from '@angular/core';

import {
  IonicModule,
  ModalController,
  ActionSheetController,
} from '@ionic/angular/lazy';
import {
  EMPTY,
  catchError,
  concatMap,
  finalize,
  from,
  map,
  of,
  switchMap,
  Subscription,
  takeWhile,
  timer,
  toArray,
} from 'rxjs';

import { Globals } from '../../globals';
import { ToastService } from '../../services/toast.service';
import {
  AuthService,
  type ActiveProfileSession,
} from '../../services/auth.service';
import {
  CheckoutsService,
  checkoutKey,
  type AspenCheckout,
} from '../../services/checkouts.service';
import { ItemDetailComponent } from '../../components/item-detail/item-detail.component';
import { AspenSearchHit } from '../../services/search.service';
import { MelcatManageModalComponent } from '../../components/melcat-manage-modal/melcat-manage-modal.component';
import { FormatFamilyService } from '../../services/format-family.service';

@Component({
  standalone: true,
  selector: 'app-checkouts',
  templateUrl: './checkouts.page.html',
  styleUrls: ['./checkouts.page.scss'],
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [IonicModule],
})
export class CheckoutsPage {
  globals = inject(Globals);
  private toast = inject(ToastService);
  private auth = inject(AuthService);
  private checkouts = inject(CheckoutsService);
  private modalCtrl = inject(ModalController);
  private actionSheetCtrl = inject(ActionSheetController);
  private formatFamily = inject(FormatFamilyService);
  private refreshSubscription?: Subscription;
  private displayedSession: ActiveProfileSession | null = null;

  private static readonly BULK_ACTION_DELAY_MS = 450;
  loading = false;
  renewAllBusy = false;
  private renewingKeys = new Set<string>();
  readonly melcatPlaceholderImage = 'assets/images/melcat-logo-square.png';
  query = '';

  ilsCheckouts: AspenCheckout[] = [];

  ionViewWillEnter() {
    this.refresh();
  }

  ionViewDidLeave() {
    this.refreshSubscription?.unsubscribe();
  }

  refresh(ev?: any) {
    const snap = this.auth.snapshot();
    const session = this.auth.captureActiveProfileSession();
    if (!this.auth.isActiveProfileSession(this.displayedSession)) {
      this.refreshSubscription?.unsubscribe();
      this.displayedSession = session;
      this.renewAllBusy = false;
      this.ilsCheckouts = [];
      this.renewingKeys = new Set();
    }
    if (this.loading) {
      ev?.target?.complete?.();
      return;
    }

    if (!snap.isLoggedIn || !snap.activeAccountId) {
      this.ilsCheckouts = [];
      ev?.target?.complete?.();
      return;
    }

    this.loading = true;

    const checkouts$ = ev
      ? this.checkouts.fetchFreshActiveCheckouts(true)
      : this.checkouts.fetchActiveCheckouts();

    this.refreshSubscription = checkouts$
      .pipe(
        finalize(() => {
          this.loading = false;
          ev?.target?.complete?.();
        })
      )
      .subscribe({
        next: (list) => {
          if (!this.auth.isActiveProfileSession(session)) return;
          this.ilsCheckouts = this.sortCheckouts((list ?? []).slice());
          this.syncProfileCheckoutCount(this.ilsCheckouts.length);
        },
        error: () => {
          if (!this.auth.isActiveProfileSession(session)) return;
          this.toast.presentToast('Could not refresh checkouts.');
        },
      });
  }

  checkoutTitle(c: AspenCheckout): string {
    const raw = (c?.title ?? '').toString().trim();
    if (!raw) return 'Untitled';

    // Aspen checkout titles are often full MARC-style strings:
    // "Main title : subtitle / statement of responsibility".
    // For list display, keep the concise main title only.
    const withoutResponsibility = raw.split(/\s+\/\s+/)[0]?.trim() ?? raw;
    const withoutSubtitle =
      withoutResponsibility.split(/\s+:\s+/)[0]?.trim() ??
      withoutResponsibility;
    const cleaned = withoutSubtitle.replace(/[\s:\/]+$/, '').trim();

    return cleaned || raw || 'Untitled';
  }

  checkoutAuthor(c: AspenCheckout): string {
    return ((c?.author ?? '') as any)?.toString?.().trim?.() || '';
  }

  mediaIconNameForCheckout(c: AspenCheckout): string {
    return this.formatFamily.iconNameForItem({
      format: c?.format,
      itemList: c?.['itemList'],
    });
  }

  dueText(c: AspenCheckout): string {
    const due = Number(c?.dueDate ?? 0);
    if (!Number.isFinite(due) || due <= 0) return '';
    // dueDate is epoch seconds
    const dt = new Date(due * 1000);
    return dt.toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  }

  checkoutRenewInfoText(c: AspenCheckout): string {
    const used = Number(c?.renewCount);
    const max = Number(c?.maxRenewals);

    if (!Number.isFinite(max) || max < 0) return '';
    const left =
      Number.isFinite(used) && used >= 0 ? Math.max(0, max - used) : max;
    return `Renewals available: ${left}`;
  }

  checkoutCanRenew(c: AspenCheckout): boolean {
    return c?.canRenew === true || (c as any)?.canrenew === true;
  }

  setQuery(value: string | null | undefined) {
    this.query = (value ?? '').toString();
  }

  get filteredIlsCheckouts(): AspenCheckout[] {
    const query = this.normalizedQuery;
    if (!query) return this.ilsCheckouts;

    return (this.ilsCheckouts ?? []).filter((checkout) => {
      const haystack = `${this.checkoutTitle(checkout)} ${this.checkoutAuthor(
        checkout
      )}`.toLocaleLowerCase();
      return haystack.includes(query);
    });
  }

  get hasAnyVisibleData(): boolean {
    return this.filteredIlsCheckouts.length > 0;
  }

  get hasActiveQuery(): boolean {
    return this.normalizedQuery.length > 0;
  }

  private get normalizedQuery(): string {
    return this.query.trim().toLocaleLowerCase();
  }

  showMelcatPlaceholder(c: AspenCheckout): boolean {
    return !c?.coverUrl && this.isMelcatCheckout(c);
  }

  isRenewing(c: AspenCheckout): boolean {
    return this.renewingKeys.has(checkoutKey(c));
  }

  private renewableKeys(): Set<string> {
    return new Set(
      this.filteredIlsCheckouts
        .filter((checkout) => this.checkoutCanRenew(checkout))
        .map(checkoutKey)
        .filter(Boolean)
    );
  }

  get renewableCount(): number {
    return this.renewableKeys().size;
  }

  get hasRenewableCheckouts(): boolean {
    return this.renewableCount > 0;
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

  async openBulkActions(ev?: Event) {
    ev?.stopPropagation();
    ev?.preventDefault();

    const session = this.actionSession();
    if (!session) return;
    const buttons: any[] = [];

    if (this.hasRenewableCheckouts) {
      buttons.push({
        text: 'Renew all',
        handler: () => {
          if (this.auth.isActiveProfileSession(session))
            void this.confirmRenewAll();
        },
      });
    }

    buttons.push({
      text: 'Refresh',
      handler: () => this.refresh(),
    });
    buttons.push({
      text: 'Close',
      role: 'cancel',
    });

    const sheet = await this.actionSheetCtrl.create({
      header: 'Bulk actions',
      subHeader: `${this.ilsCheckouts.length} item${
        this.ilsCheckouts.length === 1 ? '' : 's'
      } checked out`,
      buttons,
    });

    await sheet.present();
  }

  async openCheckoutActions(c: AspenCheckout, ev?: Event) {
    ev?.stopPropagation();
    ev?.preventDefault();

    if (this.isMelcatCheckout(c)) {
      const sheet = await this.actionSheetCtrl.create({
        header: this.checkoutTitle(c),
        buttons: [
          {
            text: 'Manage checkout',
            handler: () => this.openMelcatManager('checkout', c),
          },
          { text: 'Close', role: 'cancel' },
        ],
      });
      await sheet.present();
      return;
    }

    const session = this.actionSession();
    if (!session) return;
    const canRenew = this.checkoutCanRenew(c);
    const sheet = await this.actionSheetCtrl.create({
      header: this.checkoutTitle(c),
      subHeader: canRenew ? undefined : 'This item cannot be renewed.',
      buttons: [
        ...(canRenew
          ? [
              {
                text: 'Renew',
                handler: () => {
                  if (this.auth.isActiveProfileSession(session))
                    this.renewSingle(c);
                },
              },
            ]
          : []),
        {
          text: 'View details',
          handler: () => {
            if (this.auth.isActiveProfileSession(session))
              void this.openCheckout(c);
          },
        },
        {
          text: 'Close',
          role: 'cancel',
        },
      ],
    });

    await sheet.present();
  }

  async confirmRenewAll() {
    const session = this.actionSession();
    if (!session || this.renewAllBusy || this.renewingKeys.size) return;
    const keys = this.renewableKeys();
    const count = keys.size;
    if (count <= 0) {
      this.toast.presentToast('No renewable checkouts right now.');
      return;
    }

    const sheet = await this.actionSheetCtrl.create({
      header: 'Renew all checkouts?',
      subHeader: `Try to renew ${count} item${
        count === 1 ? '' : 's'
      }. Items that cannot be renewed will be skipped.`,
      buttons: [
        {
          text: 'Renew all',
          handler: () => this.renewAll(keys, session),
        },
        { text: 'Close', role: 'cancel' },
      ],
    });
    await sheet.present();
  }

  private renewSingle(selected: AspenCheckout) {
    const session = this.actionSession();
    const key = checkoutKey(selected);
    const c = this.ilsCheckouts.find((row) => checkoutKey(row) === key);
    if (
      !session ||
      !key ||
      !c ||
      !this.checkoutCanRenew(c) ||
      this.renewAllBusy
    )
      return;
    const busy = this.renewingKeys;
    if (busy.has(key)) return;
    busy.add(key);
    this.checkouts
      .renewCheckout(c)
      .pipe(finalize(() => busy.delete(key)))
      .subscribe({
        next: (res) => {
          if (!this.auth.isActiveProfileSession(session)) return;
          if (!res?.success) {
            this.toast.presentToast(res?.message || 'Could not renew.');
            return;
          }
          this.refreshAfterRenewal(`Renewed: ${this.checkoutTitle(c)}`);
        },
        error: () => {
          if (!this.auth.isActiveProfileSession(session)) return;
          this.toast.presentToast('Could not renew.');
        },
      });
  }

  private renewAll(keys: Set<string>, session: ActiveProfileSession) {
    if (
      !this.auth.isActiveProfileSession(session) ||
      this.renewAllBusy ||
      this.renewingKeys.size
    )
      return;
    this.renewAllBusy = true;
    this.renewingKeys = keys;

    from(keys)
      .pipe(
        concatMap((key, idx) =>
          timer(idx === 0 ? 0 : CheckoutsPage.BULK_ACTION_DELAY_MS).pipe(
            switchMap(() => {
              if (!this.auth.isActiveProfileSession(session)) return of(null);
              // Recheck eligibility at each dispatch, using only confirmed IDs.
              const current = this.ilsCheckouts.find(
                (row) => checkoutKey(row) === key
              );
              return current && this.checkoutCanRenew(current)
                ? this.checkouts.renewCheckout(current)
                : EMPTY;
            }),
            map((res) => ({
              success: !!res?.success,
              rateLimited: false,
            })),
            catchError((err) =>
              of({
                success: false,
                rateLimited: err?.status === 429,
              })
            )
          )
        ),
        takeWhile(() => this.auth.isActiveProfileSession(session)),
        toArray(),
        finalize(() => {
          if (this.renewingKeys !== keys) return;
          this.renewAllBusy = false;
          this.renewingKeys = new Set();
        })
      )
      .subscribe({
        next: (results) => {
          if (!this.auth.isActiveProfileSession(session)) return;
          const ok = results.filter((r) => r.success).length;
          const failed = results.length - ok;
          const rateLimited = results.some((r) => r.rateLimited);
          if (!results.length) {
            this.toast.presentToast(
              'No selected checkouts are still renewable.'
            );
          } else if (rateLimited) {
            const message =
              'Aspen rate-limited the bulk renew request. Some items may not have updated yet.';
            if (ok > 0) this.refreshAfterRenewal(message);
            else this.toast.presentToast(message, 6000);
          } else if (failed === 0) {
            this.refreshAfterRenewal(
              `Renewed ${ok} item${ok === 1 ? '' : 's'}.`
            );
          } else if (ok === 0) {
            this.toast.presentToast('Could not renew any items.');
          } else {
            this.refreshAfterRenewal(
              `Renewed ${ok} item${ok === 1 ? '' : 's'}; ${failed} failed.`
            );
          }
        },
        error: () => {
          if (!this.auth.isActiveProfileSession(session)) return;
          this.toast.presentToast('Could not complete renew all.');
        },
      });
  }

  async openCheckout(c: AspenCheckout) {
    const session = this.actionSession();
    if (!session) return;
    if (this.isMelcatCheckout(c)) {
      await this.openMelcatManager('checkout', c);
      return;
    }

    const key = (c?.groupedWorkId ?? '').toString().trim();

    // We prefer groupedWorkId; if missing, still open a minimal hit (no WorkAPI key => item detail won't load work)
    const hit: AspenSearchHit = {
      key: key || '',
      title: this.checkoutTitle(c),
      author: this.checkoutAuthor(c) || undefined,
      coverUrl: c?.coverUrl,
      summary: undefined,
      language: undefined,
      format: c?.format,
      itemList: [],
      catalogUrl: key
        ? `${
            this.globals.aspen_discovery_base
          }/GroupedWork/${encodeURIComponent(key)}`
        : undefined,
      raw: c,
    };

    const m = await this.modalCtrl.create({
      component: ItemDetailComponent,
      componentProps: { hit, circulationSession: session },
    });

    if (!this.auth.isActiveProfileSession(session)) {
      m.remove();
      return;
    }
    this.globals.modal_open = true;

    m.onDidDismiss().then((res) => {
      if (!this.auth.isActiveProfileSession(session)) return;
      const data = res?.data;
      if (data?.refreshCheckouts) {
        const updatedCheckout = data?.checkout as
          | AspenCheckout
          | null
          | undefined;
        if (updatedCheckout) {
          this.applyCheckoutMutation(updatedCheckout);
        } else {
          this.ilsCheckouts = this.sortCheckouts([
            ...(this.ilsCheckouts ?? []),
          ]);
        }
        this.refreshAfterRenewal();
      }
    });

    await m.present();
  }

  trackByCheckout(_idx: number, c: AspenCheckout) {
    return (c as any)?.id ?? (c as any)?.itemId ?? (c as any)?.barcode ?? _idx;
  }

  get hasAnyData(): boolean {
    return (this.ilsCheckouts?.length ?? 0) > 0;
  }

  private isMelcatCheckout(c: AspenCheckout | null | undefined): boolean {
    const recordId = ((c as any)?.recordId ?? '').toString().trim();
    if (recordId) return false;

    const grouped = ((c as any)?.groupedWorkId ?? '').toString().trim();
    const cover = ((c as any)?.coverUrl ?? '').toString().trim();
    return !grouped && !cover;
  }

  private async openMelcatManager(
    type: 'hold' | 'checkout',
    checkout?: AspenCheckout
  ) {
    const title = checkout ? this.checkoutTitle(checkout) : '';
    const author = checkout ? this.checkoutAuthor(checkout) : '';
    const format = this.checkoutFormatSummary(checkout);

    const modal = await this.modalCtrl.create({
      component: MelcatManageModalComponent,
      componentProps: { type, title, author, format },
    });
    this.globals.modal_open = true;
    await modal.present();
  }

  private checkoutFormatSummary(checkout?: AspenCheckout): string {
    const raw = (checkout as any)?.format;
    if (Array.isArray(raw))
      return raw
        .map((x) => String(x).trim())
        .filter(Boolean)
        .join(', ');
    return (raw ?? '').toString().trim();
  }

  private sortCheckouts(list: AspenCheckout[]): AspenCheckout[] {
    return list.sort((a, b) => {
      const aOverdue = !!a?.overdue;
      const bOverdue = !!b?.overdue;
      if (aOverdue !== bOverdue) return aOverdue ? -1 : 1;

      const aDue = this.dueDateSortValue(a);
      const bDue = this.dueDateSortValue(b);
      if (aDue !== bDue) return aDue - bDue;

      return this.checkoutTitle(a).localeCompare(this.checkoutTitle(b));
    });
  }

  private applyCheckoutMutation(updatedCheckout: AspenCheckout): void {
    const updatedKey = checkoutKey(updatedCheckout);
    if (!updatedKey) {
      this.ilsCheckouts = this.sortCheckouts([...(this.ilsCheckouts ?? [])]);
      return;
    }

    let matched = false;
    this.ilsCheckouts = this.sortCheckouts(
      (this.ilsCheckouts ?? []).map((checkout) => {
        if (checkoutKey(checkout) !== updatedKey) return checkout;
        matched = true;
        return {
          ...(checkout as any),
          ...(updatedCheckout as any),
        } as AspenCheckout;
      })
    );

    if (!matched) {
      this.ilsCheckouts = this.sortCheckouts([
        updatedCheckout,
        ...(this.ilsCheckouts ?? []),
      ]);
    }
  }

  private dueDateSortValue(c: AspenCheckout): number {
    const due = Number(c?.dueDate ?? 0);
    if (!Number.isFinite(due) || due <= 0) return Number.MAX_SAFE_INTEGER;
    return due;
  }

  private refreshAfterRenewal(successMessage?: string): void {
    const session = this.auth.captureActiveProfileSession();
    if (!session) return;
    // A network request alone can still return Aspen's cached due dates.
    this.checkouts.fetchFreshActiveCheckouts(true).subscribe({
      next: (list) => {
        if (!this.auth.isActiveProfileSession(session)) return;
        this.ilsCheckouts = this.sortCheckouts((list ?? []).slice());
        this.syncProfileCheckoutCount(this.ilsCheckouts.length);
        if (successMessage) this.toast.presentToast(successMessage);
      },
      error: () => {
        if (!this.auth.isActiveProfileSession(session)) return;
        this.toast.presentToast(
          successMessage
            ? `${successMessage} Could not refresh due dates. Pull to refresh.`
            : 'Could not refresh checkouts.'
        );
      },
    });
  }

  private syncProfileCheckoutCount(totalCheckouts: number) {
    const target = Math.max(0, Number(totalCheckouts ?? 0) || 0);
    const snap = this.auth.snapshot();
    const profile: any = snap?.profile ?? {};
    const current = this.toCount(
      profile?.numCheckedOut ?? profile?.numCheckedOutIls ?? profile?.checkouts
    );
    this.auth.adjustActiveProfileCounts({ checkouts: target - current });
  }

  private toCount(value: any): number {
    const n = Number(value ?? 0);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }
}
