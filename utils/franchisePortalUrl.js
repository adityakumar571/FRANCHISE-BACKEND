// Keep local development URLs local; never send localhost URLs to production customers.
const isLocalHost = (host) => host === 'localhost' || host.endsWith('.localhost')
  || host === '127.0.0.1' || host === '[::1]';

export function buildFranchisePortalUrl(subdomain, { template, nodeEnv, hostname, origin } = {}) {
  const production = nodeEnv === 'production'
    || hostname?.toLowerCase() === 'api.doctoradda.com'
    || origin === 'https://pharmacy.doctoradda.com';

  const fallback = production
    ? `https://${subdomain}.doctoradda.com`
    : `http://${subdomain}.localhost:5173`;

  if (!template?.includes('{subdomain}')) return fallback;
  try {
    const candidate = new URL(template.replaceAll('{subdomain}', subdomain));
    if (!['https:', 'http:'].includes(candidate.protocol) || candidate.username || candidate.password) return fallback;
    if (production && (candidate.protocol !== 'https:' || isLocalHost(candidate.hostname))) return fallback;
    return candidate.href.replace(/\/$/, '');
  } catch {
    return fallback;
  }
}
