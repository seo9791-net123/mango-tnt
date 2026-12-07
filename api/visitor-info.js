const KO_REGION_NAMES =
  typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
    ? new Intl.DisplayNames(['ko'], { type: 'region' })
    : null;

function countryCodeToFlagEmoji(code) {
  const cCode = String(code || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cCode)) return '🌐';
  return String.fromCodePoint(...cCode.split('').map((ch) => 127397 + ch.charCodeAt(0)));
}

function getKoreanCountryName(code, fallbackName) {
  const cCode = String(code || '').trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(cCode) && KO_REGION_NAMES) {
    try {
      const name = KO_REGION_NAMES.of(cCode);
      if (name && name !== cCode) return name;
    } catch {
      // ignore
    }
  }
  return fallbackName || cCode || '';
}

function normalizeIp(raw) {
  if (!raw) return '';
  let ip = String(raw).split(',')[0].trim();
  if (!ip) return '';
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  // Strip IPv4 port if present (e.g. 1.2.3.4:5678)
  if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(ip)) {
    ip = ip.split(':')[0];
  }
  // Strip bracketed IPv6 with port (e.g. [2001:db8::1]:443)
  const bracketMatch = ip.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketMatch) {
    ip = bracketMatch[1];
  }
  return ip.trim();
}

function isPublicIp(ip) {
  if (!ip) return false;
  const lower = ip.toLowerCase();
  if (
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower === '::' ||
    lower === 'localhost'
  ) {
    return false;
  }

  // IPv4 private / reserved checks
  const ipv4Parts = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Parts) {
    const a = Number(ipv4Parts[1]);
    const b = Number(ipv4Parts[2]);
    const c = Number(ipv4Parts[3]);
    const d = Number(ipv4Parts[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 169 && b === 254) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    return true;
  }

  // IPv6 link-local / unique-local checks
  if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
    return false;
  }

  return lower.includes(':');
}

function safeDecodeHeader(val) {
  if (!val) return '';
  const str = String(val).trim();
  if (!str) return '';
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  try {
    const headers = req.headers || {};
    const candidates = [
      headers['x-real-ip'],
      headers['x-forwarded-for'],
      headers['x-vercel-forwarded-for'],
      headers['cf-connecting-ip'],
      req.socket?.remoteAddress,
    ];

    let ip = '';
    for (const candidate of candidates) {
      if (!candidate) continue;
      const parts = String(candidate).split(',');
      for (const part of parts) {
        const cleaned = normalizeIp(part);
        if (isPublicIp(cleaned)) {
          ip = cleaned;
          break;
        }
      }
      if (ip) break;
    }

    let countryCode = safeDecodeHeader(headers['x-vercel-ip-country']).toUpperCase();
    let city = safeDecodeHeader(headers['x-vercel-ip-city']);
    let countryName = countryCode ? getKoreanCountryName(countryCode, '') : '';
    let source = ip ? 'headers' : 'none';

    if (headers['x-vercel-ip-country'] || headers['x-vercel-ip-city']) {
      source = 'vercel-headers';
    }

    // If we have a real public IP from headers (e.g. Cloud Run / reverse proxy) without Vercel geo headers,
    // enrich country and city cleanly on the server.
    if (ip && (!countryCode || !city)) {
      try {
        const geoRes = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}`, {
          signal: AbortSignal.timeout(2500),
        });
        if (geoRes.ok) {
          const geoData = await geoRes.json();
          if (geoData && geoData.success !== false) {
            if (!countryCode && geoData.country_code) {
              countryCode = String(geoData.country_code).trim().toUpperCase();
            }
            if (!countryName && (countryCode || geoData.country)) {
              countryName = getKoreanCountryName(countryCode, geoData.country || '');
            }
            if (!city && geoData.city) {
              city = String(geoData.city).trim();
            }
            source = source === 'vercel-headers' ? 'vercel-headers+geo' : 'server-geo';
          }
        }
      } catch {
        // Ignore enrichment timeout; client 3-tier fallback will handle if needed
      }
    }

    const flag = countryCode ? countryCodeToFlagEmoji(countryCode) : '';
    const country = countryName ? `${flag || '🌐'} ${countryName}` : '';

    res.status(200).json({
      success: true,
      ip,
      countryCode,
      countryName,
      country,
      city,
      source,
    });
  } catch {
    res.status(200).json({
      success: false,
      ip: '',
      countryCode: '',
      countryName: '',
      country: '',
      city: '',
      source: 'error',
    });
  }
}
