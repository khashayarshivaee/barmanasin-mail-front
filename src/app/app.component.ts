import { effect, inject } from '@angular/core';
import { MailAccountStore } from './core/auth/mail-account.store';
import { environment } from '../environments/environment';
import { Component } from '@angular/core';
import { IonApp, IonRouterOutlet } from '@ionic/angular';

@Component({
  selector: 'app-root',
  templateUrl: 'app.component.html',
  imports: [IonApp, IonRouterOutlet],
})
export class AppComponent {
  readonly store = environment.mailV2 ? inject(MailAccountStore) : null;
  constructor() {
    effect(() => document.documentElement.classList.toggle('mail-locked',
      !!this.store && (this.store.paused() || this.store.switching())));
  }
}
