const BREW = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin'];

/**
 * An app opened from Finder gets only /usr/bin:/bin:/usr/sbin:/sbin, so `ffmpeg`, `whisper-cli` and `ollama`
 * (installed with Homebrew) would look missing. Adds Homebrew's folders after the existing ones, once each, so they
 * never shadow a tool that is already on the PATH.
 */
export function withBrewPath(path: string | undefined): string {
  const have = (path ?? '').split(':').filter(Boolean);
  return [...have, ...BREW.filter((p) => !have.includes(p))].join(':');
}
