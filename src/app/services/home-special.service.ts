import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, catchError, map, of, timeout } from 'rxjs';

import { APP_PROFILE } from '../app-profile';
import { webLink } from './external-links';

export type HomeSpecialBlock =
  | { type: 'heading'; text: string }
  | { type: 'text'; text: string }
  | { type: 'button'; text: string; href: string }
  | { type: 'image'; src: string; alt: string; href?: string }
  | { type: 'audio'; src: string; label?: string }
  | { type: 'youtube'; videoId: string; label?: string }
  | { type: 'video'; src: string; label?: string; poster?: string };

@Injectable({ providedIn: 'root' })
export class HomeSpecialService {
  private readonly http = inject(HttpClient);

  getSpecial(): Observable<HomeSpecialBlock[]> {
    const library = APP_PROFILE.locationsGroup;
    // A missing or withdrawn special must disappear even after a successful load.
    return this.http.get<unknown>('https://feeds.tools.tadl.org/home_special.json', {
      params: { library },
      headers: { 'x-skip-global-loading': '1' },
    }).pipe(
      timeout(5000),
      map((data) => parseSpecial(data, library)),
      catchError(() => of([]))
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSpecial(data: unknown, library: string): HomeSpecialBlock[] {
  if (!isRecord(data) || data['library'] !== library) return [];
  const blocks = data['blocks'];
  if (!Array.isArray(blocks) || blocks.length > 8) return [];

  const result: HomeSpecialBlock[] = [];
  for (const raw of blocks) {
    const block = parseBlock(raw);
    if (!block) return [];
    result.push(block);
  }
  return result;
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 8192 && !!value.trim();
}

function httpsUrl(value: unknown): string | null {
  if (
    typeof value !== 'string' || value.length > 2048 ||
    !/^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value) ||
    /[\s\\\x00-\x1f\x7f]/.test(value)
  ) return null;
  const url = webLink(value);
  return url && url.length <= 2048 ? url : null;
}

// Rebuild every block so remote attributes cannot configure the rendered controls.
function parseBlock(raw: unknown): HomeSpecialBlock | null {
  if (!isRecord(raw)) return null;
  const { type, text, alt, label } = raw;
  switch (type) {
    case 'heading':
    case 'text':
      return validText(text) ? { type, text } : null;
    case 'button': {
      const href = httpsUrl(raw['href']);
      return href && validText(text) ? { type, text, href } : null;
    }
    case 'image': {
      const src = httpsUrl(raw['src']);
      if (!src || !validText(alt)) return null;
      if (raw['href'] === undefined) return { type, src, alt };
      const href = httpsUrl(raw['href']);
      return href ? { type, src, alt, href } : null;
    }
    case 'youtube': {
      const videoId = raw['videoId'];
      if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) return null;
      if (label !== undefined && !validText(label)) return null;
      return label ? { type, videoId, label } : { type, videoId };
    }
    case 'audio':
    case 'video': {
      const src = httpsUrl(raw['src']);
      if (!src || (label !== undefined && !validText(label))) return null;
      const media = label ? { src, label } : { src };
      if (type === 'audio' || raw['poster'] === undefined) return { type, ...media };
      const poster = httpsUrl(raw['poster']);
      return poster ? { type, ...media, poster } : null;
    }
    default:
      return null;
  }
}
