import { TestBed } from '@angular/core/testing';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { Injector } from '@angular/core';
import { mailAuthInterceptor } from '../../features/mail-auth.interceptor';
import { MailAuthService } from './mail-auth.service';
import { legacySession } from './mail-http';

describe('Legacy browser session', () => {
  afterEach(() => legacySession(null));

  it('recreates the client from a public tab selector without storing a bearer', () => {
    TestBed.configureTestingModule({providers: [
      provideHttpClient(withInterceptors([mailAuthInterceptor])), provideHttpClientTesting(),
    ]});
    const http = TestBed.inject(HttpTestingController);
    TestBed.inject(MailAuthService).login('alice@example.test', 'synthetic').subscribe();
    http.expectOne('/sanctum/csrf-cookie').flush(null);
    const login = http.expectOne('/api/mail/auth/login');
    expect(login.request.headers.get('X-Mail-Client')).toBe('legacy-cookie');
    login.flush({session_id: '42'});
    expect(localStorage.getItem('mail_token')).toBeNull();
    const reloaded = Injector.create({parent: TestBed.inject(Injector), providers: [MailAuthService]});
    reloaded.get(MailAuthService).me().subscribe();
    const me = http.expectOne('/api/mail/auth/me');
    expect(me.request.headers.get('X-Mail-Session')).toBe('42');
    expect(me.request.headers.has('Authorization')).toBe(false);
    expect(me.request.withCredentials).toBe(true);
    me.flush({user: {name: 'Alice'}});
    http.verify();
  });
});
