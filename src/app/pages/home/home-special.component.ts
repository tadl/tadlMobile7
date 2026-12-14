import { AsyncPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  inject,
  viewChildren,
} from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { IonicModule } from '@ionic/angular/lazy';
import { map } from 'rxjs';

import { APP_PROFILE } from '../../app-profile';
import { Globals } from '../../globals';
import { HomeSpecialService } from '../../services/home-special.service';

@Component({
  standalone: true,
  selector: 'app-home-special',
  templateUrl: './home-special.component.html',
  styleUrls: ['./home-special.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AsyncPipe, IonicModule],
})
export class HomeSpecialComponent implements OnDestroy {
  readonly globals = inject(Globals);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly players = viewChildren<ElementRef<HTMLMediaElement>>('player');

  readonly blocks$ = inject(HomeSpecialService).getSpecial().pipe(
    map(blocks => blocks.map(block => {
      if (block.type !== 'youtube') return block;

      // Only frame our fixed player page. The service validates the ID, and
      // TADLFeeds checks that this library is still publishing that video.
      const library = encodeURIComponent(APP_PROFILE.locationsGroup);
      const id = encodeURIComponent(block.videoId);
      return {
        ...block,
        playerUrl: this.sanitizer.bypassSecurityTrustResourceUrl(
          `https://feeds.tools.tadl.org/home_special/youtube/${library}/${id}`
        ),
        watchUrl: `https://www.youtube.com/watch?v=${id}`,
      };
    }))
  );

  ngOnDestroy() {
    for (const player of this.players()) player.nativeElement.pause();
  }
}
