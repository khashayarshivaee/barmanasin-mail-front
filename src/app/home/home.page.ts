import { AlertController } from '@ionic/angular';
import { mailError } from '../core/auth/mail-account.store';
import { MailTeamProfileService } from '../features/mail/services/mail-team-profile.service';
import { MailPinService } from '../features/mail/services/mail-pin.service';
import { MailMessageService } from '../features/mail/services/mail-message.service';
import { MailInboxService } from '../features/mail/services/mail-inbox.service';
import { MailFolderBadgeService } from '../features/mail/services/mail-folder-badge.service';
import { MailDraftService } from '../features/mail/services/mail-draft.service';
import { MailAttachmentService } from '../features/mail/services/mail-attachment.service';
import { scopedClient } from '../core/auth/mail-http';
import { MailAccountStore } from '../core/auth/mail-account.store';
import { environment } from '../../environments/environment';
import {
  Component,
  signal,
  inject,
  DestroyRef,
  OnInit,
  AfterViewInit,

} from '@angular/core';

import {
  MailTeamProfileComponent,
} from '../features/mail/team-profile/mail-team-profile.component';

import {
  MailWelcomeComponent,
} from '../features/mail/welcome/mail-welcome.component';

import {
  ViewChild,
} from '@angular/core';

import {
  takeUntilDestroyed,
} from '@angular/core/rxjs-interop';

import {
  MailAuthService,
  MailUser,
} from '../core/auth/mail-auth.service';

import {
  IonContent,
  ModalController,
} from '@ionic/angular';



import {
  MailSearchModalComponent,
} from '../features/mail/search/mail-search-modal.component';

import {
  MailShellComponent,
} from '../layout/mail-shell/mail-shell.component';

import {
  MailSidebarComponent,
} from '../features/mail/sidebar/mail-sidebar.component';

import {
  MailTopbarComponent,
} from '../features/mail/topbar/mail-topbar.component';

import {
  MailInboxComponent,
} from '../features/mail/inbox/mail-inbox.component';

import {
  MailComposeComponent,
  MailComposeDraft,
  MailComposeEditDraft,
} from '../features/mail/compose/mail-compose.component';

import {
  MailMessageDetail,
} from '../features/mail/services/mail-message.service';

import {
  MailSendService,
} from '../features/mail/services/mail-send.service';

import {
  MailFolderStateService,
} from '../features/mail/services/mail-folder-state.service';

import {
  MailRealtimeService,
} from '../features/mail/services/mail-realtime.service';


export const MAIL_VIEW_PROVIDERS = [scopedClient, MailAuthService, MailRealtimeService, MailSendService, MailFolderStateService, MailAttachmentService, MailDraftService, MailFolderBadgeService, MailInboxService, MailMessageService, MailPinService, MailTeamProfileService];

@Component({
  selector: 'app-home',
  providers: environment.mailV2 ? MAIL_VIEW_PROVIDERS : [],
  standalone: true,
  templateUrl: './home.page.html',
  styleUrls: ['./home.page.scss'],
  imports: [
    IonContent,
    MailShellComponent,
    MailSidebarComponent,
    MailTopbarComponent,
    MailInboxComponent,
    MailComposeComponent,
    MailTeamProfileComponent,
  ],
})


export class HomePage implements OnInit, AfterViewInit {


  private readonly mailSendService =
    inject(MailSendService);

  private readonly folderState =
    inject(MailFolderStateService);

  readonly activeFolder =
    this.folderState.activeFolder;

  private readonly modalController =
    inject(ModalController);


  readonly isTeamProfileOpen =
    signal(false);


  readonly isComposeOpen =
    signal(false);

  readonly isSending =
    signal(false);

  readonly sendStatus =
    signal('');

  readonly editDraft =
    signal<MailComposeEditDraft | null>(
      null,
    );

  readonly searchQuery =
    signal('');

  readonly replyDraft =
    signal<MailComposeDraft | null>(
      null,
    );

  readonly isInitialLoading =
    signal(true);

  private readonly mailAuthService =
    inject(MailAuthService);

  private readonly mailRealtime =
    inject(MailRealtimeService);

  private readonly destroyRef =
    inject(DestroyRef);

  readonly currentUser =
    signal<MailUser | null>(null);

  @ViewChild(
    MailInboxComponent,
  )

  private mailInbox?: MailInboxComponent;
  private inboxReady = false;

