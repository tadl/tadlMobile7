import {
  Component,
  DestroyRef,
  inject,
  ChangeDetectionStrategy,
} from '@angular/core';

import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { IonicModule } from '@ionic/angular/lazy';
import { finalize } from 'rxjs';

import { Globals } from '../../globals';
import { WebcamFeedItem, WebcamsService } from '../../services/webcams.service';

interface WebcamStreamViewModel {
  title: string;
  subtitle: string;
  youtubeUrl: string;
}

@Component({
  standalone: true,
  selector: 'app-webcams',
  templateUrl: './webcams.page.html',
  styleUrls: ['./webcams.page.scss'],
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [IonicModule],
})
export class WebcamsPage {
  private destroyRef = inject(DestroyRef);
  globals = inject(Globals);
  private webcamsService = inject(WebcamsService);

  webcams: WebcamStreamViewModel[] = [];
  loading = false;

  error: string | null = null;

  ionViewWillEnter() {
    this.refresh();
  }

  refresh(event?: CustomEvent) {
    if (this.loading) {
      event?.detail?.complete?.();
      return;
    }
    this.loading = true;
    this.error = null;
    this.webcamsService
      .getWebcams()
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          this.loading = false;
          event?.detail?.complete?.();
        })
      )
      .subscribe({
        next: (items) => {
          this.webcams = items.map((item) => this.toStream(item));
        },
        error: () => {
          this.error = this.webcams.length
            ? 'Could not refresh webcams. Showing saved webcams.'
            : 'Could not load webcams. Pull down to try again.';
        },
      });
  }

  private toStream(item: WebcamFeedItem): WebcamStreamViewModel {
    return {
      title: item.title,
      subtitle: (item.subtitle ?? '').toString().trim(),
      youtubeUrl: item.youtube_url,
    };
  }

  async openWebcam(webcam: WebcamStreamViewModel) {
    return await this.globals.open_external_page(webcam.youtubeUrl);
  }
}
