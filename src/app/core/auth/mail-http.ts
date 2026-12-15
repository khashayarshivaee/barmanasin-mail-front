import { HttpClient, HttpHandler } from '@angular/common/http';
import { inject } from '@angular/core';
import { environment } from '../../../environments/environment';
import { MailAccountStore, SCOPE } from './mail-account.store';

// One client per mounted account tree. Even deferred subscriptions retain the
// scope of the component that created them.
export const scopedClient = {
  provide: HttpClient,
  useFactory: () => {
    const handler = inject(HttpHandler);
    const scope = inject(MailAccountStore).scope();
    return new HttpClient({
      handle: request => handler.handle(request.clone({ context: request.context.set(SCOPE, scope) })),
    });
  },
};

const handleKey = 'mail.legacy.session';

export function legacyToken(): string | null {
  return environment.mailV2 || sessionStorage.getItem(handleKey) ? null : localStorage.getItem('mail_token');
}

// Public selector only. The matching proof stays in a Secure HttpOnly cookie.
export function legacyHeaders(): Record<string, string> {
  const id = sessionStorage.getItem(handleKey);
  return id ? { 'X-Mail-Client': 'legacy-cookie', 'X-Mail-Session': id } : {};
}

export function legacySession(id: string | null): void {
  if (id) sessionStorage.setItem(handleKey, id);
  else sessionStorage.removeItem(handleKey);
  localStorage.removeItem('mail_token');
}
