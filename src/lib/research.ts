import { promises as dns } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import * as cheerio from 'cheerio';
import { translate, type Locale } from './i18n';
import { resolveSearchConfig } from './settings';
import type { BackgroundDoc, ResearchResult } from './types';

function parseIpv4Part(part: string): number | null {
  if (/^0x[0-9a-f]+$/i.test(part)) return parseInt(part.slice(2), 16);
  if (/^0[0-7]+$/.test(part)) return parseInt(part.slice(1), 8);
  if (/^\d+$/.test(part)) return parseInt(part, 10);
  return null;
}

function parseIpv4(hostname: string): number[] | null {
  const parts = hostname.split('.');

  if (parts.length === 1) {
    const value = parseIpv4Part(parts[0]);
    if (value === null || value < 0 || value > 0xffffffff) return null;
    return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
  }

  if (parts.length !== 4) return null;

  const octets = parts.map(parseIpv4Part);
  if (octets.some((o) => o === null || o < 0 || o > 255)) return null;
  return octets as number[];
}

function isBlockedIpv4(octets: number[]): boolean {
  const [a, b] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function parseHextet(part: string): number | null {
  if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
  return parseInt(part, 16);
}

function parseIpv6(rawHost: string): number[] | null {
  let host = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
  const zoneIdx = host.indexOf('%');
  if (zoneIdx !== -1) host = host.slice(0, zoneIdx);
  if (!host.includes(':')) return null;

  // Rewrite a trailing embedded IPv4 (e.g. ::ffff:127.0.0.1) into two hextets.
  const v4Match = host.match(/^(.*:)((\d{1,3}\.){3}\d{1,3})$/);
  if (v4Match) {
    const octets = v4Match[2].split('.').map(Number);
    if (octets.some((o) => Number.isNaN(o) || o > 255)) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    host = `${v4Match[1]}${high}:${low}`;
  }

  const doubleColonCount = host.split('::').length - 1;
  if (doubleColonCount > 1) return null;

  let groups: (number | null)[];

  if (doubleColonCount === 1) {
    const [leftRaw, rightRaw] = host.split('::');
    const left = leftRaw ? leftRaw.split(':').map(parseHextet) : [];
    const right = rightRaw ? rightRaw.split(':').map(parseHextet) : [];
    const fill = 8 - left.length - right.length;
    if (fill < 0) return null;
    groups = [...left, ...Array<number>(fill).fill(0), ...right];
  } else {
    groups = host.split(':').map(parseHextet);
  }

  if (groups.length !== 8 || groups.some((g) => g === null)) return null;
  return groups as number[];
}

function isBlockedIpv6(groups: number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const zeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  const embeddedV4 = () => isBlockedIpv4([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);

  if (groups.every((g) => g === 0)) return true; // ::
  if (zeroPrefix && g5 === 0 && g6 === 0 && g7 === 1) return true; // ::1 loopback
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
  if (zeroPrefix && g5 === 0xffff) return embeddedV4(); // ::ffff:a.b.c.d
  if (zeroPrefix && g5 === 0 && (g6 !== 0 || g7 !== 0)) return embeddedV4(); // ::a.b.c.d
  if (g0 === 0x64 && g1 === 0xff9b && (g2 === 0 || g2 === 1) && g3 === 0 && g4 === 0 && g5 === 0) {
    return embeddedV4(); // 64:ff9b::/96 well-known NAT64 and 64:ff9b:1::/48 local-use NAT64
  }
  if (g0 === 0x2002) {
    // 2002::/16 6to4 embeds the IPv4 address in the next 32 bits.
    return isBlockedIpv4([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff]);
  }
  if (g0 === 0x2001 && g1 === 0x0000) {
    // 2001::/32 Teredo: the server IPv4 sits in g2/g3, the client IPv4 in the
    // last 32 bits XORed with 0xffffffff.
    const server = isBlockedIpv4([g2 >> 8, g2 & 0xff, g3 >> 8, g3 & 0xff]);
    const client = isBlockedIpv4([
      (g6 ^ 0xffff) >> 8,
      (g6 ^ 0xffff) & 0xff,
      (g7 ^ 0xffff) >> 8,
      (g7 ^ 0xffff) & 0xff,
    ]);
    return server || client;
  }

  return false;
}

function isBlockedIpLiteral(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const v4 = parseIpv4(host);
  if (v4) return isBlockedIpv4(v4);
  const v6 = parseIpv6(host);
  if (v6) return isBlockedIpv6(v6);
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  return isBlockedIpLiteral(lower);
}

export function validatePublicUrl(rawUrl: string, locale: Locale = 'en'): URL {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      translate(locale, 'Unsupported URL protocol: {protocol}', { protocol: parsed.protocol })
    );
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error(
      translate(locale, 'Blocked private/local hostname: {hostname}', { hostname: parsed.hostname })
    );
  }
  return parsed;
}

