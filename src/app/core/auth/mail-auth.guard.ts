import { environment } from '../../../environments/environment';
import { MailAccountStore } from './mail-account.store';
import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { catchError, map, of } from 'rxjs';

import { MailAuthService } from './mail-auth.service';

export const mailAuthGuard: CanActivateFn = () => {
  const auth = inject(MailAuthService);
  const router = inject(Router);

  if (environment.mailV2) {
    const store = inject(MailAccountStore);
    return store.start().then(() => store.scope() ? true : router.createUrlTree(['/']));
  }

  return auth.me().pipe(
    map(() => true),

    catchError(() =>
      of(
        router.createUrlTree(['/']),
      ),
    ),
  );
};
