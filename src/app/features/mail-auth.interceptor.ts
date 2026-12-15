import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { EMPTY, finalize, takeUntil, tap, throwError } from 'rxjs';
import { environment } from '../../environments/environment';
import { API, CONTROL, MailAccountStore, SCOPE } from '../core/auth/mail-account.store';
import { legacyHeaders, legacyToken } from '../core/auth/mail-http';

export const mailAuthInterceptor: HttpInterceptorFn = (req, next) => {
  const url = new URL(req.url, location.origin);
  if (!url.pathname.startsWith('/api/mail/')) return next(req);
  if (!environment.mailV2) {
    if (url.origin !== new URL(environment.apiBaseUrl || '/', location.origin).origin && url.origin !== location.origin) return next(req);
    const login = url.pathname === '/api/mail/auth/login';
    const token = login ? null : legacyToken();
    const headers: Record<string, string> = login ? { 'X-Mail-Client': 'legacy-cookie' }
      : token ? { Authorization: 'Bearer ' + token } : legacyHeaders();
    return next(req.clone({ withCredentials: true, setHeaders: { ...headers, Accept: 'application/json' } }));
  }
  if (url.origin !== location.origin) return throwError(() => new Error('Mail requires a matching origin.'));
  if (req.context.get(CONTROL)) return next(req);
  const store = inject(MailAccountStore);
  const scope = req.context.get(SCOPE);
  if (!store.current(scope)) return EMPTY;
  const path = url.pathname.substring('/api/mail'.length);
  const write = req.method !== 'GET' && path !== '/broadcasting/auth';
  const headers = store.headers();
  let merged = req.headers.delete('Authorization');
  for (const key of headers.keys()) merged = merged.set(key, headers.get(key)!);
  const scoped = req.clone({
    url: API + '/accounts/' + encodeURIComponent(scope.id) + path + url.search,
    withCredentials: true, headers: merged,
  });
  if (write) store.writes.update(n => n + 1);
  return next(scoped).pipe(
    takeUntil(store.disposed),
    tap({ error: (e: HttpErrorResponse) => store.failed(e, scope) }),
    finalize(() => { if (write) store.writes.update(n => n - 1); }),
  );
};