  readonly store = inject(MailAccountStore);
  private readonly origin = this.store.scope();
  private alive(): boolean {
    return !this.destroyRef.destroyed && (!this.store.enabled || this.store.current(this.origin));
  }

  @ViewChild(MailComposeComponent) private composer?: MailComposeComponent;
  @ViewChild(MailTeamProfileComponent) private profile?: MailTeamProfileComponent;
  private readonly alerts = inject(AlertController);
  private readonly inboxData = inject(MailInboxService);
  private readonly badges = inject(MailFolderBadgeService);
  private operation?: string;
  readonly deliveryLocked = signal(false);
  private sent = false;
  private leaving = false;

  private clearSend(): void {
    this.operation = undefined;
    this.deliveryLocked.set(false);
    this.sent = false;
  }

  async changeAccount(action: () => Promise<void>): Promise<void> {
    if (this.leaving || this.isSending() || this.store.busy() || !this.alive()) return;
    this.leaving = true;
    try {
      const compose = this.composer;
      const profile = this.profile;
      const dirty = !this.sent && (compose?.hasChanges() || profile?.form.dirty);
      if (dirty) {
        const uncertain = this.deliveryLocked();
        const dialog = await this.alerts.create({
          header: uncertain ? 'Check delivery before sending again' : 'Keep your changes?',
          message: uncertain ? 'This message may have been delivered. Check Sent before composing another copy.' :
            'Save changes to ' + this.currentUser()?.mailbox_address + ' before leaving?',
          buttons: [
            { text: 'Cancel', role: 'cancel' },
            { text: 'Discard changes', role: 'discard' },
            ...(!uncertain ? [{ text: compose ? 'Save draft' : 'Save profile', role: 'save' }] : []),
          ],
        });
        if (!this.alive()) { dialog.remove(); return; }
        await dialog.present();
        const { role } = await dialog.onDidDismiss();
        if (!this.alive() || (role !== 'save' && role !== 'discard')) return;
        if (role === 'save') {
          if (compose) compose.onSaveDraft();
          else profile?.save();
          while (this.alive() && (compose?.isSavingDraft() || profile?.isSaving())) {
            await new Promise(resolve => setTimeout(resolve, 40));
          }
          if (!this.alive() || (compose && this.isComposeOpen()) || profile?.form.dirty) return;
        }
      }
      if (this.alive() && !this.store.busy()) await action();
    } finally { this.leaving = false; }
  }

