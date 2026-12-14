import { Component, inject, ChangeDetectionStrategy, OnDestroy } from '@angular/core';

import { IonicModule, ModalController } from '@ionic/angular/lazy';
import {
  concat,
  filter,
  take,
  concatMap,
  exhaustMap,
  finalize,
  of,
  Subject,
  takeUntil,
  takeWhile,
  timer,
} from 'rxjs';

import { Globals } from '../../globals';
import { ToastService } from '../../services/toast.service';
import { AuthService } from '../../services/auth.service';
import {
  HistoryService,
  type AspenReadingHistoryItem,
} from '../../services/history.service';
import { ItemDetailComponent } from '../../components/item-detail/item-detail.component';
import type { AspenSearchHit } from '../../services/search.service';
import { FormatFamilyService } from '../../services/format-family.service';

@Component({
  standalone: true,
  selector: 'app-checkout-history',
  templateUrl: './checkout-history.page.html',
  styleUrls: ['./checkout-history.page.scss'],
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [IonicModule],
})
export class CheckoutHistoryPage implements OnDestroy {
  globals = inject(Globals);
  private toast = inject(ToastService);
  private auth = inject(AuthService);
  private history = inject(HistoryService);
  private modalCtrl = inject(ModalController);
  private formatFamily = inject(FormatFamilyService);

  loading = false;
  loadingMore = false;
  historyMessage = '';
  private readonly viewLeft = new Subject<void>();

  items: AspenReadingHistoryItem[] = [];
  page = 1;
  totalPages = 1;
  pageSize = 20;
  sort = 'checkedOut';
  infiniteDisabled = true;

  ionViewWillEnter() {
    this.ionViewDidLeave();
    const session = this.auth.captureActiveProfileSession();
    if (!session) return;
    this.auth.authState().pipe(
      filter(() => !this.auth.isActiveProfileSession(session)),
      take(1),
      takeUntil(this.viewLeft)
    ).subscribe(() => this.ionViewDidLeave());
    this.refresh();
  }

  ngOnDestroy() {
    this.ionViewDidLeave();
  }

  ionViewDidLeave() {
    this.viewLeft.next();
    this.items = [];
    this.historyMessage = '';
    this.infiniteDisabled = true;
  }

  refresh(ev?: any) {
    if (this.loading) {
      ev?.target?.complete?.();
      return;
    }

    const snap = this.auth.snapshot();
    if (!snap.isLoggedIn || !snap.activeAccountId) {
      this.items = [];
      this.page = 1;
      this.totalPages = 1;
      this.infiniteDisabled = true;
      ev?.target?.complete?.();
      return;
    }

    this.loading = true;
    this.page = 1;
    this.totalPages = 1;
    this.infiniteDisabled = true;

    this.history
      .fetchReadingHistoryPage(this.page, this.pageSize, this.sort, '', true)
      .pipe(
        concatMap((res) => {
          if (res?.success !== false || !this.isLoginUnsuccessful(res.message) ||
              ['disabled', 'importing', 'pending'].includes(res.historyStatus ?? '')) {
            return of(res);
          }

          // Aspen occasionally responds with a transient "login unsuccessful"
          // on the first history request right after entering the page.
          // Retry once without the cached pass, but keep the page in loading
          // state until that retry finishes so we do not flash the empty state.
          return this.history.fetchReadingHistoryPage(
            this.page,
            this.pageSize,
            this.sort,
            '',
            false
          );
        }),
        concatMap((res) =>
          ['pending', 'importing'].includes(res.historyStatus || '')
            ? // Newer Aspen versions queue the initial import on a five-minute cron.
              concat(
                of(res),
                timer(5000, 5000).pipe(
                  exhaustMap(() =>
                    this.history.fetchReadingHistoryPage(
                      1,
                      this.pageSize,
                      this.sort,
                      '',
                      false
                    )
                  ),
                  takeWhile(
                    (status) =>
                      ['pending', 'importing'].includes(
                        status.historyStatus || ''
                      ),
                    true
                  ),
                  takeUntil(timer(600000))
                )
              )
            : of(res)
        ),
        takeUntil(this.viewLeft),
        finalize(() => {
          this.loading = false;
          ev?.target?.complete?.();
        })
      )
      .subscribe({
        next: (res) => {
          if (this.auth.snapshot().activeAccountId !== snap.activeAccountId)
            return;
          this.historyMessage =
            res.historyStatus && res.historyStatus !== 'ready'
              ? res.message || 'Checkout history is unavailable.'
              : '';
          if (!res?.success) {
            this.items = [];
            this.toast.presentToast(
              res?.message || 'Could not load checkout history.'
            );
            return;
          }

          this.page = Number(res.pageCurrent || 1);
          this.totalPages = Number(res.pageTotal || 1);
          this.items = this.normalizeHistoryItems(res.items ?? []);
          this.infiniteDisabled = !(this.page < this.totalPages);
        },
        error: () => {
          this.historyMessage =
            'Could not load checkout history. Pull to refresh and try again.';
          this.items = [];
          this.toast.presentToast('Could not load checkout history.');
        },
      });
  }

