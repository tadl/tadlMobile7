import { ActionSheetController, NavController, Platform } from '@ionic/angular/lazy';
import { Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { AppComponent } from './app.component';
import { APP_TEST_PROVIDERS } from '../testing/app-test-providers';
import { APP_PROFILE } from './app-profile';

describe('AppComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: APP_TEST_PROVIDERS,
    }).compileComponents();
  });

  const controller = () => TestBed.runInInjectionContext(() => new AppComponent());

  it('attaches the menu to the app outlet before teardown', async () => {
    const fixture = TestBed.createComponent(AppComponent);
    const menu: HTMLIonMenuElement = fixture.nativeElement.querySelector('ion-menu');
    await customElements.whenDefined('ion-menu');
    await menu.componentOnReady();
    expect(menu.contentId).toBe('main-content');
    expect(fixture.nativeElement.querySelector('ion-router-outlet').id).toBe(menu.contentId);
  });

  it('should expose accessible light and dark primary color tokens', () => {
    controller();
    const style = document.documentElement.style;

    expect(style.getPropertyValue('--app-primary')).toBe(
      APP_PROFILE.primaryColor
    );
    expect(style.getPropertyValue('--app-primary-contrast')).toBe('#ffffff');
    expect(style.getPropertyValue('--app-primary-dark')).toBe(
      APP_PROFILE.darkPrimaryColor
    );
    expect(style.getPropertyValue('--app-primary-dark-contrast')).toBe(
      '#000000'
    );
  });

  it('should retain the TADL brand palette', () => {
    expect(APP_PROFILE.primaryColor).toBe('#49688E');
    expect(APP_PROFILE.darkPrimaryColor).toBe('#8DB6FF');
  });

  it('should have menu labels', () => {
    const app = controller();
    const labels = app.appPages.map((item) => item.title);
    expect(labels.slice(0, 5)).toEqual([
      'Home',
      'Account',
      'Search',
      'Locations',
      'Events',
    ]);
    expect(labels.includes('Newsletter')).toBe(APP_PROFILE.newsletter.enabled);
    expect(labels.includes('Featured Items')).toBe(
      APP_PROFILE.features.featured
    );
    expect(labels.includes('Webcams')).toBe(APP_PROFILE.features.webcams);
    expect(labels.at(-1)).toBe('About');
  });

  it('should have urls', () => {
    const app = controller();
    const urls = app.appPages.map((item) => item.url);
    expect(urls.slice(0, 5)).toEqual([
      '/home',
      '/account',
      '/search',
      '/locations',
      '/events',
    ]);
    expect(urls.includes('/news')).toBe(APP_PROFILE.newsletter.enabled);
    expect(urls.includes('/featured')).toBe(APP_PROFILE.features.featured);
    expect(urls.includes('/webcams')).toBe(APP_PROFILE.features.webcams);
    expect(urls.at(-1)).toBe('/about');
  });

  it('handles a completed first navigation without waiting for the splash timeout', () => {
    const app = controller();
    TestBed.inject(Router).navigated = true;
    const hide = jasmine.createSpy();
    app['hideLaunchSplash'] = hide;
    app['whenInitialNavigationReady']();
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it('consumes Back below overlays and above default routing, confirming exit only at the root', async () => {
    const pop = spyOn(TestBed.inject(NavController), 'pop');
    const registration = spyOn(TestBed.inject(Platform).backButton, 'subscribeWithPriority')
      .and.returnValue(new Subscription());
    const confirm = spyOn(controller().globals, 'confirm_exit');
    const [priority, handler] = registration.calls.mostRecent().args;
    expect(priority).toBeGreaterThan(0);
    expect(priority).toBeLessThan(99);
    const next = jasmine.createSpy();

    pop.and.resolveTo(true);
    await handler(next);
    expect(pop).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    pop.and.resolveTo(false);
    await handler(next);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
  });

  it('keeps navigation behind a non-dismissible action sheet in place', async () => {
    const top = document.createElement('ion-action-sheet');
    top.backdropDismiss = false;
    spyOn(TestBed.inject(ActionSheetController), 'getTop').and.resolveTo(top);
    const pop = spyOn(TestBed.inject(NavController), 'pop');
    const registration = spyOn(TestBed.inject(Platform).backButton, 'subscribeWithPriority')
      .and.returnValue(new Subscription());
    const confirm = spyOn(controller().globals, 'confirm_exit');
    const [, handler] = registration.calls.mostRecent().args;
    await handler(() => fail('Back must not reach the default route handler'));
    expect(pop).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });
});
