import { ComponentFixture, TestBed, waitForAsync } from '@angular/core/testing';

import { Capacitor } from '@capacitor/core';
import { EventDetailComponent } from './event-detail.component';
import { APP_TEST_PROVIDERS } from '../../../../testing/app-test-providers';

describe('EventDetailComponent', () => {
  let component: EventDetailComponent;
  let fixture: ComponentFixture<EventDetailComponent>;

  beforeEach(waitForAsync(() => {
    TestBed.configureTestingModule({
      imports: [EventDetailComponent],
      providers: APP_TEST_PROVIDERS,
    }).compileComponents();

    fixture = TestBed.createComponent(EventDetailComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  }));

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('cleans CMS markup before Angular performs final sanitization', () => {
    const warn = spyOn(console, 'warn');
    component.event = {
      description:
        '<div class="fusion-row" style="width: 100%"><h3 style="text-align:center">Book Club</h3><script>alert(1)</script><a href="javascript:alert(1)" onclick="alert(1)">Bad link</a><a href="tel:2312589411" style="color: green">Call us</a></div>',
    };

    const html = component.descriptionHtml;

    expect(html).toContain('<h3>Book Club</h3>');
    expect(html).toContain('href="tel:2312589411"');
    expect(html).not.toContain('class=');
    expect(html).not.toContain('style=');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('javascript:');
    expect(warn).not.toHaveBeenCalled();
  });

  it('removes unsupported emoji presentation from legal symbols', () => {
    component.event = {
      description: '<p>Positive Approach to Care™️ is a workshop.</p>',
    };

    const html = component.descriptionHtml;
    const renderedText = new DOMParser().parseFromString(html, 'text/html').body
      .textContent;

    expect(renderedText).toContain('Care™ is a workshop');
    expect(html).not.toContain('\uFE0F');
  });

  it('uses the Android insert editor directly and accepts cancellation without duplicating the event', async () => {
    spyOn(Capacitor, 'getPlatform').and.returnValue('android');
    const calendar = jasmine.createSpyObj<EventDetailComponent['calendar']>('Calendar',
      ['requestWriteOnlyCalendarAccess', 'createEventWithPrompt']);
    calendar.createEventWithPrompt.and.resolveTo({ id: null, ics: null });
    component['calendar'] = calendar;
    const toast = spyOn(component['toast'], 'presentToast');
    component.event = { title: 'Example event', start_date: '2027-01-12 12:30:00', timezone: 'America/Los_Angeles' };

    await component['openNativeCalendarPrompt']();

    expect(calendar.requestWriteOnlyCalendarAccess).not.toHaveBeenCalled();
    expect(calendar.createEventWithPrompt).toHaveBeenCalledOnceWith(jasmine.objectContaining({
      startDate: Date.parse('2027-01-12T20:30:00Z'), endDate: Date.parse('2027-01-12T22:30:00Z'),
    }));
    expect(toast).not.toHaveBeenCalled();
  });

  it('offers the file option if no Android calendar can handle the insert', async () => {
    spyOn(Capacitor, 'getPlatform').and.returnValue('android');
    const calendar = jasmine.createSpyObj<EventDetailComponent['calendar']>('Calendar',
      ['requestWriteOnlyCalendarAccess', 'createEventWithPrompt']);
    calendar.createEventWithPrompt.and.rejectWith(new Error('No handler'));
    component['calendar'] = calendar;
    const toast = spyOn(component['toast'], 'presentToast');
    component.event = { start_date: '2027-07-04 10:00:00' };

    await component['openNativeCalendarPrompt']();
    expect(toast).toHaveBeenCalledWith(jasmine.stringMatching(/\.ics/));
  });

  it('exports a single all-day date, including on a daylight saving transition', async () => {
    component.event = {
      title: 'Test', allDay: true, start_date: '2027-03-14 00:00:00', end_date: '2027-03-14 23:59:59',
      url: 'javascript:alert(1)',
    };
    const open = spyOn(component['globals'], 'open_external_page').and.resolveTo();
    await component['openGoogleCalendar']();
    expect(new URL(open.calls.mostRecent().args[0]).searchParams.get('dates')).toBe('20270314/20270315');
    expect(component.externalUrl).toBeNull();

    const fileUrl = spyOn(URL, 'createObjectURL').and.returnValue('blob:synthetic');
    spyOn(HTMLAnchorElement.prototype, 'click');
    await component['shareCalendarFile']();
    const file = fileUrl.calls.mostRecent().args[0] as File;
    const text = await file.text();
    expect(text).toContain('DTSTART;VALUE=DATE:20270314');
    expect(text).toContain('DTEND;VALUE=DATE:20270315');
    expect(text).not.toContain('javascript:');
  });

  it('strips untrusted launcher schemes while retaining web and contact links', () => {
    component.event = { description: '<a href="intent://target">Bad link</a><a href="/events">Events</a><a href="mailto:test@example.org">Email</a>' };
    expect(component.descriptionHtml).not.toContain('intent:');
    expect(component.descriptionHtml).toContain('href="/events"');
    expect(component.descriptionHtml).toContain('href="mailto:test@example.org"');
  });
});