  loadMore(ev: any) {
    const accountId = this.auth.snapshot().activeAccountId;
    if (this.loadingMore || this.loading || this.infiniteDisabled) {
      ev?.target?.complete?.();
      return;
    }
    if (this.page >= this.totalPages) {
      this.infiniteDisabled = true;
      ev?.target?.complete?.();
      return;
    }

    this.loadingMore = true;
    const nextPage = this.page + 1;
    this.history
      .fetchReadingHistoryPage(nextPage, this.pageSize, this.sort, '', false)
      .pipe(
        takeUntil(this.viewLeft),
        finalize(() => {
          this.loadingMore = false;
          ev?.target?.complete?.();
        })
      )
      .subscribe({
        next: (res) => {
          if (this.auth.snapshot().activeAccountId !== accountId) return;
          if (res.historyStatus && res.historyStatus !== 'ready') {
            this.items = [];
            this.historyMessage =
              res.message || 'Checkout history is unavailable.';
            this.infiniteDisabled = true;
            return;
          }
          if (!res?.success) {
            this.toast.presentToast(
              res?.message || 'Could not load more history.'
            );
            return;
          }

          this.page = Number(res.pageCurrent || nextPage);
          this.totalPages = Number(res.pageTotal || this.totalPages);
          this.items = [
            ...this.items,
            ...this.normalizeHistoryItems(res.items ?? []),
          ];
          this.infiniteDisabled = !(this.page < this.totalPages);
        },
        error: () => this.toast.presentToast('Could not load more history.'),
      });
  }

  titleText(i: AspenReadingHistoryItem): string {
    const raw = (i?.title ?? '').toString().trim();
    return this.normalizeTitle(raw);
  }

  authorText(i: AspenReadingHistoryItem): string {
    return (i?.author ?? '').toString().trim();
  }

  mediaIconNameForHistoryItem(i: AspenReadingHistoryItem): string {
    return this.formatFamily.iconNameForItem({
      format: i?.format,
      itemList: i?.['itemList'],
    });
  }

  whenText(i: AspenReadingHistoryItem): string {
    const ts = this.pickUnixTimestamp(i);
    if (ts > 0) {
      const dt = new Date(ts * 1000);
      return `Last checkout: ${dt.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })}`;
    }

    const d = (i?.lastCheckout ?? i?.checkout ?? '').toString().trim();
    return d ? `Last checkout: ${d}` : '';
  }

