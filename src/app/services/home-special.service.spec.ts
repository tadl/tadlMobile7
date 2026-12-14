import { provideHttpClient, withXhr } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';

import { APP_PROFILE } from '../app-profile';
import { HomeSpecialBlock, HomeSpecialService } from './home-special.service';

describe('HomeSpecialService', () => {
  const library = APP_PROFILE.locationsGroup;
  const url = 'https://feeds.tools.tadl.org/home_special.json?library=' + library;
  const href = 'https://example.org/winter';
  const src = 'https://example.org/song.mp3';
  const heading = { type: 'heading', text: 'Winter reading' } as const;
  let service: HomeSpecialService;
  let http: HttpTestingController;
  let received: HomeSpecialBlock[][];

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withXhr()), provideHttpClientTesting()],
    });
    service = TestBed.inject(HomeSpecialService);
    http = TestBed.inject(HttpTestingController);
    received = [];
  });

  afterEach(() => http.verify());

  function request() {
    service.getSpecial().subscribe((blocks) => received.push(blocks));
    return http.expectOne({ method: 'GET', url });
  }

  it('gets only the public library feed and returns supported fields in order', () => {
    const blocks: HomeSpecialBlock[] = [
      heading,
      { type: 'text', text: 'Read with us' },
      { type: 'button', text: 'Learn more', href },
      { type: 'image', src: href + '.jpg', alt: 'Snow' },
      { type: 'image', src: href + '.jpg', alt: 'Open winter reading', href },
      { type: 'audio', src, label: 'Library song' },
      { type: 'video', src: href + '.mp4', poster: href + '.jpg', label: 'Welcome' },
      { type: 'video', src: href + '.mp4' },
    ];
    const req = request();
    expect(req.request.headers.get('x-skip-global-loading')).toBe('1');
    expect(req.request.withCredentials).toBeFalse();
    expect(req.request.headers.has('Authorization')).toBeFalse();
    req.flush({ library, blocks: blocks.map((block) => ({ ...block, autoplay: true, html: '<b>x</b>' })) });
    expect(received).toEqual([blocks]);
  });

  it('clears a prior success on empty, missing, or unavailable responses', () => {
    request().flush({ library, blocks: [heading] });
    request().flush({ library, blocks: [] });
    request().flush(null, { status: 204, statusText: 'No Content' });
    request().flush(null, { status: 404, statusText: 'Not Found' });
    request().error(new ProgressEvent('error'));
    expect(received).toEqual([[heading], [], [], [], []]);
  });

  it('accepts only an exact YouTube video ID and strips extra player options', () => {
    const videoId = 'aB1_cD2-eF3';
    const video = { type: 'youtube', videoId, label: 'Watch' } as const;
    request().flush({ library, blocks: [{ ...video, autoplay: true, src }] });
    expect(received.pop()).toEqual([video]);
    for (const invalid of [
      null, 123, videoId.slice(1), videoId + 'x', videoId + '\n',
      videoId + '?play=1', href + '/' + videoId, 'aB1.cD2-eF3',
    ]) {
      request().flush({ library, blocks: [{ ...video, videoId: invalid }] });
      expect(received.pop()).toEqual([]);
    }
  });

  it('cancels a stalled request and clears after five seconds', fakeAsync(() => {
    const req = request();
    tick(4999);
    expect(received).toEqual([]);
    tick(1);
    expect(req.cancelled).toBeTrue();
    expect(received).toEqual([[]]);
  }));

  it('rejects malformed, oversized, and mismatched feeds as a whole', () => {
    const invalid = [
      null, 'oops', [heading], { blocks: [heading] },
      { library: 'other', blocks: [heading] },
      { library, blocks: {} },
      { library, blocks: Array(9).fill(heading) },
      ...[
        null, {}, { type: 'html', text: 'Unsupported' },
        { type: 'text', text: '   ' },
        { type: 'heading', text: 'x'.repeat(8193) },
        { type: 'button', href },
        { type: 'image', src, alt: '' },
        { type: 'audio', src, label: 123 },
        { type: 'video', src, poster: null },
      ].map((block) => ({ library, blocks: [heading, block] })),
    ];
    for (const payload of invalid) request().flush(payload);
    expect(received).toEqual(invalid.map(() => []));
  });

  it('requires absolute credential-free HTTPS URLs throughout the special', () => {
    for (const badUrl of [
      'javascript:alert(1)', 'http://example.org', '//example.org', '/relative',
      'https:example.org', 'https:///example.org', 'https://example.org/a b',
      'https://example.org\\bad', 'https://example.org/a\nb', 'https://user@example.org',
      'https://user:pass@example.org', href + 'a'.repeat(2048),
    ]) {
      for (const block of [
        { type: 'button', text: 'Open', href: badUrl },
        { type: 'image', alt: 'Winter', src: badUrl },
        { type: 'image', alt: 'Winter', src, href: badUrl },
        { type: 'audio', src: badUrl },
        { type: 'video', src, poster: badUrl },
      ]) {
        request().flush({ library, blocks: [heading, block] });
        expect(received.pop()).withContext(badUrl + ' in ' + block.type).toEqual([]);
      }
    }
  });
});
