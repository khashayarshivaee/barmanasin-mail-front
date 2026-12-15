import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideIonicAngular } from '@ionic/angular';
import { vi } from 'vitest';
import { MailBoundaryComponent } from './mail-boundary.component';
import { API, MailAccountStore, selectionKey } from './mail-account.store';
import { mailAuthInterceptor } from '../../features/mail-auth.interceptor';
import { MailRealtimeService } from '../../features/mail/services/mail-realtime.service';
import { By } from '@angular/platform-browser';
import { environment } from '../../../environments/environment';
import { HomePage, MAIL_VIEW_PROVIDERS } from '../../home/home.page';

const original = environment.mailV2;
describe('Connected mailbox view', () => {
  afterEach(() => {
    sessionStorage.removeItem(selectionKey);
    vi.restoreAllMocks();
    environment.mailV2 = original;
  });

  it('destroys the entire previous mailbox before validating the next account', async () => {
    environment.mailV2 = true;
    TestBed.overrideComponent(HomePage, { set: { providers: MAIL_VIEW_PROVIDERS } });
    TestBed.configureTestingModule({
      imports: [MailBoundaryComponent],
      providers: [provideIonicAngular(), provideRouter([]), provideHttpClient(withInterceptors([mailAuthInterceptor])), provideHttpClientTesting()],
    });
    const http = TestBed.inject(HttpTestingController);
    const store = TestBed.inject(MailAccountStore);
    vi.spyOn(store,'unread').mockResolvedValue();
    vi.spyOn(MailRealtimeService.prototype,'connect').mockImplementation(() => {});
    const disconnected = vi.spyOn(MailRealtimeService.prototype,'disconnect');
    const accounts = ['Alice','Bob'].map((name, i) => ({
      connection_id: name, id:i+1, name, email: name+'@example.test', mailbox_address: name+'@example.test',
      avatar_url:null, show_welcome:false, mailbox_quota_mb:10,
    }));
    store.accounts.set(accounts);
    const fixture = TestBed.createComponent(MailBoundaryComponent);
    const shell = () => fixture.debugElement.query(By.directive(HomePage));
    for (const account of accounts) {
      const prefix = API + '/accounts/' + account.name;
      const selection = store.select(account.name);
      fixture.detectChanges();
      expect(shell()).toBeFalsy();
      expect(fixture.nativeElement.textContent).not.toContain('Alice');
      http.expectOne(prefix+'/auth/me').flush({user:account});
      expect(await selection).toBe(true);
      fixture.detectChanges();
      http.expectOne(prefix+'/auth/me').flush({user:account});
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain(account.mailbox_address);
      http.expectOne(prefix+'/folder-stats').flush({folders:{}});
      http.expectOne(prefix+'/inbox').flush({messages:[],meta:{total:0},mailbox:{address:account.email}});
      const home = shell().componentInstance as HomePage;
      expect(home.activeFolder()).toBe('inbox');
      expect(home.isComposeOpen()).toBe(false);
      home.openCompose();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('app-mail-compose')).toBeTruthy();
      fixture.nativeElement.querySelector('.account-button').click();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelectorAll('.roster-row').length).toBe(2);
      expect(fixture.nativeElement.querySelector('[aria-current=true]').textContent).toContain(account.name);
    }
    expect(disconnected).toHaveBeenCalled();
    fixture.destroy();
    http.verify({ignoreCancelled:true});
  });
});
