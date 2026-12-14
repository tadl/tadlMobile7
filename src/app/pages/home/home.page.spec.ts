import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { DomSanitizer } from '@angular/platform-browser';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { APP_PROFILE } from '../../app-profile';
import { HomePage } from './home.page';
import { APP_TEST_PROVIDERS } from '../../../testing/app-test-providers';
import { Subject } from 'rxjs';
import { LocationsService, type AppLocation } from '../../services/locations.service';

describe('HomePage', () => {
  let component: HomePage;
  let fixture: ComponentFixture<HomePage>;
  let requests: Subject<AppLocation[]>[];

  beforeEach(async () => {
    requests = [];
    const locations = jasmine.createSpyObj<LocationsService>('LocationsService', ['getLocations']);
    locations.getLocations.and.callFake(() => {
      const updates = new Subject<AppLocation[]>();
      requests.push(updates);
      return updates;
    });
    await TestBed.configureTestingModule({
      imports: [HomePage],
      providers: [
        ...APP_TEST_PROVIDERS,
        provideHttpClientTesting(),
        { provide: LocationsService, useValue: locations },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(HomePage);
    component = fixture.componentInstance;
    spyOn(component.globals, 'easternDateString').and.returnValue('2026-11-17');
    spyOn(component.globals, 'easternDateStringPlusDays').and.returnValue('2026-11-18');
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('retains a saved closure notice when the locations refresh fails', () => {
    component.ionViewDidEnter();
    requests[0].next([closedLocation()]);
    const savedNotice = component.closureNotice;
    requests[0].error(new Error('Synthetic locations refresh failure'));

    expect(savedNotice?.message).toContain('Example Library is closed today.');
    expect(component.closureNotice).toEqual(savedNotice);
  });

  it('clears a saved notice after a successful response has no relevant closure', () => {
    component.ionViewDidEnter();
    requests[0].next([closedLocation()]);
    requests[0].next([{ ...closedLocation(), exceptions: [] }]);

    expect(component.closureNotice).toBeNull();
  });

  it('cancels an earlier entry refresh and ignores updates after destruction', () => {
    component.ionViewDidEnter();
    const earlier = requests[0];
    component.ionViewDidEnter();
    requests[1].next([closedLocation()]);
    const savedNotice = component.closureNotice;
    earlier.next([]);

    expect(earlier.observed).toBeFalse();
    expect(component.closureNotice).toEqual(savedNotice);
    fixture.destroy();
    requests[1].next([]);
    expect(requests[1].observed).toBeFalse();
    expect(component.closureNotice).toEqual(savedNotice);
  });

  describe('Home special', () => {
    const library = APP_PROFILE.locationsGroup;
    const url = 'https://feeds.tools.tadl.org/home_special.json?library=' + library;
    const button = { type: 'button', text: 'Read the letter', href: 'https://example.org/letter' };
    const card = (): HTMLElement | null => fixture.nativeElement.querySelector('.home-special-card');
    const http = () => TestBed.inject(HttpTestingController);

    function enter() {
      component.ionViewDidEnter();
      fixture.detectChanges();
      return http().expectOne(url);
    }

    afterEach(() => http().verify());

    it('waits for a completed Home entry before requesting any special', () => {
      // A cancelled swipe can fire just the optional WillEnter lifecycle hook.
      const page: HomePage & { ionViewWillEnter?: () => void } = component;
      page.ionViewWillEnter?.();
      fixture.detectChanges();
      http().expectNone(url);
      enter().flush({ library, blocks: [] });
    });

    it('renders text and links only between Welcome and Search and uses the in-app browser', () => {
      const open = spyOn(component.globals, 'open_page').and.resolveTo();
      const request = enter();
      expect(card()).toBeNull();
      request.flush({ library, blocks: [
        { type: 'heading', text: 'A winter message' },
        { type: 'text', text: 'Hello <strong>reader</strong>' },
        button,
        { type: 'image', alt: 'Read the report', src: 'https://example.invalid/art.png',
          href: 'https://example.org/report' },
      ] });
      fixture.detectChanges();
      const visible = card()!;
      const cards: HTMLElement[] = Array.from(fixture.nativeElement.querySelectorAll('ion-card'));
      expect(cards.indexOf(visible)).toBeGreaterThan(cards.indexOf(fixture.nativeElement.querySelector('.welcome-card')));
      expect(cards.indexOf(visible)).toBeLessThan(cards.indexOf(fixture.nativeElement.querySelector('.search-card')));
      expect(visible.querySelector('h2')?.textContent).toBe('A winter message');
      expect(visible.querySelector('p')?.textContent).toBe('Hello <strong>reader</strong>');
      expect(visible.querySelector('strong')).toBeNull();
      expect(visible.querySelector('img')?.alt).toBe('Read the report');
      visible.querySelector('ion-button')!.click();
      visible.querySelector('button')!.click();
      expect(open.calls.allArgs()).toEqual([[button.href], ['https://example.org/report']]);
    });

    it('tears down players on background or navigation and refreshes on resume', () => {
      const blocks = [
        { type: 'audio', src: 'https://example.invalid/audio.mp3', autoplay: true },
        { type: 'video', src: 'https://example.invalid/video.mp4', label: 'Director' },
      ];
      enter().flush({ library, blocks });
      fixture.detectChanges();
      const audio = card()!.querySelector('audio')!;
      const video = card()!.querySelector('video')!;
      for (const player of [audio, video]) {
        expect(player.controls).toBeTrue();
        expect(player.autoplay).toBeFalse();
        expect(player.preload).toBe('none');
      }
      expect(video.playsInline).toBeTrue();
      expect(video.getAttribute('aria-label')).toBe('Director');
      const pauseAudio = spyOn(audio, 'pause');
      const pauseVideo = spyOn(video, 'pause');
      component.globals.appActive.set(false);
      fixture.detectChanges();
      expect(pauseAudio).toHaveBeenCalled();
      expect(pauseVideo).toHaveBeenCalled();
      expect(card()).toBeNull();
      component.globals.appActive.set(true);
      fixture.detectChanges();
      http().expectOne(url).flush({ library, blocks: [button] });
      fixture.detectChanges();
      expect(card()?.textContent).toContain(button.text);
      component.ionViewWillLeave();
      fixture.detectChanges();
      expect(card()).toBeNull();
      component.globals.appActive.set(false);
      fixture.detectChanges();
      component.globals.appActive.set(true);
      fixture.detectChanges();
      http().expectNone(url);
    });

    it('stops playback immediately even when Ionic detaches the leaving page', () => {
      enter().flush({ library, blocks: [
        { type: 'audio', src: 'https://example.invalid/audio.mp3' },
      ] });
      fixture.detectChanges();
      const audio = card()!.querySelector('audio')!;
      const pause = spyOn(audio, 'pause');
      fixture.changeDetectorRef.detach();
      component.ionViewWillLeave();
      expect(pause).toHaveBeenCalled();
      expect(audio.isConnected).toBeFalse();
      expect(card()).toBeNull();
    });

    it('cancels a pending request and never restores old content after an empty or missing feed', () => {
      const pending = enter();
      component.ionViewWillLeave();
      expect(pending.cancelled).toBeTrue();
      for (const missing of [false, true]) {
        enter().flush({ library, blocks: [button] });
        fixture.detectChanges();
        expect(card()).toBeTruthy();
        component.ionViewWillLeave();
        fixture.detectChanges();
        const next = enter();
        expect(card()).toBeNull();
        if (missing) next.flush(null, { status: 404, statusText: 'Not Found' });
        else next.flush({ library, blocks: [] });
        fixture.detectChanges();
        expect(card()).toBeNull();
        component.ionViewWillLeave();
        fixture.detectChanges();
      }
    });

    it('frames only the TADLFeeds player and offers a fixed YouTube fallback', () => {
      const open = spyOn(component.globals, 'open_page').and.resolveTo();
      const sanitizer = TestBed.inject(DomSanitizer);
      const blank = sanitizer.bypassSecurityTrustResourceUrl('about:blank');
      const trust = spyOn(sanitizer, 'bypassSecurityTrustResourceUrl').and.returnValue(blank);
      const videoId = 'aBcdE_1-234';
      enter().flush({ library, blocks: [
        { type: 'youtube', videoId, label: 'Tour', src: 'https://example.invalid/' },
      ] });
      fixture.detectChanges();
      expect(trust).toHaveBeenCalledOnceWith(
        'https://feeds.tools.tadl.org/home_special/youtube/' + library + '/' + videoId
      );
      const frame = card()!.querySelector('iframe')!;
      expect(frame.title).toBe('Tour');
      expect(frame.allow).not.toContain('autoplay');
      expect(frame.sandbox.contains('allow-top-navigation')).toBeFalse();
      card()!.querySelector('ion-button')!.click();
      expect(open).toHaveBeenCalledOnceWith('https://www.youtube.com/watch?v=' + videoId);
      component.ionViewWillLeave();
      fixture.detectChanges();
      expect(frame.isConnected).toBeFalse();
    });
  });

  function closedLocation(): AppLocation {
    return {
      id: 901, shortname: 'example', fullname: 'Example Library', group: 'tadl',
      address: '1 Example Road', citystatezip: 'Example, MI 00000', phone: '555-0100',
      exceptions: [{ date: '2026-11-17', hours: 'Closed', reason: 'Synthetic holiday' }],
    };
  }
});
