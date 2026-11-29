// Links that open the iOS app name a page of the same site. With the app's own scheme
// (the widget's `orangedust://review`) the link's host and path are the page's path; a
// path ('/review', a reminder's) or a web link is followed only on the site the app
// has loaded.

/** The in-app path a link names ('/review'), or null when it is not one of ours. */
export function appPathFor(link, origin) {
  if (typeof link !== 'string' || !link) return null;
  let url;
  try {
    url = new URL(link, origin || undefined);
  } catch {
    return null;
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    return origin && url.origin === origin ? `${url.pathname}${url.search}${url.hash}` : null;
  }
  // scheme://host/rest → /host/rest (a custom scheme has no origin of its own).
  if (url.protocol !== 'orangedust:' || url.host === 'auth') return null;
  const path = `/${[url.host, url.pathname.replace(/^\/+/, '')].filter(Boolean).join('/')}`;
  return `${path}${url.search}${url.hash}`;
}

