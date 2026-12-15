import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Injector } from '@angular/core';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { environment } from '../../../environments/environment';
import { API, MailAccountStore, selectionKey } from './mail-account.store';
import { scopedClient } from './mail-http';
import { mailAuthInterceptor } from '../../features/mail-auth.interceptor';
import { MailInboxService } from '../../features/mail/services/mail-inbox.service';
import { MailSendService } from '../../features/mail/services/mail-send.service';

const accounts = ['A','B'].map(connection_id => ({
  connection_id, name: connection_id, email: connection_id + '@example.test',
  mailbox_address: connection_id + '@example.test', avatar_url: null,
}));
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('Mail session isolation', () => {
  let store: MailAccountStore;
  let http: HttpTestingController;
  const original = environment.mailV2;
  const locks = Object.getOwnPropertyDescriptor(navigator, 'locks');
  const client = () => Injector.create({ parent: TestBed.inject(Injector), providers: [
    scopedClient, MailInboxService, MailSendService,
  ] });

  beforeEach(() => {
    environment.mailV2 = true;
    TestBed.configureTestingModule({providers: [
      provideRouter([]), provideHttpClient(withInterceptors([mailAuthInterceptor])), provideHttpClientTesting(),
    ]});
    store = TestBed.inject(MailAccountStore);
    store.accounts.set(accounts);
    http = TestBed.inject(HttpTestingController);
    vi.spyOn(store,'unread').mockResolvedValue();
    Object.defineProperty(navigator,'locks',{configurable:true,value:{request: (_name: string, run: () => void) => run()}});
  });

  afterEach(() => {
    http.verify({ignoreCancelled:true});
    environment.mailV2 = original;
    sessionStorage.removeItem(selectionKey);
    vi.restoreAllMocks();
    if (locks) Object.defineProperty(navigator, 'locks', locks);
    else Reflect.deleteProperty(navigator, 'locks');
  });

  async function select(id: string) {
    const target = store.select(id);
    const req = http.expectOne(API + '/accounts/' + id + '/auth/me');
    expect(req.request.withCredentials).toBe(true);
    expect(req.request.headers.has('Authorization')).toBe(false);
    req.flush({user: {name:id}});
    expect(await target).toBe(true);
  }

  it('ignores a stale identity response even on rapid A → B → A', async () => {
    await select('A');
    const old = store.scope();
    const pending = store.select('B');
    expect(store.scope()).toBeNull();
    expect(store.user()).toBeNull();
    await select('A');
    http.expectOne(API + '/accounts/B/auth/me').flush({user:{name:'B'}});
    expect(await pending).toBe(false);
    expect(store.current(old)).toBe(false);
    expect(store.user()?.name).toBe('A');
    expect(sessionStorage.getItem(selectionKey)).toBe('A');
  });

  it('cancels the old UID, rejects deferred subscriptions and keeps caches separate', async () => {
    await select('A');
    const a=client();
    const stale = a.get(HttpClient).get('/api/mail/messages/42');
    a.get(MailInboxService).getInbox().subscribe();
    http.expectOne(API + '/accounts/A/inbox').flush({messages:[{uid:'42',subject:'private A'}]});
    stale.subscribe();
    const old=http.expectOne(API + '/accounts/A/messages/42');
    await select('B');
    expect(old.cancelled).toBe(true);
    stale.subscribe();
    http.expectNone(API + '/accounts/B/messages/42');
    const b=client();
    b.get(MailInboxService).getInbox().subscribe(data => expect(data.messages[0].subject).toBe('private B'));
    http.expectOne(API + '/accounts/B/inbox').flush({messages:[{uid:'42',subject:'private B'}]});
    b.get(HttpClient).get('/api/mail/messages/42').subscribe();
    http.expectOne(API + '/accounts/B/messages/42').flush({});
  });

  it('keeps sending scoped, locks switching, and never retries a 503', async () => {
    await select('A');
    const key = crypto.randomUUID();
    client().get(MailSendService).send(new FormData(),key).subscribe({error:()=>{}});
    const send=http.expectOne(API + '/accounts/A/send');
    expect(send.request.headers.get('Idempotency-Key')).toBe(key);
    expect(await store.select('B')).toBe(false);
    send.flush({delivery:'uncertain',retry:false},{status:503,statusText:'Uncertain'});
    expect(store.busy()).toBe(false);
    http.expectNone(API + '/accounts/A/send');
  });

  it('distinguishes a missing message from membership loss without replaying writes', async () => {
    await select('A');
    client().get(HttpClient).delete('/api/mail/drafts/42').subscribe({error:()=>{}});
    http.expectOne(API + '/accounts/A/drafts/42').flush({}, {status:404,statusText:'Missing'});
    http.expectOne(API+'/session').flush({csrf:'csrf-1',accounts});
    await tick();
    expect(store.scope()?.id).toBe('A');
    const refresh=store.revalidate();
    http.expectOne(API+'/session').flush({csrf:'csrf-2',accounts:accounts.slice(1)});
    await refresh;
    expect(store.scope()).toBeNull();
    expect(sessionStorage.getItem(selectionKey)).toBeNull();
    expect(store.user()).toBeNull();
  });

  it('refreshes CSRF before and after a rotation and stores no credentials', async () => {
    await select('A');
    const mutation=store.mutate('add',{email:'test@example.test',password:'synthetic'});
    http.expectOne(API+'/session').flush({csrf:'before',accounts:accounts.slice(0,1)});
    await tick();
    const req=http.expectOne(API+'/accounts');
    expect(req.request.headers.get('X-Mail-CSRF')).toBe('before');
    req.flush({csrf:'after',accounts});
    expect(await mutation).toBe('B');
    expect(store.headers().get('X-Mail-CSRF')).toBe('after');
    expect(JSON.stringify([localStorage,sessionStorage])).not.toMatch(/synthetic|before|after/);
    localStorage.removeItem('mail.v2.changed');
  });

  it('never sends scoped traffic to a foreign origin or silently falls back', async () => {
    await select('B');
    let rejected = false;
    client().get(HttpClient).get('https://other.invalid/api/mail/inbox').subscribe({error:()=>rejected=true});
    expect(rejected).toBe(true);
    TestBed.inject(HttpClient).get('/api/mail/inbox').subscribe();
    http.expectNone('/api/mail/inbox');
  });

  it('shares bootstrap and verifies the stored selection before unlocking', async () => {
    sessionStorage.setItem(selectionKey,'B');
    const guard = store.start();
    expect(store.start()).toBe(guard);
    http.expectOne(API+'/session').flush({accounts,csrf:'current'});
    await tick();
    expect(store.user()).toBeNull();
    http.expectOne(API+'/accounts/B/auth/me').flush({user:{name:'Bob'}});
    await guard;
    expect(store.user()?.name).toBe('Bob');
    document.dispatchEvent(new Event('pointerdown'));
    http.expectNone(API+'/accounts/B/activity');
  });

  it('does not silently select the other mailbox after revocation on reload', async () => {
    sessionStorage.setItem(selectionKey,'B');
    const startup=store.start();
    http.expectOne(API+'/session').flush({accounts:accounts.slice(0,1),csrf:'current'});
    await startup;
    expect(store.scope()).toBeNull();
    expect(sessionStorage.getItem(selectionKey)).toBeNull();
    http.expectNone(API+'/accounts/A/auth/me');
  });

  it('disconnects one account, then signs out this browser with the rotated CSRF value', async () => {
    await select('A');
    const remove=store.mutate('disconnect',undefined,'B');
    http.expectOne(API+'/session').flush({accounts,csrf:'first'});
    await tick();
    const disconnect=http.expectOne(API+'/accounts/B');
    expect(disconnect.request.method).toBe('DELETE');
    disconnect.flush({accounts:accounts.slice(0,1),csrf:'rotated'});
    await remove;
    expect(store.scope()?.id).toBe('A');
    const logout=store.mutate('logout');
    http.expectOne(API+'/session').flush({accounts:accounts.slice(0,1),csrf:'rotated'});
    await tick();
    const request=http.expectOne(API+'/session');
    expect(request.request.method).toBe('DELETE');
    expect(request.request.headers.get('X-Mail-CSRF')).toBe('rotated');
    request.flush({accounts:[]});
    await logout;
    expect(store.user()).toBeNull();
    expect(store.accounts()).toEqual([]);
    localStorage.removeItem('mail.v2.changed');
  });

  it('revalidates 419 responses without repeating a draft or losing the active account', async () => {
    await select('A');
    client().get(HttpClient).put('/api/mail/drafts/42',{}).subscribe({error:()=>{}});
    http.expectOne(API+'/accounts/A/drafts/42').flush({},{status:419,statusText:'Expired'});
    http.expectOne(API+'/session').flush({accounts,csrf:'new'});
    await tick();
    expect(store.headers().get('X-Mail-CSRF')).toBe('new');
    expect(store.scope()?.id).toBe('A');
  });

  it('rejects duplicate add without retrying the password or using legacy login', async () => {
    await select('A');
    const submit=store.mutate('add',{email:'test@example.test',password:'synthetic'});
    http.expectOne(API+'/session').flush({accounts,csrf:'current'});
    await tick();
    http.expectOne(API+'/accounts').flush({message:'Already connected.'},{status:409,statusText:'Duplicate'});
    await expect(submit).rejects.toMatchObject({status:409});
    http.expectOne(API+'/session').flush({accounts,csrf:'current'});
    await tick();
    expect(store.scope()?.id).toBe('A');
    http.expectNone('/api/mail/auth/login');
  });

  it('handles a second tab removing the active identity and clears its cached state', async () => {
    const prior = globalThis.BroadcastChannel;
    let broadcast: (()=>void) | undefined;
    vi.stubGlobal('BroadcastChannel', class {
      set onmessage(handler: ()=>void) { broadcast = handler; }
      close() {}
    });
    try {
      const startup = store.start();
      http.expectOne(API+'/session').flush({accounts,csrf:'current'});
      await startup;
      await select('A');
      broadcast!();
      expect(store.paused()).toBe(true);
      http.expectOne(API+'/session').flush({accounts:accounts.slice(1),csrf:'new'});
      await tick();
      expect(store.scope()).toBeNull();
      expect(store.paused()).toBe(false);
      expect(store.accounts()[0].connection_id).toBe('B');
    } finally { vi.unstubAllGlobals(); expect(globalThis.BroadcastChannel).toBe(prior); }
  });
});
