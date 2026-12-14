import { Component, inject, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import type { PopoverOptions } from '@ionic/core';

import { FormsModule } from '@angular/forms';
import {
  IonicModule,
  ActionSheetController,
  AlertController,
} from '@ionic/angular/lazy';
import {
  Subject,
  firstValueFrom,
  exhaustMap,
  finalize,
  switchMap,
  takeUntil,
  takeWhile,
  timer,
  of,
} from 'rxjs';
import { HistorySettingsService } from '../../services/history-settings.service';

import { Globals } from '../../globals';
import { ToastService } from '../../services/toast.service';
import { AuthService, type ActiveProfileSession } from '../../services/auth.service';
import { AccountStoreService } from '../../services/account-store.service';
import {
  AccountPreferencesService,
  type AccountPreferences,
} from '../../services/account-preferences.service';

interface SelectOption {
  code: string;
  name: string;
  disabled?: boolean;
}

@Component({
  standalone: true,
  selector: 'app-account-preferences',
  templateUrl: './account-preferences.page.html',
  styleUrls: ['./account-preferences.page.scss'],
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [FormsModule, IonicModule],
})
export class AccountPreferencesPage implements OnDestroy {
  globals = inject(Globals);
  private auth = inject(AuthService);
  private accounts = inject(AccountStoreService);
  private prefsService = inject(AccountPreferencesService);
  private historySettings = inject(HistorySettingsService);
  historyUpdateMessage = '';
  historyRetryEnabled: boolean | null = null;
  private actionSheetController = inject(ActionSheetController);
  private alertController = inject(AlertController);
  private toast = inject(ToastService);

  loading = false;
  saving = false;

  preferences: AccountPreferences | null = null;

  readonly pickupInterfaceOptions: Partial<PopoverOptions> = {
    cssClass: 'pickup-library-popover',
    size: 'auto',
    alignment: 'center',
  };

  private token = '';
  private activeUsername = '';
  private activePassword = '';
  private session: ActiveProfileSession | null = null;
  private readonly leave = new Subject<void>();
  private readonly accountChange = new Subject<void>();
  private dialog?: HTMLIonAlertElement | HTMLIonActionSheetElement;
  stale = false;

  get pickupOptions(): SelectOption[] {
    const selected = this.preferences?.pickup_library;
    return this.globals.locationRegistry
      .filter(
        (location) =>
          location.pickupEnabled || String(location.evergreenId) === selected
      )
      .map((location) => ({
        code: String(location.evergreenId),
        name: location.name,
        ...(!location.pickupEnabled ? { disabled: true } : {}),
      }));
  }

  ionViewWillEnter() {
    this.ionViewDidLeave();
    this.auth.authState().pipe(takeUntil(this.leave)).subscribe(() => {
      if (this.isCurrent(this.session)) return;
      this.resetForm();
      this.session = this.auth.captureActiveProfileSession();
      if (this.session) void this.loadPreferences();
    });
  }

  ionViewDidLeave() {
    this.leave.next();
    this.resetForm();
  }

  ngOnDestroy() {
    this.ionViewDidLeave();
  }

  private resetForm() {
    this.session = null;
    this.accountChange.next();
    void this.dialog?.dismiss();
    this.dialog = undefined;
    this.token = this.activeUsername = this.activePassword = '';
    this.preferences = null;
    this.loading = this.saving = this.stale = false;
    this.historyUpdateMessage = '';
    this.historyRetryEnabled = null;
  }

  private isCurrent(session: ActiveProfileSession | null): session is ActiveProfileSession {
    return !!session && this.session === session && this.auth.isActiveProfileSession(session);
  }

  private async presentDialog(session: ActiveProfileSession, dialog: HTMLIonAlertElement | HTMLIonActionSheetElement) {
    if (!this.isCurrent(session)) {
      dialog.remove();
      return;
    }
    this.dialog = dialog;
    await dialog.present();
    if (!this.isCurrent(session)) void dialog.dismiss();
  }

  themeMode(): 'light' | 'dark' | 'system' {
    return this.globals.theme_mode;
  }

  onThemeChange(ev: CustomEvent) {
    const value = (ev.detail as { value?: string } | undefined)?.value;
    if (value !== 'light' && value !== 'dark' && value !== 'system') return;
    void this.globals.setTheme(value);
  }

  linkMode(): 'app' | 'browser' {
    return this.globals.link_mode;
  }

  onLinkModeChange(ev: CustomEvent) {
    const value = (ev.detail as { value?: string } | undefined)?.value;
    if (value !== 'app' && value !== 'browser') return;
    void this.globals.setLinkMode(value);
  }

  onPickupLibraryChanged(ev: CustomEvent) {
    const next = (ev?.detail as any)?.value?.toString?.() ?? '';
    if (!this.preferences || !next || this.loading || this.saving || this.stale) return;
    if (ev.target) (ev.target as HTMLIonSelectElement).value = this.preferences.pickup_library;
    if (
      !this.pickupOptions.some(
        (option) => option.code === next && !option.disabled
      )
    )
      return;

    this.submitUpdate(
      {
        pickup_library_changed: true,
        pickup_library: next,
      },
      undefined,
      false
    );
  }

  async onKeepCircHistoryToggle(ev: CustomEvent) {
    const checked = !!(ev?.detail as any)?.checked;
    const session = this.session;
    if (!this.preferences || !this.isCurrent(session)) return;
    // Ionic doesn't emit ionChange for programmatic resets.
    if (ev.target) (ev.target as HTMLIonToggleElement).checked = this.preferences.keep_circ_history;
    if (this.loading || this.stale || this.saving || checked === this.preferences.keep_circ_history) return;

    if (!checked) {
      const sheet = await this.actionSheetController.create({
        header:
          'Turning off checkout history permanently deletes your history from both the library catalog and Aspen.',
        buttons: [
          {
            text: 'Delete Checkout History',
            role: 'destructive',
            handler: () => {
              if (this.isCurrent(session)) this.updateCircHistory(false);
            },
          },
          {
            text: 'Close',
            role: 'cancel',
          },
        ],
      });
      await this.presentDialog(session, sheet);
      return;
    }

    this.updateCircHistory(true);
  }

  updateCircHistory(enabled: boolean) {
    const session = this.session;
    if (!this.preferences || this.loading || this.stale || !this.isCurrent(session)) return;
    const accountId = session.accountId;
    const username = this.activeUsername;
    const password = this.activePassword;
    if (!accountId || !username || !password || this.saving) return;
    this.saving = true;
    this.historyRetryEnabled = null;
    this.historyUpdateMessage = 'Updating checkout history…';
    this.historySettings
      .update(accountId, username, password, enabled)
      .pipe(
        switchMap((result) =>
          result.success && !result.complete
            ? timer(0, 5000).pipe(
                exhaustMap(() =>
                  this.historySettings.status(accountId, username, password)
                ),
                takeWhile((status) => status.success && !status.complete, true),
                takeUntil(timer(600000))
              )
            : of(result)
        ),
        takeUntil(this.accountChange),
        finalize(() => {
          if (this.isCurrent(session)) this.saving = false;
        })
      )
      .subscribe({
        next: (result) => {
          if (!this.isCurrent(session)) return;
          this.historyUpdateMessage = result.message;
          const confirmed =
            result.success &&
            result.complete &&
            result.historyStatus === (enabled ? 'ready' : 'disabled');
          this.historyRetryEnabled = confirmed ? null : enabled;
          if (confirmed && this.preferences) {
            this.preferences.keep_circ_history = enabled;
            void this.prefsService.persistPreferencesForAccount(
              accountId,
              this.preferences
            );
          }
          if (result.complete || !result.success)
            void this.refreshPreferencesFromServer();
        },
        error: () => {
          if (!this.isCurrent(session)) return;
          this.historyUpdateMessage =
            'Could not confirm the change in both systems. Please retry.';
          this.historyRetryEnabled = enabled;
        },
      });
  }

  async updateUsername() {
    const session = this.session;
    if (!this.isCurrent(session) || this.saving || this.loading || this.stale) return;
    const alert = await this.alertController.create({
      header: 'Change Username',
      message: 'Enter your new username and your current password.',
      inputs: [
        {
          name: 'username',
          type: 'text',
          placeholder: 'New username',
          value: this.preferences?.username ?? '',
        },
        {
          name: 'current_password',
          type: 'password',
          placeholder: 'Current password',
        },
      ],
      buttons: [
        { text: 'Close', role: 'cancel' },
        {
          text: 'Save',
          handler: (values) => {
            if (!this.isCurrent(session)) return true;
            const username = (values?.username ?? '').toString().trim();
            const currentPassword = (values?.current_password ?? '').toString();
            if (!this.preferences) return false;
            if (!username || username === this.preferences.username)
              return false;
            if (!currentPassword) {
              this.toast.presentToast('Current password is required.');
              return false;
            }

            this.submitUpdate(
              {
                user_prefs_changed: true,
                username_changed: true,
                new_username: username,
                current_password: currentPassword,
              },
              undefined,
              true,
              () => this.persistUsername(session, username)
            );

            return true;
          },
        },
      ],
    });
    await this.presentDialog(session, alert);
  }

  async updateAlias() {
    const session = this.session;
    if (!this.isCurrent(session) || this.saving || this.loading || this.stale) return;
    const alert = await this.alertController.create({
      header: 'Change Holdshelf Alias',
      message: 'Enter a new holdshelf alias and your current password.',
      inputs: [
        {
          name: 'hold_shelf_alias',
          type: 'text',
          placeholder: 'New holdshelf alias',
          value: this.preferences?.hold_shelf_alias ?? '',
        },
        {
          name: 'current_password',
          type: 'password',
          placeholder: 'Current password',
        },
      ],
      buttons: [
        { text: 'Close', role: 'cancel' },
        {
          text: 'Save',
          handler: (values) => {
            if (!this.isCurrent(session)) return true;
            const alias = (values?.hold_shelf_alias ?? '').toString().trim();
            const currentPassword = (values?.current_password ?? '').toString();
            if (!this.preferences) return false;
            if (!alias || alias === this.preferences.hold_shelf_alias)
              return false;
            if (!currentPassword) {
              this.toast.presentToast('Current password is required.');
              return false;
            }

            this.submitUpdate(
              {
                user_prefs_changed: true,
                hold_shelf_alias_changed: true,
                hold_shelf_alias: alias,
                current_password: currentPassword,
              },
              undefined,
              true
            );

            return true;
          },
        },
      ],
    });
    await this.presentDialog(session, alert);
  }

  async updateEmail() {
    const session = this.session;
    if (!this.isCurrent(session) || this.saving || this.loading || this.stale) return;
    const alert = await this.alertController.create({
      header: 'Change Email Address',
      message: 'Enter your new email address and your current password.',
      inputs: [
        {
          name: 'email',
          type: 'email',
          placeholder: 'Email address',
          value: this.preferences?.email ?? '',
        },
        {
          name: 'current_password',
          type: 'password',
          placeholder: 'Current password',
        },
      ],
      buttons: [
        { text: 'Close', role: 'cancel' },
        {
          text: 'Save',
          handler: (values) => {
            if (!this.isCurrent(session)) return true;
            const email = (values?.email ?? '').toString().trim();
            const currentPassword = (values?.current_password ?? '').toString();
            if (!this.preferences) return false;
            if (!email || email === this.preferences.email) return false;
            if (!currentPassword) {
              this.toast.presentToast('Current password is required.');
              return false;
            }

            this.submitUpdate(
              {
                user_prefs_changed: true,
                email_changed: true,
                email,
                current_password: currentPassword,
              },
              undefined,
              true
            );

            return true;
          },
        },
      ],
    });
    await this.presentDialog(session, alert);
  }

  async updatePassword() {
    const passwordRegex =
      /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d!@#$%^&*()\-_=+\[\]{};:'",.<>/?\\|]{7,}$/;

    const session = this.session;
    if (!this.isCurrent(session) || this.saving || this.loading || this.stale) return;
    const alert = await this.alertController.create({
      header: 'Change Password',
      message: 'Enter your new password twice and your current password.',
      inputs: [
        {
          name: 'new_password1',
          type: 'password',
          placeholder: 'New password',
        },
        {
          name: 'new_password2',
          type: 'password',
          placeholder: 'New password again',
        },
        {
          name: 'current_password',
          type: 'password',
          placeholder: 'Current password',
        },
      ],
      buttons: [
        { text: 'Close', role: 'cancel' },
        {
          text: 'Save',
          handler: (values) => {
            if (!this.isCurrent(session)) return true;
            const newPw1 = (values?.new_password1 ?? '').toString();
            const newPw2 = (values?.new_password2 ?? '').toString();
            const currentPassword = (values?.current_password ?? '').toString();

            if (newPw1 !== newPw2) {
              this.toast.presentToast('Passwords did not match.');
              return false;
            }
            if (!currentPassword) {
              this.toast.presentToast('Current password is required.');
              return false;
            }
            if (!passwordRegex.test(newPw1)) {
              this.toast.presentToast(
                'Password must be at least 7 characters and include one letter and one number.',
                8000
              );
              return false;
            }

            this.submitUpdate(
              {
                user_prefs_changed: true,
                password_changed: true,
                new_password: newPw1,
                current_password: currentPassword,
              },
              undefined,
              true,
              () => this.persistPassword(session, newPw1)
            );

            return true;
          },
        },
      ],
    });

    await this.presentDialog(session, alert);
  }

  async updatePhoneNotifyNumber() {
    const session = this.session;
    if (!this.isCurrent(session) || this.saving || this.loading || this.stale) return;
    const alert = await this.alertController.create({
      header: 'Change Phone Notify Number',
      message: 'Enter a 10-digit phone number for voice notifications.',
      inputs: [
        {
          name: 'phone_notify_number',
          type: 'tel',
          placeholder: '231-111-1111',
          value: this.preferences?.phone_notify_number ?? '',
        },
      ],
      buttons: [
        { text: 'Close', role: 'cancel' },
        {
          text: 'Save',
          handler: (values) => {
            if (!this.isCurrent(session)) return true;
            const formatted = this.formatTenDigitPhone(
              values?.phone_notify_number
            );
            if (!formatted) {
              this.toast.presentToast('Please enter a 10-digit phone number.');
              return false;
            }
            if (!this.preferences) return false;
            if (formatted === this.preferences.phone_notify_number) {
              this.toast.presentToast('New number matches current number.');
              return false;
            }

            this.submitUpdate(
              {
                notify_prefs_changed: true,
                phone_notify_number: formatted,
              },
              undefined,
              false
            );
            return true;
          },
        },
      ],
    });

    await this.presentDialog(session, alert);
  }

  async updateTextNotifyNumber() {
    const session = this.session;
    if (!this.isCurrent(session) || this.saving || this.loading || this.stale) return;
    const alert = await this.alertController.create({
      header: 'Change Text Notify Number',
      message: 'Enter a 10-digit phone number for text notifications.',
      inputs: [
        {
          name: 'text_notify_number',
          type: 'tel',
          placeholder: '231-111-1111',
          value: this.preferences?.text_notify_number ?? '',
        },
      ],
      buttons: [
        { text: 'Close', role: 'cancel' },
        {
          text: 'Save',
          handler: (values) => {
            if (!this.isCurrent(session)) return true;
            const formatted = this.formatTenDigitPhone(
              values?.text_notify_number
            );
            if (!formatted) {
              this.toast.presentToast('Please enter a 10-digit phone number.');
              return false;
            }
            if (!this.preferences) return false;
            if (formatted === this.preferences.text_notify_number) {
              this.toast.presentToast('New number matches current number.');
              return false;
            }

            this.submitUpdate(
              {
                notify_prefs_changed: true,
                text_notify_number: formatted,
              },
              undefined,
              false
            );
            return true;
          },
        },
      ],
    });

    await this.presentDialog(session, alert);
  }

  onToggleNotify(
    method: 'email_notify' | 'phone_notify' | 'text_notify',
    checked: boolean,
    event?: Event
  ) {
    if (!this.preferences || this.loading || this.saving || this.stale) return;
    if (event?.target) (event.target as HTMLIonToggleElement).checked = this.preferences[method];

    this.submitUpdate(
      {
        notify_prefs_changed: true,
        [method]: checked,
      },
      undefined,
      false
    );
  }

  async loadPreferences(ev?: CustomEvent) {
    const session = this.session;
    const refresher = ev?.target as HTMLIonRefresherElement | undefined;
    if (this.loading || this.saving || !this.isCurrent(session)) {
      void refresher?.complete();
      return;
    }
    this.loading = true;
    try {
      const active = this.auth.snapshot().activeAccountMeta;
      if (!active || active.id !== session.accountId) return;
      const password = await this.accounts.getPassword(session.accountId);
      if (!this.isCurrent(session)) return;
      if (!password) {
        this.stale = true;
        this.toast.presentToast('Could not read saved password for this account.');
        return;
      }
      this.activeUsername = active.username;
      this.activePassword = password;
      const cached = await this.prefsService.getCachedPreferences(active.id);
      if (!this.isCurrent(session)) return;
      if (cached) this.preferences = cached;
      await this.refreshPreferencesFromServer();
    } catch {
      if (this.isCurrent(session)) {
        this.stale = true;
        this.toast.presentToast('Could not load account preferences.');
      }
    } finally {
      if (this.isCurrent(session)) this.loading = false;
      void refresher?.complete();
    }
  }

  private async submitUpdate(
    values: Record<string, string | number | boolean>,
    successToast?: string,
    showDefaultSuccessToast = true,
    onSuccess?: () => Promise<void>
  ) {
    const session = this.session;
    if (!this.isCurrent(session) || this.saving || this.loading || this.stale ||
        !this.activeUsername || !this.activePassword) return;
    this.saving = true;
    try {
      const result = await firstValueFrom(this.prefsService.updateForAccount(
        session.accountId, this.activeUsername, this.activePassword, this.token, values
      ));
      // A confirmed password change still belongs to this account if the
      // user navigates away, but never to a later login or another account.
      if (!this.auth.isActiveProfileSession(session)) return;
      if (result.success) await onSuccess?.();
      if (!this.isCurrent(session)) return;
      if (!result.success) {
        this.toast.presentToast(result.message || 'Could not update preferences.');
      } else {
        if (result.token) this.token = result.token;
        if (successToast || (showDefaultSuccessToast && result.message)) {
          this.toast.presentToast(successToast || result.message);
        }
      }
      await this.refreshPreferencesFromServer();
    } catch {
      if (!this.isCurrent(session)) return;
      this.toast.presentToast('Could not confirm the update. Check your settings before trying again.');
      if (!onSuccess) await this.refreshPreferencesFromServer();
      else this.stale = true;
    } finally {
      if (this.isCurrent(session)) this.saving = false;
    }
  }

  private async persistUsername(session: ActiveProfileSession, username: string) {
    if (!this.auth.isActiveProfileSession(session)) return;
    await this.auth.updateActiveAccountUsername(username);
    if (this.isCurrent(session)) this.activeUsername = username;
  }

  private async persistPassword(session: ActiveProfileSession, password: string) {
    await this.auth.updatePasswordForSession(session, password);
    if (this.isCurrent(session)) this.activePassword = password;
  }

  private formatTenDigitPhone(value: any): string | null {
    const digits = `${value ?? ''}`.replace(/\D/g, '');
    if (digits.length !== 10) return null;
    return digits.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3');
  }

  private async refreshPreferencesFromServer() {
    const session = this.session;
    if (!this.isCurrent(session)) return;
    this.loading = true;
    try {
      const result = await firstValueFrom(this.prefsService.fetchForAccount(
        session.accountId, this.activeUsername, this.activePassword
      ).pipe(takeUntil(this.accountChange)));
      if (!this.isCurrent(session)) return;
      this.token = result.token;
      this.preferences = result.preferences;
      this.stale = false;
      const username = result.preferences.username?.trim();
      if (username && username !== this.activeUsername) await this.persistUsername(session, username);
    } catch {
      if (this.isCurrent(session)) {
        this.stale = true;
        if (!this.preferences) this.toast.presentToast('Could not load account preferences.');
      }
    } finally {
      if (this.isCurrent(session)) this.loading = false;
    }
  }
}
