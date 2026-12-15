import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { timeout } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class MailSendService {
  private readonly http = inject(HttpClient);

  send(formData: FormData, operation?: string) {
    return this.http.post<{ submitted: boolean; sent_saved: boolean; draft_deleted: boolean | null }>(
      '/api/mail/send', formData, {
        headers: operation ? { 'Idempotency-Key': operation } : {},
      },
    ).pipe(timeout(120_000));
  }
}
