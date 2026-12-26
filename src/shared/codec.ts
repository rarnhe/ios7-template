// Pure ES5-safe codecs and sanitizers (zero platform or Node dependencies).

var B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function encodeUtf8Base64(text: string): string {
  var bytes: number[] = [];
  for (var i = 0; i < text.length; i++) {
    var code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      var low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  var out = '';
  for (var j = 0; j < bytes.length; j += 3) {
    var a = bytes[j];
    var b = j + 1 < bytes.length ? bytes[j + 1] : 0;
    var c = j + 2 < bytes.length ? bytes[j + 2] : 0;
    var triple = (a << 16) | (b << 8) | c;
    out += B64_CHARS.charAt((triple >> 18) & 63);
    out += B64_CHARS.charAt((triple >> 12) & 63);
    out += j + 1 < bytes.length ? B64_CHARS.charAt((triple >> 6) & 63) : '=';
    out += j + 2 < bytes.length ? B64_CHARS.charAt(triple & 63) : '=';
  }
  return out;
}

export function decodeBase64Utf8(b64: string): string {
  var clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  var bytes: number[] = [];
  for (var i = 0; i < clean.length; i += 4) {
    var c1 = B64_CHARS.indexOf(clean.charAt(i));
    var c2 = B64_CHARS.indexOf(clean.charAt(i + 1));
    var c3Char = clean.charAt(i + 2);
    var c4Char = clean.charAt(i + 3);
    var c3 = c3Char === '=' ? 0 : B64_CHARS.indexOf(c3Char);
    var c4 = c4Char === '=' ? 0 : B64_CHARS.indexOf(c4Char);
    if (c1 < 0 || c2 < 0) break;
    var triple = (c1 << 18) | (c2 << 12) | (c3 << 6) | c4;
    bytes.push((triple >> 16) & 255);
    if (c3Char && c3Char !== '=') bytes.push((triple >> 8) & 255);
    if (c4Char && c4Char !== '=') bytes.push(triple & 255);
  }
  var out = '';
  for (var k = 0; k < bytes.length; ) {
    var b0 = bytes[k++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && k < bytes.length) {
      var b1 = bytes[k++];
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && k + 1 < bytes.length) {
      var e1 = bytes[k++];
      var e2 = bytes[k++];
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((e1 & 0x3f) << 6) | (e2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && k + 2 < bytes.length) {
      var f1 = bytes[k++];
      var f2 = bytes[k++];
      var f3 = bytes[k++];
      var cp = ((b0 & 0x07) << 18) | ((f1 & 0x3f) << 12) | ((f2 & 0x3f) << 6) | (f3 & 0x3f);
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

export function parseQueryParam(query: string, key: string): string {
  var raw = query.charAt(0) === '?' ? query.slice(1) : query;
  if (!raw) return '';
  var parts = raw.split('&');
  for (var i = 0; i < parts.length; i++) {
    var eq = parts[i].indexOf('=');
    var k = eq >= 0 ? parts[i].slice(0, eq) : parts[i];
    if (safeDecodeURIComponent(k) === key) {
      var v = eq >= 0 ? parts[i].slice(eq + 1) : '';
      return safeDecodeURIComponent(v.replace(/\+/g, ' '));
    }
  }
  return '';
}

function safeDecodeURIComponent(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch (_err) {
    return input;
  }
}

export function sanitizeFileName(raw: string): string {
  var trimmed = raw.replace(/^\s+|\s+$/g, '');
  var lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  var base = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
  var cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '');
  if (!cleaned) return '';
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i.test(cleaned)) {
    cleaned = '_' + cleaned;
  }
  return cleaned;
}

export function joinPosixPath(base: string, child: string): string {
  var cleanBase = base.replace(/\/+$/, '');
  var cleanChild = child.replace(/^\/+/, '');
  return cleanBase + '/' + cleanChild;
}
