import {
  importProvidersFrom,
  provideZoneChangeDetection,
  provideAppInitializer,
  inject,
} from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import {
  PreloadAllModules,
  provideRouter,
  RouteReuseStrategy,
  withPreloading,
} from '@angular/router';
import {
  provideHttpClient,
  withInterceptorsFromDi,
  withXhr,
} from '@angular/common/http';
import { HTTP_INTERCEPTORS } from '@angular/common/http';

import {
  IonicModule,
  IonicRouteStrategy,
  ModalController,
  AlertController,
  ActionSheetController,
  MenuController,
  ToastController,
  LoadingController,
  PopoverController,
  Platform,
} from '@ionic/angular/lazy';

import { addIcons } from 'ionicons';
import {
  home,
  compass,
  calendar,
  megaphone,
  star,
  search,
  informationCircle,
  personCircle,
  openOutline,
  locationOutline,
  calendarOutline,
  close,
  closeCircle,
  closeCircleOutline,
  chevronBackOutline,
  chevronForward,
  chevronDown,
  chevronUp,
  add,
  createOutline,
  trashOutline,
  ellipsisVertical,
  navigateOutline,
  personCircleOutline,
  bookmarkOutline,
  albumsOutline,
  cardOutline,
  callOutline,
  mailOutline,
  eyeOutline,
  eyeOffOutline,
  helpCircleOutline,
  bookOutline,
  discOutline,
  videocam,
  videocamOutline,
  copyOutline,
} from 'ionicons/icons';

import { routes } from './app/app.routes';
import { AppComponent } from './app/app.component';
import { AppCacheService } from './app/services/app-cache.service';
import { AppConfigService } from './app/services/app-config.service';
import { AspenApiParamsInterceptor } from './app/services/aspen-api-params.interceptor';
import { LoadingInterceptor } from './app/services/loading.interceptor';
import { ServiceAlertInterceptor } from './app/services/service-alert.interceptor';

// Register only what you use (fixes ionicon asset-path / base URL issues)
addIcons({
  home,
  compass,
  calendar,
  megaphone,
  star,
  search,
  videocam,
  'chevron-forward': chevronForward,
  'calendar-outline': calendarOutline,
  'open-outline': openOutline,
  'location-outline': locationOutline,
  'information-circle': informationCircle,
  'person-circle': personCircle,
  close,
  'close-circle': closeCircle,
  'close-circle-outline': closeCircleOutline,
  'chevron-back-outline': chevronBackOutline,
  add,
  'chevron-down': chevronDown,
  'chevron-up': chevronUp,
  'create-outline': createOutline,
  'trash-outline': trashOutline,
  'ellipsis-vertical': ellipsisVertical,
  'navigate-outline': navigateOutline,
  'person-circle-outline': personCircleOutline,
  'bookmark-outline': bookmarkOutline,
  'albums-outline': albumsOutline,
  'card-outline': cardOutline,
  'call-outline': callOutline,
  'mail-outline': mailOutline,
  'eye-outline': eyeOutline,
  'eye-off-outline': eyeOffOutline,
  'help-circle-outline': helpCircleOutline,
  'book-outline': bookOutline,
  'disc-outline': discOutline,
  'videocam-outline': videocamOutline,
  'copy-outline': copyOutline,
});

bootstrapApplication(AppComponent, {
  providers: [
    provideZoneChangeDetection(),
    provideAppInitializer(() => inject(AppCacheService)
      .removeByPrefixes(['preferences:token:', 'preferences:data:'])
      .catch(() => { /* Legacy values are never read, retry cleanup at next start. */ })),
    provideAppInitializer(() => inject(AppConfigService).initialize()),
    { provide: RouteReuseStrategy, useClass: IonicRouteStrategy },

    importProvidersFrom(IonicModule.forRoot()),

    // Controllers must use the same lazy compatibility build as IonicModule.
    ModalController,
    AlertController,
    ActionSheetController,
    MenuController,
    ToastController,
    LoadingController,
    PopoverController,
    Platform,

    // Interceptors
    {
      provide: HTTP_INTERCEPTORS,
      useClass: AspenApiParamsInterceptor,
      multi: true,
    },
    {
      provide: HTTP_INTERCEPTORS,
      useClass: ServiceAlertInterceptor,
      multi: true,
    },
    { provide: HTTP_INTERCEPTORS, useClass: LoadingInterceptor, multi: true },

    provideRouter(routes, withPreloading(PreloadAllModules)),
    provideHttpClient(withXhr(), withInterceptorsFromDi()),
  ],
}).catch((err) => console.error(err));