/**
 * Resolves a hostname once and returns every address the request may use.
 *
 * All addresses are validated first and then pinned into the socket, so a host
 * that resolves to a public address during the check cannot rebind to a
 * private one between the check and the connection. Returning the full set
 * keeps the connection working when the first address happens to be an
 * unreachable IPv6 route.
 */
export async function resolvePublicAddresses(
  hostname: string,
  locale: Locale = 'en'
): Promise<string[]> {
  const host = hostname.replace(/^\[|\]$/g, '');

  if (net.isIP(host)) {
    if (isBlockedIpLiteral(host)) {
      throw new Error(
        translate(locale, 'Blocked private/local address: {hostname}', { hostname })
      );
    }
    return [host];
  }

  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (records.length === 0) {
    throw new Error(translate(locale, 'Could not resolve host: {hostname}', { hostname }));
  }

  for (const record of records) {
    if (isBlockedIpLiteral(record.address)) {
      throw new Error(
        translate(locale, 'Blocked private address for host {hostname}: {address}', {
          hostname,
          address: record.address,
        })
      );
    }
  }

  const addresses: string[] = [];
  for (const record of records) {
    if (!addresses.includes(record.address)) addresses.push(record.address);
  }
  return addresses;
}

/** Convenience wrapper returning the first validated address. */
export async function resolvePublicAddress(
  hostname: string,
  locale: Locale = 'en'
): Promise<string> {
  const addresses = await resolvePublicAddresses(hostname, locale);
  return addresses[0];
}

/**
 * Pins the socket to the address that was already validated. Node calls the
 * lookup hook with `all: true` when autoSelectFamily is enabled, so both the
 * single-address and the address-list callback shapes must be supported.
 */
function pinnedLookup(addresses: string[]) {
  return (
    _hostname: string,
    options: { all?: boolean } | number | undefined,
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | { address: string; family: number }[],
      family?: number
    ) => void
  ) => {
    const primary = addresses[0];
    const family = net.isIP(primary);
    const wantsAll = typeof options === 'object' && options !== null && options.all === true;

    if (wantsAll) {
      callback(
        null,
        addresses.map((address) => ({ address, family: net.isIP(address) }))
      );
      return;
    }
    callback(null, primary, family);
  };
}

export interface PublicFetchResult {
  status: number;
  headers: Headers;
  body: string;
  url: string;
}

/** Hard caps so a hostile or huge target cannot exhaust the server's memory. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_DECODED_BYTES = 16 * 1024 * 1024;

function decodeBody(
  buffer: Buffer,
  encoding: string | null | undefined,
  locale: Locale = 'en'
): string {
  const enc = (encoding || '').toLowerCase();
  const options = { maxOutputLength: MAX_DECODED_BYTES };
  try {
    if (enc === 'gzip' || enc === 'x-gzip') {
      return zlib.gunzipSync(buffer, options).toString('utf-8');
    }
    if (enc === 'deflate') {
      try {
        return zlib.inflateSync(buffer, options).toString('utf-8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw err;
        return zlib.inflateRawSync(buffer, options).toString('utf-8');
      }
    }
    if (enc === 'br') {
      return zlib.brotliDecompressSync(buffer, options).toString('utf-8');
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
      throw new Error(
        translate(locale, 'Response body exceeds the {bytes} byte decompression limit', {
          bytes: MAX_DECODED_BYTES,
        }),
        { cause: err }
      );
    }
    // Fall back to the raw payload when the encoding is unexpected.
  }
  return buffer.toString('utf-8');
}

function requestPinned(
  url: URL,
  addresses: string[],
  headers: Record<string, string>,
  signal?: AbortSignal,
  locale: Locale = 'en'
): Promise<PublicFetchResult> {
  const transport = url.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    const req = transport.request(
      url,
      {
        method: 'GET',
        headers,
        lookup: pinnedLookup(addresses),
        signal,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let received = 0;

        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > MAX_RESPONSE_BYTES) {
            res.destroy(
              new Error(
                translate(locale, 'Response body exceeds the {bytes} byte limit', {
                  bytes: MAX_RESPONSE_BYTES,
                })
              )
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const item of value) responseHeaders.append(key, item);
            } else {
              responseHeaders.set(key, value);
            }
          }

          // Decompression can reject (size cap); that must fail the request,
          // not escape this event handler as an uncaught exception.
          let body: string;
          try {
            body = decodeBody(
              Buffer.concat(chunks),
              res.headers['content-encoding'] as string | undefined,
              locale
            );
          } catch (err) {
            reject(err);
            return;
          }

          resolve({
            status: res.statusCode ?? 0,
            headers: responseHeaders,
            body,
            url: url.toString(),
          });
        });
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.end();
  });
}

const MAX_REDIRECTS = 3;

function getFetchTimeoutMs(): number {
  const raw = Number(process.env.AGENT_DEBATE_FETCH_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 12000;
}

/** Combines the caller's signal (pause / shutdown) with the per-hop timeout. */
function withFetchTimeout(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(getFetchTimeoutMs());
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function fetchPublicUrl(
  rawUrl: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
  locale: Locale = 'en'
): Promise<PublicFetchResult> {
  let current = validatePublicUrl(rawUrl, locale);

  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
    // Re-resolve and re-validate every hop so a public URL cannot redirect
    // into the private network, and pin the address we just approved.
    const addresses = await resolvePublicAddresses(current.hostname, locale);
    const res = await requestPinned(
      current,
      addresses,
      headers,
      withFetchTimeout(signal),
      locale
    );

    if (res.status < 300 || res.status >= 400) return res;

    const location = res.headers.get('location');
    if (!location) return res;

    current = validatePublicUrl(new URL(location, current).toString(), locale);
  }

  throw new Error(translate(locale, 'Too many redirects while fetching {url}', { url: rawUrl }));
}