  ngOnInit(): void {
    this.mailAuthService
      .me()
      .pipe(
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ({ user }) => {

          this.currentUser.set(user);

          this.mailRealtime.connect(
            user.id,
          );


          if (user.show_welcome) {

            void this.openWelcome();

          }
          this.isInitialLoading.set(false);

        },

        error: (error) => {

          this.isInitialLoading.set(false);
          console.error(
            '[Mail] Unable to load account.',
            error,
          );

          if (!this.store.enabled && error.status === 401) {
            window.location.replace('/');
          }
        },
      });
  }

  ngAfterViewInit(): void {

    this.inboxReady = true;


    this.mailRealtime.messageReceived
      .pipe(
        takeUntilDestroyed(
          this.destroyRef,
        ),
      )
      .subscribe(() => {

        if (!this.inboxReady) {
          return;
        }


        this.mailInbox
          ?.loadCurrentFolder();

      });

  }

  openCompose(): void {
    if (this.isSending() || this.isComposeOpen()) return;
    this.isTeamProfileOpen.set(false);
    this.clearSend();

    this.editDraft.set(null);

    this.replyDraft.set(null);

    this.sendStatus.set('');

    this.isComposeOpen.set(true);

  }

  closeCompose(): void {
    this.clearSend();

    this.isComposeOpen.set(false);

    this.editDraft.set(null);

    this.replyDraft.set(null);

    this.sendStatus.set('');

  }

  openDraft(
    message: MailMessageDetail,
  ): void {

    this.sendStatus.set('');


    this.editDraft.set({
      uid:
      message.uid,

      to:
      message.to,

      cc:
      message.cc,

      bcc:
      message.bcc,

      subject:
        message.subject === '(No subject)'
          ? ''
          : message.subject,

      body:
      message.body.text,

      attachments:
        message.attachments.map(
          attachment => ({
            part:
            attachment.part,

            filename:
            attachment.filename,

            content_type:
            attachment.content_type,

            size:
            attachment.size,
          }),
        ),
    });


    this.isComposeOpen.set(
      true,
    );
  }


  onFolderChange(): void {
    if (this.isSending() || this.composer?.isSavingDraft() || this.composer?.isDeletingDraft()) return;

    this.isTeamProfileOpen.set(false);

    this.closeCompose();

  }

  openTeamProfile(): void {
    if (this.isSending() || this.composer?.isSavingDraft() || this.composer?.isDeletingDraft()) return;

    this.closeCompose();

    this.isTeamProfileOpen.set(true);

  }


  sendMail(
    draft: MailComposeDraft,
  ): void {

    if (this.isSending() || this.deliveryLocked() || !this.alive()) {
      return;
    }


    const formData =
      new FormData();


    formData.append(
      'to',
      draft.to,
    );


    formData.append(
      'cc',
      draft.cc,
    );


    formData.append(
      'bcc',
      draft.bcc,
    );


    formData.append(
      'subject',
      draft.subject,
    );


    formData.append(
      'body',
      draft.body,
    );


    draft.attachments.forEach(
      attachmentId => {

        formData.append(
          'attachments[]',
          String(attachmentId),
        );

      },
    );

    if (draft.draftUid) {

      formData.append(
        'draft_uid',
        draft.draftUid,
      );


      formData.append(
        'existing_attachments_provided',
        '1',
      );


      draft.existingAttachments
        .forEach(
          part => {

            formData.append(
              'existing_attachments[]',
              part,
            );

          },
        );

    }


    this.isSending.set(true);
    this.sendStatus.set(
      'Sending message...',
    );


    if (this.store.enabled) this.operation ??= crypto.randomUUID();
    const operation = this.operation;
    this.mailSendService
      .send(formData, operation)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({

        next: result => {
          if (!this.alive()) return;
          this.isSending.set(false);
          if (this.store.enabled && result?.submitted !== true) {
            this.deliveryLocked.set(true);
            this.sendStatus.set('Submission could not be confirmed. Check Sent before composing another message.');
            return;
          }
          this.sent = true;
          this.deliveryLocked.set(true);
          this.inboxData.invalidate();
          this.badges.load();
          this.sendStatus.set(result.sent_saved === false
            ? 'Submitted. The Sent copy could not be saved.'
            : result.draft_deleted === false ? 'Submitted. The original draft remains.' : '✓ Message sent successfully');


          this.folderState.setFolder(
            'sent',
          );


          setTimeout(() => {

            if (this.alive() && this.sent && this.operation === operation) this.closeCompose();
          }, 1800);

        },


        error: (error) => {

          if (!this.alive()) return;
          this.isSending.set(false);
          const uncertain = this.store.enabled && (!error.status || error.status >= 500 || [403,408,409].includes(error.status));
          this.deliveryLocked.set(uncertain);
          this.sendStatus.set(uncertain
            ? 'Delivery is uncertain. Check Sent before creating another message. This send will not be retried.'
            : error.status === 422 ? 'Check recipients and attachments. Reattach any expired files.' : mailError(error));

        },

      });
  }

  onDraftSaved(originalRetained: boolean): void {
    if (originalRetained) this.store.notice.set('Replacement saved. Check Drafts for the original.');
    this.inboxData.invalidate();
    this.badges.load();

    this.folderState.setFolder(
      'drafts',
    );

    this.closeCompose();

  }

  openReply(
    draft: MailComposeDraft,
  ): void {

    this.editDraft.set(null);

    this.replyDraft.set(
      draft,
    );

    this.sendStatus.set('');

    this.isComposeOpen.set(true);

  }

  onSearch(
    value: string,
  ): void {
    this.searchQuery.set(
      value,
    );
  }


  async openSearch(): Promise<void> {

    const modal =
      await this.modalController.create({
        component:
        MailSearchModalComponent,

        cssClass:
          'mail-search-modal',
      });


    if (!this.alive()) { modal.remove(); return; }
    await modal.present();
    if (!this.alive()) { await modal.dismiss(); return; }


    const result =
      await modal.onDidDismiss();


    if (!this.alive() || !result.data) {
      return;
    }


    this.mailInbox
      ?.openExternalMessage(
        result.data,
      );

  }

  private async openWelcome(): Promise<void> {

    const modal =
      await this.modalController.create({
        component:
        MailWelcomeComponent,

        cssClass:
          'mail-welcome-modal',

        backdropDismiss:
          false,
      });


    if (!this.alive()) { modal.remove(); return; }
    await modal.present();
    if (!this.alive()) { await modal.dismiss(); return; }

  }


}
