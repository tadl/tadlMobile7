function parseLink(raw: unknown, base?: string): URL | null {
  if (typeof raw !== 'string' || !raw.trim() || /[\r\n\t]/.test(raw)) return null;
  try {
    const parsed = new URL(raw.trim(), base);
    return parsed.username || parsed.password ? null : parsed;
  } catch {
    return null;
  }
}

export function webLink(raw: unknown, base?: string): string | null {
  const link = parseLink(raw, base);
  return link && ['https:', 'http:'].includes(link.protocol) ? link.href : null;
}

// Newsletter and event descriptions can include contact links. Never pass
// arbitrary schemes from a feed through to a native application launcher.
export function feedLink(raw: unknown, base?: string): string | null {
  const link = parseLink(raw, base);
  if (!link) return null;
  if (link.protocol === 'tel:' && /^\+?[\d(). -]+$/.test(link.pathname)) {
    return 'tel:' + link.pathname;
  }
  if (link.protocol === 'mailto:' && link.pathname && !/%0[ad]/i.test(link.href)) {
    return link.href;
  }
  return webLink(link.href);
}