function decodeDuckDuckGoUrl(href: string): string {
  try {
    if (href.startsWith('//')) href = `https:${href}`;
    const parsed = new URL(href, 'https://html.duckduckgo.com');
    const uddg = parsed.searchParams.get('uddg');
    return uddg ? decodeURIComponent(uddg) : parsed.toString();
  } catch {
    return href;
  }
}

export function parseDuckDuckGoHtml(
  html: string,
  limit = 4,
  locale: Locale = 'en'
): ResearchResult[] {
  const $ = cheerio.load(html);
  const results: ResearchResult[] = [];

  $('.result').each((_, el) => {
    if (results.length >= limit) return false;
    const anchor = $(el).find('a.result__a').first();
    const title = anchor.text().trim();
    const rawHref = anchor.attr('href') || '';
    const snippet = $(el).find('.result__snippet').text().trim();

    if (title && rawHref) {
      results.push({
        title,
        url: decodeDuckDuckGoUrl(rawHref),
        snippet: snippet || translate(locale, 'No snippet available.'),
      });
    }
  });

  return results;
}

async function searchWithTavily(
  query: string,
  limit: number,
  apiKey: string,
  locale: Locale = 'en'
): Promise<ResearchResult[]> {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: limit,
      search_depth: 'basic',
    }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(translate(locale, 'Tavily error ({status})', { status: res.status }));
  }
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return (data.results || []).slice(0, limit).map((r) => ({
    title: r.title || r.url || translate(locale, 'Result'),
    url: r.url || '',
    snippet: (r.content || '').slice(0, 350),
  }));
}

async function searchWithSerper(
  query: string,
  limit: number,
  apiKey: string,
  locale: Locale = 'en'
): Promise<ResearchResult[]> {
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-KEY': apiKey,
    },
    body: JSON.stringify({ q: query, num: limit }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(translate(locale, 'Serper error ({status})', { status: res.status }));
  }
  const data = (await res.json()) as {
    organic?: Array<{ title?: string; link?: string; snippet?: string }>;
  };
  return (data.organic || []).slice(0, limit).map((r) => ({
    title: r.title || r.link || translate(locale, 'Result'),
    url: r.link || '',
    snippet: (r.snippet || '').slice(0, 350),
  }));
}

async function searchWikipediaFallback(query: string, limit: number): Promise<ResearchResult[]> {
  const hasCjk = /[\u4e00-\u9fff]/.test(query);
  const lang = hasCjk ? 'zh' : 'en';
  const apiUrl = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    query
  )}&srlimit=${limit}&format=json`;
  const res = await fetch(apiUrl, {
    headers: { 'User-Agent': 'AgentDebate/0.1 (research helper)' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    query?: { search?: Array<{ title: string; pageid: number; snippet: string }> };
  };
  return (data.query?.search || []).map((item) => ({
    title: item.title,
    url: `https://${lang}.wikipedia.org/?curid=${item.pageid}`,
    snippet: cheerio.load(item.snippet).text().trim(),
  }));
}

export type SearchBackend = 'tavily' | 'serper' | 'duckduckgo' | 'wikipedia' | 'none';

export interface WebSearchOutcome {
  results: ResearchResult[];
  backend: SearchBackend;
  /** Set when a configured backend failed and a weaker one answered instead. */
  degradedFrom?: string;
}

