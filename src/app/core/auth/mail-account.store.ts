import { HttpClient, HttpContext, HttpContextToken, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom, Subject, timeout } from 'rxjs';
import { environment } from '../../../environments/environment';
import type { MailUser } from './mail-auth.service';
import { serializeSession } from './mail-session-lock';

export interface Account {
  connection_id: string;
  name: string;
  email: string;
  mailbox_address: string;
  avatar_url: string | null;
}
interface Snapshot { accounts: Account[]; csrf?: string; expires_at?: string }
interface Unread { accounts: { connection_id: string; unread: number | null }[] }
export type Scope = Readonly<{ id: string; generation: number }>;
export const CONTROL = new HttpContextToken(() => false);
export const SCOPE = new HttpContextToken<Scope | null>(() => null);
export const API = '/api/mail/v2';
export const selectionKey = 'mail.v2.selection';
const notifyKey = 'mail.v2.changed';

export function mailError(error: unknown): string {
  const status = (error as HttpErrorResponse)?.status;
  switch (status) {
    case 401: return 'Your mail session expired. Sign in again.';
    case 403: return 'Access is unavailable. Check your account and the mail site address.';
    case 404: return 'This account or mail service is unavailable.';
    case 409: return (error as HttpErrorResponse).error?.message || 'The session changed. Check the account list.';
    case 419: return 'Your session changed in another tab. Review and submit again.';
    case 422: return 'Check the email address and password.';
    case 429: return 'Too many requests. Please wait a minute.';
    default: return 'Could not verify the mail session. Check your connection.';
  }
}

@Injectable({ providedIn: 'root' })
export class MailAccountStore {
  readonly enabled = environment.mailV2;
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  readonly accounts = signal<Account[]>([]);
  readonly scope = signal<Scope | null>(null);
  readonly user = signal<MailUser | null>(null);
  readonly counts = signal<Record<string, number | null>>({});
  readonly notice = signal('');
  readonly switching = signal(false);
  readonly updating = signal(false);
  readonly ready = signal(false);
  readonly paused = signal(false);
  readonly writes = signal(0);
  readonly busy = computed(() => this.updating() || this.writes() > 0 || this.switching());
  readonly disposed = new Subject<void>();
  private readonly destroy = inject(DestroyRef);
  private readonly stop = new AbortController();
  private repeatCheck = false;
  private refreshRequiredAt = 0;
  private readonly idle = 120 * 60_000;
  private polling?: number;

  constructor() {
    this.destroy.onDestroy(() => {
      this.stop.abort();
      this.channel?.close();
      window.clearTimeout(this.expiryTimer);
      window.clearInterval(this.polling);
    });
  }

  updateAvatar(avatar_url: string | null): void {
    const active = this.scope();
    if (!active) return;
    this.user.update(user => user ? { ...user, avatar_url } : null);
    this.accounts.update(list => list.map(a => a.connection_id === active.id ? { ...a, avatar_url } : a));
  }
  private generation = 0;
  private csrf = '';
  private rosterVersion = 0;
  private initial?: Promise<void>;
  private check?: Promise<void>;
  private channel?: BroadcastChannel;
  private lastInteraction = -Infinity;
  private expires = 0;
  private counting = false;
  private expiryTimer?: number;

  current(scope: Scope | null): scope is Scope {
    return !!scope && this.scope() === scope && this.generation === scope.generation;
  }

  headers(): HttpHeaders {
    return new HttpHeaders({ Accept: 'application/json', 'X-Mail-Client': 'v2', 'X-Mail-CSRF': this.csrf });
  }

  private call<T>(method: string, path: string, body?: unknown): Promise<T> {
    return firstValueFrom(this.http.request<T>(method, API + path, {
      body, headers: this.headers(), withCredentials: true,
      context: new HttpContext().set(CONTROL, true),
    }).pipe(timeout(15_000)));
  }

