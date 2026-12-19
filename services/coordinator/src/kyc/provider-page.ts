const PROVIDER_HOST = 'verify.didit.me';

export function providerPageOrNull(candidate: string | null | undefined): string | null {
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    const ok =
      url.protocol === 'https:' &&
      url.hostname === PROVIDER_HOST &&
      url.port === '' &&
      url.username === '' &&
      url.password === '';
    return ok ? url.href : null;
  } catch {
    return null;
  }
}