export async function webSearch(
  query: string,
  limit = 4,
  locale: Locale = 'en'
): Promise<WebSearchOutcome> {
  const trimmed = query.trim();
  if (!trimmed) return { results: [], backend: 'none' };

  const failures: string[] = [];
  const degraded = () => (failures.length > 0 ? failures.join('; ') : undefined);
  const { backend, apiKey } = resolveSearchConfig();

  if (backend && !apiKey) {
    failures.push(
      translate(locale, '{backend} (selected in Settings but no API key is configured)', {
        backend,
      })
    );
  } else if (backend === 'tavily') {
    try {
      return {
        results: await searchWithTavily(trimmed, limit, apiKey as string, locale),
        backend: 'tavily',
      };
    } catch (err) {
      failures.push(
        translate(locale, 'Tavily ({error})', { error: (err as Error).message.slice(0, 80) })
      );
    }
  } else if (backend === 'serper') {
    try {
      return {
        results: await searchWithSerper(trimmed, limit, apiKey as string, locale),
        backend: 'serper',
        degradedFrom: degraded(),
      };
    } catch (err) {
      failures.push(
        translate(locale, 'Serper ({error})', { error: (err as Error).message.slice(0, 80) })
      );
    }
  }

  try {
    const res = await fetch('https://html.duckduckgo.com/html/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      },
      body: new URLSearchParams({ q: trimmed }).toString(),
      signal: AbortSignal.timeout(12000),
    });
    if (res.ok) {
      const html = await res.text();
      const parsed = parseDuckDuckGoHtml(html, limit, locale);
      if (parsed.length > 0) {
        return { results: parsed, backend: 'duckduckgo', degradedFrom: degraded() };
      }
      failures.push(translate(locale, 'DuckDuckGo (no parseable results)'));
    } else {
      failures.push(translate(locale, 'DuckDuckGo (HTTP {status})', { status: res.status }));
    }
  } catch (err) {
    failures.push(
      translate(locale, 'DuckDuckGo ({error})', { error: (err as Error).message.slice(0, 80) })
    );
  }

  try {
    return {
      results: await searchWikipediaFallback(trimmed, limit),
      backend: 'wikipedia',
      degradedFrom: degraded(),
    };
  } catch (err) {
    failures.push(
      translate(locale, 'Wikipedia ({error})', { error: (err as Error).message.slice(0, 80) })
    );
    return { results: [], backend: 'none', degradedFrom: degraded() };
  }
}

export async function fetchUrlContent(
  rawUrl: string,
  maxChars = 3500,
  signal?: AbortSignal,
  locale: Locale = 'en'
): Promise<BackgroundDoc> {
  const res = await fetchPublicUrl(
    rawUrl,
    {
      'User-Agent': 'Mozilla/5.0 (compatible; AgentDebate/0.1)',
      Accept: 'text/html, text/plain, application/json',
      'Accept-Encoding': 'gzip, deflate, br',
    },
    signal,
    locale
  );

  const finalUrl = res.url;
  const parsed = new URL(finalUrl);

  if (res.status < 200 || res.status >= 300) {
    throw new Error(
      translate(locale, 'HTTP {status} fetching {url}', { status: res.status, url: finalUrl })
    );
  }

  const contentType = res.headers.get('content-type') || '';

  if (contentType.includes('application/json') || contentType.includes('text/plain')) {
    return {
      url: finalUrl,
      title: parsed.hostname + parsed.pathname,
      content: res.body.replace(/\s+/g, ' ').trim().slice(0, maxChars),
    };
  }

  const $ = cheerio.load(res.body);
  $('script, style, noscript, nav, footer, header, iframe, svg').remove();
  const title = $('title').first().text().trim() || parsed.hostname;
  const mainText = ($('main, article').first().text() || $('body').text())
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);

  return {
    url: finalUrl,
    title,
    content: mainText || translate(locale, 'No readable text extracted from page.'),
  };
}

export async function loadScenarioUrls(
  urls: string[],
  signal?: AbortSignal,
  locale: Locale = 'en'
): Promise<BackgroundDoc[]> {
  const cleanUrls = urls.map((u) => u.trim()).filter(Boolean).slice(0, 5);
  const docs: BackgroundDoc[] = [];

  for (const url of cleanUrls) {
    try {
      const doc = await fetchUrlContent(url, 3000, signal, locale);
      docs.push(doc);
    } catch (err) {
      // A pause must not be reported as a failed reference fetch.
      if (signal?.aborted) throw err;
      docs.push({
        url,
        title: url,
        content: translate(locale, 'Failed to fetch reference URL: {message}', {
          message: (err as Error).message,
        }),
      });
    }
  }

  return docs;
}
