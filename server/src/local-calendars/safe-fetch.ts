import * as dns from 'dns';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';

// Downloads a text file from a URL a user typed in, without letting that URL reach
// into the server's own network. The address is checked at connect time (not just
// before), so a name that later resolves somewhere else cannot sneak past, and every
// redirect is checked the same way.
//
// Set ICS_ALLOW_PRIVATE=1 to allow addresses on a private network, for a calendar
// served from the same LAN (Nextcloud, Radicale, ...).

const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 4;

export class FetchRefused extends Error {}

function allowPrivate() {
  return process.env.ICS_ALLOW_PRIVATE === '1';
}

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0 && c === 0) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    if (mapped) return isPrivateAddress(mapped[1]);
    // The URL parser rewrites ::ffff:127.0.0.1 as ::ffff:7f00:1.
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v);
    if (hex) {
      const hi = parseInt(hex[1], 16);
      const lo = parseInt(hex[2], 16);
      return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || /^fe[89ab]/.test(v) || v.startsWith('ff') || v.startsWith('64:ff9b');
  }
  return true;
}

// Plain-language failure for an address the server must not call.
const NOT_ALLOWED = 'That address points inside the server\'s own network, so it was not fetched';

// calendar apps hand out webcal:// links; it is just https:// underneath.
export function normalizeFeedUrl(raw: string): URL {
  let t = raw.trim();
  if (/^webcals?:\/\//i.test(t)) t = t.replace(/^webcals?:/i, 'https:');
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    throw new FetchRefused('That does not look like a web address');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new FetchRefused('Use a link that starts with https:// or webcal://');
  if (u.username || u.password) throw new FetchRefused('Remove the user name and password from the link');
  return u;
}

function guardedLookup(
  hostname: string,
  options: dns.LookupOptions,
  cb: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void,
) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err, '', 4);
    const list = addrs as dns.LookupAddress[];
    if (!allowPrivate() && list.some((a) => isPrivateAddress(a.address))) {
      return cb(new FetchRefused(NOT_ALLOWED) as NodeJS.ErrnoException, '', 4);
    }
    if (options.all) return cb(null, list);
    return cb(null, list[0].address, list[0].family);
  });
}

function once(url: URL): Promise<{ status: number; location: string | null; body: Buffer }> {
  return new Promise((resolve, reject) => {
    if (net.isIP(url.hostname.replace(/^\[|\]$/g, '')) && !allowPrivate() && isPrivateAddress(url.hostname.replace(/^\[|\]$/g, ''))) {
      return reject(new FetchRefused(NOT_ALLOWED));
    }
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      url,
      {
        method: 'GET',
        lookup: guardedLookup as never,
        timeout: TIMEOUT_MS,
        headers: { 'user-agent': 'RoostHQ-calendar-sync', accept: 'text/calendar, text/plain;q=0.8, */*;q=0.5', 'accept-encoding': 'identity' },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({ status, location: (res.headers.location as string) ?? null, body: Buffer.alloc(0) });
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_BYTES) {
            req.destroy(new FetchRefused('That calendar file is larger than 5 MB'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => resolve({ status, location: null, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('The calendar took too long to answer')));
    req.on('error', reject);
    req.end();
  });
}

// webcal:// started life as "plain http"; most services now mean https, but a few
// small servers still do not speak it. Try https first, then fall back to http.
export async function fetchText(raw: string): Promise<string> {
  const first = normalizeFeedUrl(raw);
  const plainWebcal = /^webcal:\/\//i.test(raw.trim());
  try {
    return await fetchFollowing(first);
  } catch (e) {
    if (plainWebcal && /EPROTO|SSL|ECONNREFUSED|ECONNRESET|ERR_TLS|wrong version/i.test(`${(e as { code?: string }).code ?? ''} ${(e as Error).message}`)) {
      const http = new URL(first.toString());
      http.protocol = 'http:';
      return fetchFollowing(http);
    }
    throw e;
  }
}

async function fetchFollowing(start: URL): Promise<string> {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const r = await once(url);
    if (r.status >= 300 && r.status < 400) {
      if (!r.location) throw new Error('The calendar link redirected nowhere');
      url = normalizeFeedUrl(new URL(r.location, url).toString());
      continue;
    }
    if (r.status === 404 || r.status === 410) throw new Error('That calendar link no longer exists (404). It may have been unshared');
    if (r.status === 401 || r.status === 403) throw new Error(`The calendar refused access (${r.status}). The link may need to be public`);
    if (r.status < 200 || r.status >= 300) throw new Error(`The calendar server answered ${r.status}`);
    return r.body.toString('utf8');
  }
  throw new Error('The calendar link redirected too many times');
}
