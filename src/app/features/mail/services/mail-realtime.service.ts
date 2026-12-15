import { DestroyRef, Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import Echo from 'laravel-echo';
import Pusher from 'pusher-js';
import { Subject, timeout } from 'rxjs';
import { MailAccountStore } from '../../../core/auth/mail-account.store';
import { legacyHeaders, legacyToken } from '../../../core/auth/mail-http';
import { MailFolderBadgeService } from './mail-folder-badge.service';
import { MailInboxService } from './mail-inbox.service';

@Injectable({ providedIn: 'root' })
export class MailRealtimeService {
  private echo?: Echo<any>;
  private channel = '';
  private readonly store = inject(MailAccountStore);
  private readonly origin = this.store.scope();
  private readonly http = inject(HttpClient);
  private readonly badge = inject(MailFolderBadgeService);
  private readonly inbox = inject(MailInboxService);
  readonly messageReceived = new Subject<void>();
  readonly folderUpdated = new Subject<Record<string, unknown>>();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.disconnect());
    this.store.disposed.pipe(takeUntilDestroyed()).subscribe(() => this.disconnect());
  }

  connect(userId: number): void {
    const v2 = this.store.enabled;
    const valid = () => !v2 || this.store.current(this.origin);
    if (!valid() || this.echo) return;
    this.channel = v2 ? 'mail-account.' + this.origin!.id : 'mailbox.' + userId;
    const pusher = new Pusher('barmanasin-key', {
      cluster: 'mt1', wsHost: location.hostname,
      wsPort: 80, wssPort: 443, forceTLS: true, enabledTransports: ['ws','wss'],
      channelAuthorization: v2 ? {
        customHandler: ({socketId,channelName}, done) => {
          if (!valid() || channelName !== 'private-' + this.channel) return done(new Error('Account changed'), null);
          this.http.post<{auth: string}>('/api/mail/broadcasting/auth', {
            socket_id: socketId, channel_name: channelName,
          }).pipe(timeout(12000)).subscribe({
            next: data => { if (valid()) done(null, data); },
            error: () => { if (valid()) done(new Error('Channel unavailable'), null); },
          });
        },
      } : {
        customHandler: ({socketId,channelName}, done) => {
          const token = legacyToken();
          this.http.post<{auth: string}>('/broadcasting/auth', {
            socket_id: socketId, channel_name: channelName,
          }, { headers: token ? { Authorization: 'Bearer ' + token } : legacyHeaders() }).pipe(timeout(12000)).subscribe({
            next: data => done(null, data),
            error: () => done(new Error('Channel unavailable'), null),
          });
        },
      },
    });
    this.echo = new Echo({ broadcaster: 'reverb', key: 'barmanasin-key', client: pusher });
    const instance = this.echo;
    const refresh = () => {
      if (!valid() || this.echo !== instance) return;
      this.inbox.invalidate();
      this.badge.load();
      this.messageReceived.next();
      if (v2) void this.store.unread();
    };
    const channel = instance.private(this.channel);
    if (v2) channel.subscribed(refresh).listen('.mail.invalidated', refresh);
    else channel.listen('.message.received', refresh).listen('.folder.updated', (event: any) => {
      if (this.echo === instance && event.folders) this.badge.update(event.folders);
    });
  }

  disconnect(): void {
    const echo = this.echo;
    this.echo = undefined;
    if (echo) {
      echo.leave(this.channel);
      echo.disconnect();
    }
  }
}