  coverUrl(i: AspenReadingHistoryItem): string {
    const raw = (i?.coverUrl ?? i?.image ?? '').toString().trim();
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw)) return raw;
    if (raw.startsWith('//')) return `https:${raw}`;
    if (raw.startsWith('/'))
      return `${this.globals.aspen_discovery_base}${raw}`;
    return `${this.globals.aspen_discovery_base}/${raw}`;
  }

  async openItem(i: AspenReadingHistoryItem) {
    const key = (
      i?.groupedWorkId ??
      i?.['permanentId'] ??
      i?.['groupedWorkPermanentId'] ??
      i?.id ??
      ''
    )
      .toString()
      .trim();
    const recordId = (i?.recordId ?? '').toString().trim();

    if (key) {
      const hit: AspenSearchHit = {
        key,
        title: this.titleText(i),
        author: this.authorText(i) || undefined,
        coverUrl: this.coverUrl(i) || undefined,
        summary: undefined,
        language: undefined,
        format: i?.format,
        itemList: [],
        catalogUrl: `${
          this.globals.aspen_discovery_base
        }/GroupedWork/${encodeURIComponent(key)}`,
        raw: i,
      };

      const m = await this.modalCtrl.create({
        component: ItemDetailComponent,
        componentProps: { hit },
      });
      this.globals.modal_open = true;
      await m.present();
      return;
    }

    if (recordId) {
      await this.globals.open_page(
        `${this.globals.aspen_discovery_base}/Record/${encodeURIComponent(
          recordId
        )}`
      );
      return;
    }

    this.toast.presentToast('No record link available for this history item.');
  }

  trackByItem(_idx: number, i: AspenReadingHistoryItem): string {
    return (
      i?.groupedWorkId ??
      i?.['permanentId'] ??
      i?.['groupedWorkPermanentId'] ??
      i?.recordId ??
      i?.id ??
      `${_idx}`
    ).toString();
  }

  private isLoginUnsuccessful(message?: string): boolean {
    return /^login unsuccessful[.!]?$/i.test(message?.trim() ?? '');
  }

  private normalizeHistoryItems(
    items: AspenReadingHistoryItem[]
  ): AspenReadingHistoryItem[] {
    const normalized = (items ?? [])
      .filter((i) => !this.isCurrentlyCheckedOut(i))
      .map((i) => {
        const groupedWorkId = (
          i?.groupedWorkId ??
          i?.['permanentId'] ??
          i?.['groupedWorkPermanentId'] ??
          ''
        )
          .toString()
          .trim();
        return groupedWorkId ? { ...i, groupedWorkId } : i;
      });

    // Aspen can return duplicate transaction rows for the same work with
    // tiny title metadata differences; collapse those to one visible row.
    const seen = new Set<string>();
    const deduped: AspenReadingHistoryItem[] = [];
    for (const i of normalized) {
      const key = this.historyDedupeKey(i);
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(i);
    }

    return deduped;
  }

  private isCurrentlyCheckedOut(i: AspenReadingHistoryItem): boolean {
    const raw = (i as any)?.checkedOut;
    if (raw === true) return true;
    const s = (raw ?? '').toString().trim().toLowerCase();
    return s === 'true' || s === '1' || s === 'yes';
  }

  private pickUnixTimestamp(i: AspenReadingHistoryItem): number {
    const candidates = [
      (i as any)?.lastCheckoutTime,
      (i as any)?.checkoutTime,
      (i as any)?.lastCheckout,
      (i as any)?.checkout,
    ];

    for (const c of candidates) {
      const n = Number(c);
      if (!Number.isFinite(n) || n <= 0) continue;
      // Support both seconds (10-digit) and milliseconds (13-digit).
      if (n > 1_000_000_000_000) return Math.floor(n / 1000);
      return Math.floor(n);
    }

    return 0;
  }

  private normalizeTitle(rawTitle: string): string {
    const raw = (rawTitle ?? '').toString().trim();
    if (!raw) return 'Untitled';
    // Aspen titles are often MARC-ish: "Title : subtitle / responsibility".
    // Normalize with loose spacing so variants render consistently.
    const withoutResponsibility = raw.split(/\s*\/\s*/)[0]?.trim() ?? raw;
    const withoutSubtitle =
      withoutResponsibility.split(/\s*:\s*/)[0]?.trim() ??
      withoutResponsibility;
    return withoutSubtitle.replace(/[\s:\/]+$/, '').trim() || raw;
  }

  private historyDedupeKey(i: AspenReadingHistoryItem): string {
    const workId = (
      i?.groupedWorkId ??
      i?.['permanentId'] ??
      i?.['groupedWorkPermanentId'] ??
      ''
    )
      .toString()
      .trim();
    const title = this.normalizeTitle(
      (i?.title ?? '').toString()
    ).toLowerCase();
    const author = (i?.author ?? '').toString().trim().toLowerCase();
    const format = (i?.format ?? '').toString().trim().toLowerCase();
    const checkoutTs = this.pickUnixTimestampFromFields(
      (i as any)?.checkout,
      (i as any)?.lastCheckout
    );
    const checkinTs = this.pickUnixTimestampFromFields(
      (i as any)?.checkin,
      (i as any)?.lastCheckin
    );

    // Only collapse true duplicates from Aspen payload noise.
    // Distinct transactions on the same day should remain distinct rows.
    return [
      workId || 'no-work-id',
      title,
      author,
      format,
      `co:${checkoutTs}`,
      `ci:${checkinTs}`,
    ].join('|');
  }

  private pickUnixTimestampFromFields(...values: any[]): number {
    for (const c of values) {
      const n = Number(c);
      if (!Number.isFinite(n) || n <= 0) continue;
      if (n > 1_000_000_000_000) return Math.floor(n / 1000);
      return Math.floor(n);
    }
    return 0;
  }
}
