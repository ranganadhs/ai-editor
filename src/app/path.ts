const BREW = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin'];

/**
 * An app opened from Finder gets only /usr/bin:/bin:/usr/sbin:/sbin, so `ffmpeg`, `whisper-cli` and `ollama`
 * (installed with Homebrew) would look missing. Puts Homebrew's folders in front, once each.
 */
export function withBrewPath(path: string | undefined): string {
  const have = (path ?? '').split(':').filter(Boolean);
  return [...BREW.filter((p) => !have.includes(p)), ...have].join(':');
}
