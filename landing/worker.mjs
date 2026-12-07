// Serve this small demo with byte ranges so native video controls can seek on mobile.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/media/travel-story.mp4")
      return env.ASSETS.fetch(request);
    if (!["GET", "HEAD"].includes(request.method)) {
      return new Response(null, {
        status: 405,
        headers: { Allow: "GET, HEAD" },
      });
    }

    const asset = await env.ASSETS.fetch(new Request(url, { method: "GET" }));
    if (!asset.ok) return asset;
    const bytes = await asset.arrayBuffer();
    const size = bytes.byteLength;
    const headers = new Headers(asset.headers);
    headers.delete("Content-Encoding");
    headers.set("Accept-Ranges", "bytes");
    headers.set("Content-Length", String(size));
    const range = request.headers.get("Range");
    if (!range)
      return new Response(request.method === "HEAD" ? null : bytes, {
        headers,
      });

    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    let start, end;
    if (match && (match[1] || match[2])) {
      if (!match[1]) {
        const suffix = Number(match[2]);
        start = suffix > 0 ? Math.max(0, size - suffix) : size;
        end = size - 1;
      } else {
        start = Number(match[1]);
        end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      }
    }
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      start >= size ||
      end < start
    ) {
      headers.set("Content-Range", "bytes */" + size);
      headers.set("Content-Length", "0");
      return new Response(null, { status: 416, headers });
    }
    headers.set("Content-Range", "bytes " + start + "-" + end + "/" + size);
    headers.set("Content-Length", String(end - start + 1));
    return new Response(
      request.method === "HEAD" ? null : bytes.slice(start, end + 1),
      { status: 206, headers },
    );
  },
};
