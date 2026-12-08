// Node-hosted Agents use the same fetch binding shape as Cloudflare Service Bindings.
export function loopbackVault(origin, fetcher = fetch) {
  return {
    fetch(url, init) {
      const { pathname, search } = new URL(url);
      return fetcher(origin + pathname + search, { ...init, signal: AbortSignal.timeout(15000) });
    },
  };
}
