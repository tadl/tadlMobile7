import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';

import { APP_TEST_PROVIDERS } from '../../../testing/app-test-providers';
import { WebcamFeedItem, WebcamsService } from '../../services/webcams.service';
import { WebcamsPage } from './webcams.page';

describe('WebcamsPage', () => {
  let fixture: ComponentFixture<WebcamsPage>;
  let page: WebcamsPage;
  let updates: Subject<WebcamFeedItem[]>;
  let getWebcams: jasmine.Spy;

  beforeEach(async () => {
    updates = new Subject<WebcamFeedItem[]>();
    getWebcams = jasmine.createSpy().and.returnValue(updates);
    await TestBed.configureTestingModule({
      imports: [WebcamsPage],
      providers: [...APP_TEST_PROVIDERS, { provide: WebcamsService, useValue: { getWebcams } }],
    }).compileComponents();
    fixture = TestBed.createComponent(WebcamsPage);
    page = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('requests only once on entry and retains saved webcams with a warning when offline', () => {
    page.ionViewWillEnter();
    page.refresh();
    expect(getWebcams).toHaveBeenCalledTimes(1);
    updates.next([
      {
        title: 'Saved Camera',
        youtube_url: 'https://example.org/live',
        embed_url: 'https://example.org/embed',
      },
    ]);
    updates.error(new Error('offline'));
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Saved Camera');
    expect(fixture.nativeElement.textContent).toContain('Showing saved webcams');
    expect(fixture.nativeElement.textContent).not.toContain('No webcams');
    expect(page.loading).toBeFalse();
  });

  it('replaces saved rows on an authoritative empty response', () => {
    page.ionViewWillEnter();
    updates.next([
      {
        title: 'Saved Camera',
        youtube_url: 'https://example.org/live',
        embed_url: 'https://example.org/embed',
      },
    ]);
    updates.next([]);
    updates.complete();
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No webcams');
    expect(page.webcams).toEqual([]);
  });

  it('releases pending requests and refresh controls on destroy', () => {
    const complete = jasmine.createSpy();
    page.refresh(new CustomEvent('ionRefresh', { detail: { complete } }));
    fixture.destroy();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(updates.observed).toBeFalse();
  });
});
