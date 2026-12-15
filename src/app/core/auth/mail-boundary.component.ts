import { Component, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { MailAccountStore } from './mail-account.store';
import { HomePage } from '../../home/home.page';
import { SettingsPage } from '../../pages/settings/settings.page';

@Component({
  selector: 'app-mail-boundary',
  imports: [HomePage, SettingsPage],
  template: `
    @for (scope of store.scope() ? [store.scope()] : []; track scope) {
      @if (settings) { <app-mail-settings class="ion-page" /> }
      @else { <app-home class="ion-page" /> }
    }
  `,
})
export class MailBoundaryComponent {
  readonly store = inject(MailAccountStore);
  readonly settings = inject(ActivatedRoute).snapshot.routeConfig?.path === 'settings';
}