  private apply(snapshot: Snapshot): void {
    this.csrf = snapshot.csrf ?? '';
    this.rosterVersion++;
    this.refreshRequiredAt = Date.now() + this.idle;
    this.accounts.set(snapshot.accounts);
    this.expires = Date.parse(snapshot.expires_at ?? '');
    window.clearTimeout(this.expiryTimer);
    if (snapshot.accounts.length && this.expires) {
      this.expiryTimer = window.setTimeout(() => void this.revalidate(true), Math.max(0, this.expires - Date.now()));
    }
    const ids = new Set(snapshot.accounts.map(a => a.connection_id));
    this.counts.update(old => Object.fromEntries(Object.entries(old).filter(([id]) => ids.has(id))));
    const active = this.scope();
    if (active && !ids.has(active.id)) this.lock('This account is no longer connected.');
  }

  private async snapshot(): Promise<void> {
    this.apply(await this.call<Snapshot>('GET', '/session'));
  }

  start(): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    return this.initial ??= this.initialize();
  }

  private async initialize(): Promise<void> {
    try {
      this.listen();
      await serializeSession(async () => {
        await this.snapshot();
        // Retire only the presented legacy bearer, never exchange it for access.
        const oldSession = sessionStorage.getItem('mail.legacy.session');
        const token = localStorage.getItem('mail_token');
        if (oldSession || token) {
          try {
            await firstValueFrom(this.http.post('/api/mail/auth/retire-current', {}, {
              headers: oldSession
                ? { 'X-Mail-Client': 'legacy-cookie', 'X-Mail-Session': oldSession }
                : { Authorization: 'Bearer ' + token },
              context: new HttpContext().set(CONTROL, true),
            }).pipe(timeout(10_000)));
          } catch (e) {
            if ((e as HttpErrorResponse).status !== 401) throw e;
          }
          sessionStorage.removeItem('mail.legacy.session');
          localStorage.removeItem('mail_token');
        }
      });
      const hint = sessionStorage.getItem(selectionKey);
      if (hint && this.accounts().some(a => a.connection_id === hint)) await this.select(hint);
      else if (hint) this.lock('Your previous account is unavailable. Choose an account or sign in.');
    } catch (e) {
      this.lock(mailError(e));
    } finally { this.ready.set(true); }
  }

  private reset(): number {
    const generation = ++this.generation;
    this.scope.set(null);
    this.user.set(null);
    this.disposed.next();
    sessionStorage.removeItem(selectionKey);
    for (const modal of document.querySelectorAll<HTMLIonModalElement>('ion-modal, ion-alert, ion-popover')) {
      modal.style.visibility = 'hidden';
      modal.animated = false;
      void modal.dismiss(undefined, 'revoked');
    }
    return generation;
  }

  private lock(reason: string): void {
    this.reset();
    this.switching.set(false);
    this.notice.set(reason);
    if (this.ready()) void this.router.navigateByUrl('/', { replaceUrl: true });
  }

  async select(id: string): Promise<boolean> {
    if (this.writes() || this.updating() || !this.accounts().some(a => a.connection_id === id)) return false;
    const generation = this.reset();
    this.switching.set(true);
    this.notice.set('');
    try {
      const { user } = await this.call<{ user: MailUser }>('GET', '/accounts/' + encodeURIComponent(id) + '/auth/me');
      if (generation !== this.generation) return false;
      if (!this.accounts().some(a => a.connection_id === id)) {
        this.lock('This account is no longer available.');
        return false;
      }
      sessionStorage.setItem(selectionKey, id);
      this.user.set(user);
      this.scope.set(Object.freeze({ id, generation }));
      void this.unread();
      return true;
    } catch (e) {
      if (generation === this.generation) {
        this.lock(mailError(e));
        void this.revalidate();
      }
      return false;
    } finally {
      if (generation === this.generation) this.switching.set(false);
    }
  }

  async mutate(action: 'login' | 'add' | 'disconnect' | 'logout', credentials?: {email: string; password: string}, id?: string): Promise<string | undefined> {
    if (this.busy()) throw new Error('Mail is busy.');
    const authenticating = action === 'login' || action === 'add';
    if (authenticating !== !!credentials) throw new Error('Invalid account action.');
    this.updating.set(true);
    const origin = this.scope();
    let added: string | undefined;
    try {
      await serializeSession(async () => {
        await this.snapshot();
        if (action !== 'login' && (!this.current(origin) || !this.accounts().length)) throw new HttpErrorResponse({ status: 401 });
        const before = new Set(this.accounts().map(a => a.connection_id));
        if (action === 'disconnect' && (!id || !before.has(id))) throw new HttpErrorResponse({ status: 404 });
        const path = { login: '/session/login', add: '/accounts', disconnect: '/accounts/' + id, logout: '/session' }[action];
        const snapshot = await this.call<Snapshot>(authenticating ? 'POST' : 'DELETE', path, credentials);
        this.apply(snapshot);
        added = snapshot.accounts.find(a => !before.has(a.connection_id))?.connection_id;
        this.channel?.postMessage('changed');
        try { localStorage.setItem(notifyKey, crypto.randomUUID()); }
        catch { /* BroadcastChannel and foreground validation remain available. */ }
        if (action === 'logout') this.notice.set('Signed out of all accounts in this browser.');
        else if (action === 'disconnect' && !this.scope()) this.notice.set('Account disconnected.');
      });
      return added;
    } catch (e) {
      void this.revalidate();
      throw e;
    } finally { this.updating.set(false); }
  }

  revalidate(mask = false): Promise<void> {
    if (mask) this.paused.set(true);
    if (this.check) {
      this.repeatCheck ||= mask;
      return this.check;
    }
    this.check = serializeSession(() => this.snapshot()).catch(e => {
      if (this.paused() || Date.now() >= Math.min(this.expires, this.refreshRequiredAt)) {
        this.accounts.set([]);
        this.counts.set({});
        this.csrf = '';
        this.lock(mailError(e));
      } else this.notice.set(mailError(e));
    }).finally(() => {
      this.check = undefined;
      if (this.repeatCheck) {
        this.repeatCheck = false;
        return this.revalidate(true);
      }
      this.paused.set(document.hidden);
      return undefined;
    });
    return this.check;
  }

  failed(error: HttpErrorResponse, scope: Scope): void {
    if (!this.current(scope)) return;
    if ([401,403,404,409,419].includes(error.status)) void this.revalidate([401,403].includes(error.status));
    if ([419,429].includes(error.status)) this.notice.set(mailError(error));
  }

  async unread(): Promise<void> {
    if (this.counting || !this.accounts().length || document.hidden) return;
    const version = this.rosterVersion;
    const generation = this.generation;
    this.counting = true;
    try {
      const data = await this.call<Unread>('GET','/accounts/unread');
      if (generation === this.generation && version === this.rosterVersion) this.counts.set(Object.fromEntries(data.accounts.map(a => [a.connection_id, a.unread])));
    } catch (e) {
      if (generation === this.generation && version === this.rosterVersion && (e as HttpErrorResponse).status === 401) void this.revalidate(true);
    } finally {
      this.counting = false;
      if (generation !== this.generation && this.scope()) void this.unread();
    }
  }

  private listen(): void {
    const sync = () => void this.revalidate(true);
    const options = { signal: this.stop.signal };
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(notifyKey);
      this.channel.onmessage = sync;
    }
    window.addEventListener('storage', e => { if (!this.channel && e.key === notifyKey) sync(); }, options);
    window.addEventListener('pageshow', e => { if (e.persisted) sync(); }, options);
    window.addEventListener('online', sync, options);
    window.addEventListener('pagehide', () => this.paused.set(true), options);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.paused.set(true);
      else sync();
    }, options);
    this.polling = window.setInterval(() => {
      if (!document.hidden && this.scope()) void this.revalidate().then(() => this.unread());
    }, 60_000);
    const activity = (event: Event) => {
      const scope = this.scope();
      if (!event.isTrusted || !this.current(scope) || document.hidden || !document.hasFocus() ||
          this.paused() || this.busy() || performance.now() - this.lastInteraction < 60_000) return;
      this.lastInteraction = performance.now();
      void this.call('POST','/accounts/' + scope.id + '/activity',{}).catch(e => this.failed(e,scope));
    };
    for (const type of ['pointerdown','keydown','wheel']) document.addEventListener(type, activity, { ...options, passive: true });
  }
}
