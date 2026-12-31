import { findMatches, isInsideRanges } from '../ranges.mjs';

const SCHEME = String.raw`\b[a-z][a-z0-9+.-]*:\/\/`;
const LOOPBACK_HOST = String.raw`(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])`;
const HOST_END = String.raw`(?![\w-]|\.\w)`;
const PORT = String.raw`(?::\d{1,5})?`;

// Loopback addresses count when they are the host of a URL or carry a port.
// A bare 'localhost' in code is usually a hostname check, so it counts only
// inside a comment.
const LOOPBACK_URL_OR_PORT = new RegExp(
  `${SCHEME}${LOOPBACK_HOST}${HOST_END}${PORT}|(?<![\\w.-])(?:localhost|127(?:\\.\\d{1,3}){3}):\\d{1,5}\\b`,
  'gi',
);
const LOOPBACK_WORD = /(?<![\w.-])(?:localhost|127(?:\.\d{1,3}){3})(?![\w-]|\.\w)/gi;

// RFC 1918 private ranges, link-local, and the 100.64.0.0/10 range that
// Tailscale and carrier-grade NAT use.
const PRIVATE_IPV4 = new RegExp(
  String.raw`(?<![\w.-])(?:10(?:\.\d{1,3}){3}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|192\.168(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2})(?![\w-]|\.\d)`,
  'g',
);
const TAILNET_HOST = /(?<![\w-])(?:[a-z0-9-]+\.)+ts\.net\b/gi;

// Names such as "nas.local" are only matched as URL hosts: "this.local" in
// code would otherwise be a finding.
const LOCAL_DOMAIN_URL = new RegExp(
  `${SCHEME}(?:[a-z0-9-]+\\.)+(?:local|internal|lan|localdomain|home\\.arpa)${HOST_END}${PORT}`,
  'gi',
);

const ANY_URL = /\b[a-z][a-z0-9+.-]*:\/\/[^/\s"'`<>?#)\]]+([^\s"'`<>)\]]*)/dgi;

export const privateHostsRule = {
  id: 'private-hosts',
  enabledByDefault: true,
  description:
    'localhost and loopback URLs, private-network and link-local IP addresses, tailnet (*.ts.net) and .local/.internal hosts.',
  example: 'fetch("http://localhost:3000/api/orders")',
  scan(context) {
    const { text } = context;
    const comments = context.commentRanges;
    const findings = [
      ...tag(findMatches(LOOPBACK_URL_OR_PORT, text), 'loopback'),
      ...tag(findMatches(LOOPBACK_WORD, text), 'loopback').filter((m) => isInsideRanges(m.start, comments)),
      ...tag(findMatches(PRIVATE_IPV4, text), 'private-ip'),
      ...tag(findMatches(TAILNET_HOST, text), 'tailnet'),
      ...tag(findMatches(LOCAL_DOMAIN_URL, text), 'local-domain'),
    ];
    const documentationPaths = urlPathRanges(text);
    return findings.filter((finding) => !isInsideRanges(finding.start, documentationPaths));
  },
};

function tag(matches, check) {
  return matches.map((match) => ({ ...match, check }));
}

// The path and query of a URL are where documentation links mention these
// hosts (https://example.com/guides/localhost-setup); they are not findings.
function urlPathRanges(text) {
  return Array.from(text.matchAll(ANY_URL), (match) => {
    const [start, end] = match.indices[1];
    return { start, end };
  });
}
