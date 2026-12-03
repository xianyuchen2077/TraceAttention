'use strict';

function resolveVisionEndpoint(input, protocol) {
  if (typeof input !== 'string' || input.length > 2048 ||
      !/^https:\/\/[^/@]+(?:\/(?!\/)|$)/i.test(input) || /[?#\\\s\x00-\x1f\x7f]/.test(input)) {
    return {error:'endpoint'};
  }
  let url;
  try { url = new URL(input); } catch { return {error:'endpoint'}; }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.pathname.startsWith('//'))
    return {error:'endpoint'};
  if (protocol !== 'anthropic' && protocol !== 'openai') return {error:'protocol'};

  const route = protocol === 'anthropic' ? 'messages' : 'chat/completions';
  if (url.pathname === '/') {
    // Only an actual root address is shorthand. Do not reinterpret paths such as /api/..
    if (!/^https:\/\/[^/]+\/?$/i.test(input)) return {error:'endpoint'};
    url.pathname = '/v1/' + route;
  } else if (/\/v1\/?$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/$/, '') + '/' + route;
  } else if ((protocol === 'openai' && /\/v1\/messages\/?$/.test(url.pathname)) ||
             (protocol === 'anthropic' && /\/v1\/chat\/completions\/?$/.test(url.pathname))) {
    return {error:'protocol_mismatch'};
  }
  return url.href.length <= 2048 ? {endpoint:url.href} : {error:'endpoint'};
}

if (typeof module === 'object') module.exports = {resolveVisionEndpoint};
