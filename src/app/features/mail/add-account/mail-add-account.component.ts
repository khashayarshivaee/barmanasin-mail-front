import { Component, DestroyRef, HostListener, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ModalController } from '@ionic/angular';
import { Account, MailAccountStore, mailError } from '../../../core/auth/mail-account.store';

@Component({
  selector: 'app-mail-add-account',
  imports: [FormsModule],
  templateUrl: './mail-add-account.component.html',
  styleUrl: './mail-add-account.component.scss',
})
export class MailAddAccountComponent {
  private readonly modal = inject(ModalController);
  private readonly store = inject(MailAccountStore);
  private readonly origin = this.store.scope();
  readonly connected = signal<Account | undefined>(undefined);
  readonly pending = signal(false);
  readonly error = signal('');
  email = '';
  password = '';

  constructor() {
    inject(DestroyRef).onDestroy(() => { this.password = ''; });
  }

  async connect(): Promise<void> {
    if (this.pending() || !this.store.current(this.origin)) return;
    if (this.store.accounts().length >= 5) { this.error.set('Five accounts are already connected. Disconnect one to continue.'); return; }
    this.error.set('');
    this.pending.set(true);
    try {
      const id = await this.store.mutate('add', { email: this.email.trim().toLowerCase(), password: this.password });
      if (this.store.current(this.origin)) {
        this.connected.set(this.store.accounts().find(a => a.connection_id === id));
        void this.store.unread();
      }
    } catch (e) {
      if (this.store.current(this.origin)) this.error.set(mailError(e));
    } finally { this.password = ''; this.pending.set(false); }
  }

  @HostListener('document:keydown.escape')
  escape(): void { this.close(); }

  close(id?: string): void {
    this.password = '';
    if (!this.pending() && this.store.current(this.origin)) void this.modal.dismiss(id);
  }
}
