// Where "Help" points. The how-to guide lives on the public project site so
// it can be updated without redeploying every family's install. Each section
// has an anchor, so a page can deep-link with helpUrl('store').
export const HELP_URL = 'https://www.roosthq.org/guide.html';
export function helpUrl(section?: string): string {
  return section ? `${HELP_URL}#${section}` : HELP_URL;
}
