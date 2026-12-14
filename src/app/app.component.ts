import {
  Component,
  DestroyRef,
  NgZone,
  OnInit,
  inject,
  ChangeDetectionStrategy,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import {
  AnimationBuilder,
  IonicModule,
  createAnimation,
  iosTransitionAnimation,
  mdTransitionAnimation,
} from '@ionic/angular/lazy';
import {
  ActionSheetController,
  AlertController,
  ModalController,
  NavController,
  Platform,
  PopoverController,
} from '@ionic/angular/lazy';
import { App } from '@capacitor/app';
import { Keyboard } from '@capacitor/keyboard';
import { SplashScreen } from '@capacitor/splash-screen';
import { fromEvent, merge, Observable, timer } from 'rxjs';
import { distinctUntilChanged, filter, take } from 'rxjs/operators';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';

import { Globals } from './globals';
import { AuthService } from './services/auth.service';
import { LoadingService } from './services/loading.service';
import { CacheWarmService } from './services/cache-warm.service';
import { AppConfigService } from './services/app-config.service';
import { DiscoveryLinkRouterService } from './services/discovery-link-router.service';
import { ServiceAlertService } from './services/service-alert.service';
import { AccountCacheCleanupService } from './services/account-cache-cleanup.service';
import { APP_PROFILE } from './app-profile';

@Component({
  standalone: true,
  selector: 'app-root',
  templateUrl: 'app.component.html',
  styleUrls: ['app.component.scss'],
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [CommonModule, RouterModule, IonicModule],
})
export class AppComponent implements OnInit {
  globals = inject(Globals);
  private platform = inject(Platform);
  private nav = inject(NavController);
  private destroyRef = inject(DestroyRef);
  private auth = inject(AuthService);
  private loading = inject(LoadingService);
  private cacheWarm = inject(CacheWarmService);
  private appConfig = inject(AppConfigService);
  private serviceAlerts = inject(ServiceAlertService);
  private accountCacheCleanup = inject(AccountCacheCleanupService);
  private router = inject(Router);
  private discoveryLinks = inject(DiscoveryLinkRouterService);
  private zone = inject(NgZone);
  private modalCtrl = inject(ModalController);
  private actionSheetCtrl = inject(ActionSheetController);
  private popoverCtrl = inject(PopoverController);
  private alertCtrl = inject(AlertController);

  readonly appPages: Array<{ title: string; url: string; icon: string }> = [
    { title: 'Home', url: '/home', icon: 'home' },
    { title: 'Account', url: '/account', icon: 'person-circle' },
    { title: 'Search', url: '/search', icon: 'search' },
    { title: 'Locations', url: '/locations', icon: 'compass' },
    { title: 'Events', url: '/events', icon: 'calendar' },
    ...(APP_PROFILE.newsletter.enabled
      ? [{ title: 'Newsletter', url: '/news', icon: 'megaphone' }]
      : []),
    ...(APP_PROFILE.features.featured
      ? [{ title: 'Featured Items', url: '/featured', icon: 'star' }]
      : []),
    ...(APP_PROFILE.features.webcams
      ? [{ title: 'Webcams', url: '/webcams', icon: 'videocam' }]
      : []),
    { title: 'About', url: '/about', icon: 'information-circle' },
  ];

  // Bind in templates: *ngIf="isLoading$ | async"
  isLoading$: Observable<boolean>;
  readonly menuRouterAnimation: AnimationBuilder = (baseEl, opts) => {
    if (opts?.direction === 'back') {
      return opts?.mode === 'ios'
        ? iosTransitionAnimation(baseEl, opts)
        : mdTransitionAnimation(baseEl, opts);
    }
    return createAnimation().duration(0);
  };
  private lastWarmedAccountId: string | null = null;
  private lastResumeWarmAt = 0;
  private readonly resumeWarmThrottleMs = 5 * 60 * 1000;
  private splashHidden = false;
  private readonly appBootStartedAt = Date.now();
  private incomingUrlInFlight = false;
  private queuedIncomingUrl: string | null = null;
  private lastObservedAccountId: string | null = null;

  constructor() {
    this.isLoading$ = this.loading.isLoading$();
    this.applyProfileTheme();
    // Ionic handles open menus and overlays first. Consume the event before
    // its default priority-0 navigation so the stack pops at most once.
    const back = this.platform.backButton.subscribeWithPriority(1, async () => {
      // A non-dismissible overlay does not install Ionic's dismissal handler.
      // Keep the route underneath it in place.
      if (await this.currentOverlay()) return;
      if (!(await this.nav.pop())) await this.globals.confirm_exit();
    });
    this.destroyRef.onDestroy(() => back.unsubscribe());

    this.platform.ready().then(async () => {
      try {
        const showing = SplashScreen.show({
          autoHide: false,
          showDuration: 0,
        }).catch(() => {});

        this.whenInitialNavigationReady();
        await showing;

        await this.safeBootStep('getDeviceInfo', () =>
          this.globals.getDeviceInfo()
        );
        await this.safeBootStep('initThemePreference', () =>
          this.globals.initThemePreference()
        );
        await this.safeBootStep('initLinkPreference', () =>
          this.globals.initLinkPreference()
        );
        await this.safeBootStep('initNetworkStatusTracking', async () => {
          this.globals.initNetworkStatusTracking();
        });

        await this.safeBootStep('registerAppStateChange', async () => {
          App.addListener('appStateChange', ({ isActive }) => {
            this.globals.appActive.set(isActive);
            if (!isActive) return;
            this.handleAppResume();
          });
        });

        await this.safeBootStep('registerAppUrlOpen', async () => {
          App.addListener('appUrlOpen', ({ url }) => {
            this.zone.run(() => {
              void this.handleIncomingUrl(url);
            });
          });
        });

        await this.safeBootStep('getLaunchUrl', async () => {
          const launch = await App.getLaunchUrl();
          const url = (launch?.url ?? '').toString().trim();
          if (!url) return;
          this.zone.run(() => {
            void this.handleIncomingUrl(url);
          });
        });

        for (const event of ['ionModalDidPresent', 'ionModalDidDismiss']) {
          fromEvent(document, event).subscribe(() => {
            void this.globals.refreshModalState();
          });
        }
      } catch (err) {
        console.error('[App] startup failed', err);
        this.hideLaunchSplash();
      }
    });
  }

  private applyProfileTheme(): void {
    const root = document.documentElement.style;
    this.applyColorTokens(root, '--app-primary', APP_PROFILE.primaryColor);
    this.applyColorTokens(
      root,
      '--app-primary-dark',
      APP_PROFILE.darkPrimaryColor
    );
  }

  private applyColorTokens(
    root: CSSStyleDeclaration,
    prefix: string,
    color: string
  ): void {
    const hex = color.trim();
    const match = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!match) return;

    const value = Number.parseInt(match[1], 16);
    const rgb = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
    const mix = (amount: number) =>
      `#${rgb
        .map((channel) =>
          Math.round(channel + (255 - channel) * amount)
            .toString(16)
            .padStart(2, '0')
        )
        .join('')}`;
    const shade = `#${rgb
      .map((channel) =>
        Math.round(channel * 0.9)
          .toString(16)
          .padStart(2, '0')
      )
      .join('')}`;
    const luminance = rgb
      .map((channel) => {
        const srgb = channel / 255;
        return srgb <= 0.04045
          ? srgb / 12.92
          : Math.pow((srgb + 0.055) / 1.055, 2.4);
      })
      .reduce(
        (sum, channel, index) =>
          sum + channel * [0.2126, 0.7152, 0.0722][index],
        0
      );
    const contrast = luminance > 0.179 ? '#000000' : '#ffffff';
    const contrastRgb = contrast === '#000000' ? '0, 0, 0' : '255, 255, 255';

    root.setProperty(prefix, hex);
    root.setProperty(`${prefix}-rgb`, rgb.join(', '));
    root.setProperty(`${prefix}-contrast`, contrast);
    root.setProperty(`${prefix}-contrast-rgb`, contrastRgb);
    root.setProperty(`${prefix}-shade`, shade);
    root.setProperty(`${prefix}-tint`, mix(0.1));
  }

  ngOnInit() {
    fromEvent(window, 'online').subscribe(() => {
      void this.appConfig.refresh();
    });
    fromEvent(document, 'visibilitychange').subscribe(() => {
      if (document.visibilityState === 'visible') void this.appConfig.refresh();
    });
    this.router.events
      .pipe(filter((e): e is NavigationStart => e instanceof NavigationStart))
      .subscribe(() => {
        this.releaseFocusedElement();
      });

    this.auth.restore().subscribe({
      next: (s) => {
        if (!s?.isLoggedIn || !s?.activeAccountId) return;
      },
      error: (err) => console.warn('[Auth] restore failed', err),
    });

    this.auth
      .authState()
      .pipe(
        distinctUntilChanged(
          (a, b) =>
            a.isLoggedIn === b.isLoggedIn &&
            a.activeAccountId === b.activeAccountId
        )
      )
      .subscribe((s) => {
        const nextAccountId = s?.isLoggedIn ? s?.activeAccountId ?? null : null;
        const previousAccountId = this.lastObservedAccountId;
        this.lastObservedAccountId = nextAccountId;

        if (previousAccountId && previousAccountId !== nextAccountId) {
          void this.serviceAlerts.clear();
          void this.accountCacheCleanup.clearForAccount(previousAccountId);
        }

        if (!s.isLoggedIn || !s.activeAccountId) {
          this.lastWarmedAccountId = null;
          void this.serviceAlerts.clear();
          return;
        }

        if (this.lastWarmedAccountId === s.activeAccountId) return;
        this.lastWarmedAccountId = s.activeAccountId;
        this.cacheWarm.warmForActiveAccount();
      });
  }

  private handleAppResume() {
    void this.appConfig.refresh();
    const snap = this.auth.snapshot();
    if (!snap.isLoggedIn || !snap.activeAccountId) return;

    const now = Date.now();
    if (now - this.lastResumeWarmAt < this.resumeWarmThrottleMs) return;
    this.lastResumeWarmAt = now;
    this.cacheWarm.warmForActiveAccount();
  }

  private whenInitialNavigationReady() {
    if (this.router.navigated) {
      this.hideLaunchSplash();
      return;
    }
    merge(
      this.router.events.pipe(filter((event) => event instanceof NavigationEnd)),
      timer(3500)
    ).pipe(take(1), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.hideLaunchSplash());
  }

  private hideLaunchSplash() {
    if (this.splashHidden) return;
    const minVisibleMs = 900;
    const elapsed = Date.now() - this.appBootStartedAt;
    const remaining = Math.max(0, minVisibleMs - elapsed);

    window.setTimeout(() => {
      if (this.splashHidden) return;
      this.splashHidden = true;
      SplashScreen.hide().catch(() => {});
    }, remaining);
  }

  private async handleIncomingUrl(rawUrl: string): Promise<void> {
    const target = (rawUrl ?? '').toString().trim();
    if (!target) return;

    if (this.incomingUrlInFlight) {
      this.queuedIncomingUrl = target;
      return;
    }

    this.incomingUrlInFlight = true;
    try {
      let nextUrl: string | null = target;
      while (nextUrl) {
        const currentUrl = nextUrl;
        nextUrl = null;
        this.queuedIncomingUrl = null;

        if (!this.discoveryLinks.isDiscoveryUrl(currentUrl)) {
          continue;
        }

        await this.dismissOpenOverlaysIfAny();
        await this.hideKeyboardIfOpen();
        await this.discoveryLinks.routeIfHandled(currentUrl, {
          openExternalWhenBrowserMode: true,
        });

        if (this.queuedIncomingUrl && this.queuedIncomingUrl !== currentUrl) {
          nextUrl = this.queuedIncomingUrl;
        }
      }
    } finally {
      this.incomingUrlInFlight = false;
      this.queuedIncomingUrl = null;
    }
  }

  private async currentOverlay() {
    const overlays = await Promise.all([
      this.modalCtrl.getTop(),
      this.actionSheetCtrl.getTop(),
      this.popoverCtrl.getTop(),
      this.alertCtrl.getTop(),
    ]);
    return overlays.find((overlay) => !!overlay);
  }

  private async dismissOpenOverlaysIfAny(): Promise<void> {
    try {
      for (let i = 0; i < 8; i += 1) {
        const topOverlay = await this.currentOverlay();
        if (!topOverlay) break;

        await topOverlay.dismiss();
      }
      await this.globals.refreshModalState();
    } catch {
      // Ignore modal-dismiss errors and continue deep-link routing.
    }
  }

  private async hideKeyboardIfOpen(): Promise<void> {
    try {
      await Keyboard.hide();
    } catch {
      // Keyboard may be unavailable on web/simulator; safe to ignore.
    }
  }

  private releaseFocusedElement(): void {
    const active = document.activeElement as HTMLElement | null;
    if (!active || typeof active.blur !== 'function') return;

    active.blur();
  }

  private async safeBootStep(
    label: string,
    fn: () => Promise<void> | void
  ): Promise<void> {
    try {
      await fn();
    } catch (err) {
      console.error(`[App] boot step failed: ${label}`, err);
    }
  }
}
