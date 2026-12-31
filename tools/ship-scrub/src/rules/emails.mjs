import { findMatches } from '../ranges.mjs';

const EMAIL = /(?<![\w.%+-])[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}(?![\w-])/g;

// Domains reserved for documentation and testing (RFC 2606 and RFC 6761).
const RESERVED_DOMAIN = /(?:^|\.)(?:example\.(?:com|org|net)|example|test|invalid|localhost)$/i;

// "logo@2x.png" and "app@1.2.js" are file names, not addresses.
const FILE_NAME_ENDING = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|css|js|mjs|cjs|ts|tsx|jsx|json|map|woff2?|ttf|otf|mp4|webm)$/i;

export const emailsRule = {
  id: 'emails',
  enabledByDefault: true,
  description:
    'Email addresses. Addresses at example.com, example.org, example.net and the .example, .test, .invalid and .localhost domains are ignored, as are git@ SSH remotes.',
  example: '<!-- questions: alex.doe@mailbox.dev -->',
  scan: ({ text }) =>
    findMatches(EMAIL, text)
      .filter((match) => isReportableAddress(match.text))
      .map((match) => ({ ...match, check: 'address' })),
};

function isReportableAddress(address) {
  const [localPart, domain] = address.split('@');
  if (RESERVED_DOMAIN.test(domain) || FILE_NAME_ENDING.test(domain)) return false;
  return localPart.toLowerCase() !== 'git';
}
