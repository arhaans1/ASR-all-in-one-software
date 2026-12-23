/**
 * Addresses only scanners ask for (WordPress, PHP, leaked settings files), on every host the app serves. The proxy answers
 * them with a plain 404 before anything else runs: on the app's own address they used to be sent to /login, which each
 * scanner then loaded, starting a page function for every guess.
 *
 * Nothing the app has can match: no address of its own ends in a script extension or has a part starting with a dot
 * (except /.well-known/). On clients' domains `/wp-admin` on its own is left alone (one word is a possible page address).
 */
const SCRIPT = /\.(?:php\d?|phtml|phar|aspx?|ashx|asmx|jspx?|cgi)(?:\/|$)/i;
const DOT_FILE = /\/\.(?!well-known(?:\/|$))[^/]/i;
const WORDPRESS = /^\/+(?:[^/]+\/+){0,3}(?:wp-(?:admin|login|json|config|cron|includes)|xmlrpc)(?:\/|\.)/i;
// A client who moved here from WordPress may redirect old /wp-content/… links on their domain; the app never had any.
const WORDPRESS_ON_APP = /^\/+(?:[^/]+\/+){0,3}(?:wp-(?:admin|login|content|json)|wordpress)(?:[/.]|$)/i;
/** Addresses that carry a file's own name or a page's own address, which can look like anything. */
const NAMED = /^\/(?:\.well-known|cdn|api\/attachments)\//;

export function isBotProbe(pathname: string, onAppHost = false): boolean {
  if (NAMED.test(pathname)) return false;
  return SCRIPT.test(pathname) || DOT_FILE.test(pathname) || WORDPRESS.test(pathname) || (onAppHost && WORDPRESS_ON_APP.test(pathname));
}
