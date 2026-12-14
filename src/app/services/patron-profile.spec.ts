import { TestBed, fakeAsync, flushMicrotasks } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Globals } from '../globals';
import { PatronService } from './patron.service';

describe('Patron profile validation', () => {
  it('distinguishes a rejected login from incomplete or temporary responses', fakeAsync(() => {
    TestBed.configureTestingModule({ providers: [
      provideHttpClient(withXhr()), provideHttpClientTesting(),
      { provide: Globals, useValue: { aspen_api_base: 'https://example.org/API' } },
    ] });
    const service = TestBed.inject(PatronService);
    const http = TestBed.inject(HttpTestingController);
    const next = jasmine.createSpy();
    const error = jasmine.createSpy();
    function read(result: unknown) {
      service.getPatronProfile('synthetic-reader', 'synthetic-password').subscribe({ next, error });
      flushMicrotasks();
      http.expectOne(req => req.params.get('method') === 'getPatronProfile').flush({ result });
      flushMicrotasks();
    }
    read({ success: true });
    read({ success: true, profile: {} });
    read({ success: false, message: 'Service unavailable' });
    expect(error).toHaveBeenCalledTimes(3);
    expect(next).not.toHaveBeenCalled();
    read({ success: false, message: 'Login unsuccessful' });
    expect(next).toHaveBeenCalledOnceWith(jasmine.objectContaining({ success: false }));
    http.verify();
  }));
});
