import { eventDate, eventEnd, eventHasEnded } from './event-time';

describe('Event time', () => {
  it('interprets provider wall times independently of the device zone', () => {
    const raw = '2027-07-14 14:30:00';
    expect(eventDate(raw)?.toISOString()).toBe('2027-07-14T18:30:00.000Z');
    expect(eventDate(raw, 'America/Chicago')?.toISOString()).toBe('2027-07-14T19:30:00.000Z');
    expect(eventDate(raw, 'Asia/Kolkata')?.toISOString()).toBe('2027-07-14T09:00:00.000Z');
    expect(eventDate(raw, 'invalid zone')?.getTime()).toBe(eventDate(raw)?.getTime());
    expect(eventDate('2027-02-30 13:00:00')).toBeNull();
    expect(eventDate('0000-00-00 00:00:00')).toBeNull();
  });

  it('preserves an explicit offset or UTC even when the event zone differs', () => {
    expect(eventDate('2027-01-12T15:30:00-08:00', 'America/Detroit')?.toISOString()).toBe(
      '2027-01-12T23:30:00.000Z'
    );
    expect(eventDate('2027-01-12T15:30Z')?.toISOString()).toBe('2027-01-12T15:30:00.000Z');
  });

  it('advances a nonexistent spring time and chooses the earlier fall overlap', () => {
    expect(eventDate('2027-03-14 02:30:00', 'America/Detroit')?.toISOString()).toBe(
      '2027-03-14T07:30:00.000Z'
    );
    expect(eventDate('2027-11-07 01:30:00', 'America/Detroit')?.toISOString()).toBe(
      '2027-11-07T05:30:00.000Z'
    );
    expect(eventDate('2027-11-07 02:30:00', 'America/Detroit')?.toISOString()).toBe(
      '2027-11-07T07:30:00.000Z'
    );
  });

  it('filters by the provider instant, including an inferred end when only start exists', () => {
    const event = { start_date: '2027-01-12 12:00:00', timezone: 'America/Los_Angeles' };
    expect(eventHasEnded(event, Date.parse('2027-01-12T21:59:59Z'))).toBeFalse();
    expect(eventHasEnded(event, Date.parse('2027-01-12T22:00:00Z'))).toBeTrue();
    expect(
      eventHasEnded(
        { ...event, end_date: '2027-01-12 13:00:00' },
        Date.parse('2027-01-12T21:00:00Z')
      )
    ).toBeTrue();
  });

  it('keeps all-day dates and uses an exclusive local midnight for filtering across DST', () => {
    const event = { start_date: '2027-03-14 00:00:00', allDay: true };
    const start = eventDate(event.start_date, 'America/Detroit', true)!;
    expect(start.toISOString()).toBe('2027-03-14T00:00:00.000Z');
    for (const end of [
      undefined,
      '2027-03-14 23:59:59',
      '2027-03-15 00:00:00',
      '2027-03-15T00:00:00Z',
    ]) {
      expect(eventEnd(start, end, 'America/Detroit', true).toISOString()).toBe(
        '2027-03-15T00:00:00.000Z'
      );
      expect(
        eventHasEnded({ ...event, end_date: end }, Date.parse('2027-03-15T03:59:59Z'))
      ).toBeFalse();
      expect(
        eventHasEnded({ ...event, end_date: end }, Date.parse('2027-03-15T04:00:00Z'))
      ).toBeTrue();
    }
  });
});
