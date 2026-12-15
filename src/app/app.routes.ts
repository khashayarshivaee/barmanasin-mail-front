import { environment } from '../environments/environment';
import {
  Routes,
} from '@angular/router';

import {
  mailAuthGuard,
} from './core/auth/mail-auth.guard';


export const routes: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./pages/login/login.page')
        .then(m => m.LoginPage),
  },

  {
    path: 'home',
    canActivate: [mailAuthGuard],
    loadComponent: environment.mailV2
      ? () => import('./core/auth/mail-boundary.component').then(m => m.MailBoundaryComponent)
      : () =>
      import('./home/home.page')
        .then(m => m.HomePage),
  },

  {
    path: 'settings',
    canActivate: [mailAuthGuard],
    loadComponent: environment.mailV2
      ? () => import('./core/auth/mail-boundary.component').then(m => m.MailBoundaryComponent)
      : () =>
      import('./pages/settings/settings.page')
        .then(m => m.SettingsPage),
  },

  {
    path: '**',
    redirectTo: '',
  },
];
