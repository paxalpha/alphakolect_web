// The web app's only configuration, read at build time. The browser needs none: it talks to its own origin, and
// Next forwards /v1/* to the API. There is no default: a build without a value fails (P13 plan F2).

export type WebEnv = Readonly<{ apiOrigin: string }>;

export function readEnv(source: Record<string, string | undefined>): WebEnv {
  const value = source.API_ORIGIN;
  let url: URL | undefined;
  try {
    url = new URL(value ?? '');
  } catch {
    url = undefined;
  }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== value) {
    throw new Error(
      'API_ORIGIN is required: the origin of the API, such as scheme://host:port, without a path.',
    );
  }
  return { apiOrigin: url.origin };
}
