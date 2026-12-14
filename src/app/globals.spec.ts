import { Capacitor } from '@capacitor/core';
import { TestBed } from '@angular/core/testing';
import { AlertController, MenuController, ModalController, Platform } from '@ionic/angular/lazy';

import { Globals } from './globals';

describe('Globals modal navigation', () => {
  let globals: Globals;
  let modals: jasmine.SpyObj<ModalController>;
  let alerts: jasmine.SpyObj<AlertController>;

  beforeEach(() => {
    modals = jasmine.createSpyObj<ModalController>('ModalController', ['getTop']);
    alerts = jasmine.createSpyObj<AlertController>('AlertController', ['create']);
    TestBed.configureTestingModule({ providers: [
      { provide: ModalController, useValue: modals },
      { provide: AlertController, useValue: alerts },
      { provide: MenuController, useValue: {} },
      { provide: Platform, useValue: {} },
    ] });
    globals = TestBed.inject(Globals);
  });

  it('dismisses the actual top modal even when a nested close cleared the legacy flag', async () => {
    const parent = document.createElement('ion-modal');
    const child = jasmine.createSpyObj<HTMLIonModalElement>('ChildModal', ['dismiss']);
    const dismissed = child.dismiss.and.resolveTo(true);
    modals.getTop.and.returnValues(Promise.resolve(child), Promise.resolve(parent));
    globals.modal_open = false;
    await globals.confirm_exit();
    expect(dismissed).toHaveBeenCalledOnceWith('Wrapped up!');
    expect(globals.modal_open).toBeTrue();
    expect(alerts.create).not.toHaveBeenCalled();
  });

  it('keeps back navigation inside a modal that refuses dismissal', async () => {
    const modal = jasmine.createSpyObj<HTMLIonModalElement>('Modal', ['dismiss']);
    modal.dismiss.and.resolveTo(false);
    modals.getTop.and.resolveTo(modal);
    const history = spyOn(window.history, 'back');
    await globals.go_back();
    expect(history).not.toHaveBeenCalled();
    expect(globals.modal_open).toBeTrue();
  });

  it('navigates back normally when no modal exists despite a stale flag', async () => {
    modals.getTop.and.resolveTo(undefined);
    globals.modal_open = true;
    const history = spyOn(window.history, 'back');
    await globals.go_back();
    expect(history).toHaveBeenCalledTimes(1);
    expect(globals.modal_open).toBeFalse();
  });

  it('uses a web fallback when launching an external app returns completed false', async () => {
    spyOn(Capacitor, 'isNativePlatform').and.returnValue(true);
    const openUrl = jasmine.createSpy().and.resolveTo({ completed: false });
    const open = jasmine.createSpy().and.resolveTo();
    globals['launcher'] = { openUrl };
    globals['browser'] = { open };

    await globals.open_external_page('https://example.org/item');
    expect(openUrl).toHaveBeenCalledOnceWith({ url: 'https://example.org/item' });
    expect(open).toHaveBeenCalledOnceWith({ url: 'https://example.org/item' });
    openUrl.and.resolveTo({ completed: true });
    await globals.open_external_page('https://example.org/item');
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('uses a trusted web map fallback when an app is unavailable', async () => {
    spyOn(Capacitor, 'isNativePlatform').and.returnValue(true);
    const openUrl = jasmine.createSpy().and.rejectWith(new Error('No handler'));
    const open = jasmine.createSpy().and.resolveTo();
    globals['launcher'] = { openUrl };
    globals['browser'] = { open };

    await globals.open_external_page('maps://?daddr=library', 'https://maps.apple.com/?daddr=library');
    expect(openUrl).toHaveBeenCalledOnceWith({ url: 'maps://?daddr=library' });
    expect(open).toHaveBeenCalledOnceWith({ url: 'https://maps.apple.com/?daddr=library' });
  });

  it('never launches unsupported schemes or falls back to a browser for non-web links', async () => {
    spyOn(Capacitor, 'isNativePlatform').and.returnValue(true);
    const openUrl = jasmine.createSpy().and.resolveTo({ completed: false });
    const open = jasmine.createSpy().and.resolveTo();
    globals['launcher'] = { openUrl };
    globals['browser'] = { open };
    const alert = jasmine.createSpyObj<HTMLIonAlertElement>('Alert', ['present']);
    alerts.create.and.resolveTo(alert);

    for (const bad of ['intent://example', 'maps://?query=feed', 'javascript:alert(1)', 'file:///local']) {
      await globals.open_external_page(bad);
    }
    await globals.open_external_page('tel:5550100');
    expect(openUrl).toHaveBeenCalledOnceWith({ url: 'tel:5550100' });
    expect(open).not.toHaveBeenCalled();
    expect(alert.present).toHaveBeenCalledTimes(5);
  });

  it('reports a blocked web popup and detaches its opener before navigation', async () => {
    spyOn(Capacitor, 'isNativePlatform').and.returnValue(false);
    const alert = jasmine.createSpyObj<HTMLIonAlertElement>('Alert', ['present']);
    alerts.create.and.resolveTo(alert);
    const tab = { opener: window, location: { replace: jasmine.createSpy() } };
    spyOn(window, 'open').and.returnValues(null, tab as unknown as Window);
    await globals.open_page('https://example.org/directions');
    await globals.open_page('https://example.org/directions');
    expect(alert.present).toHaveBeenCalledTimes(1);
    expect(tab.opener).toBeNull();
    expect(tab.location.replace).toHaveBeenCalledOnceWith('https://example.org/directions');
  });
});
