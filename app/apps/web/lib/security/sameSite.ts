// "Is this address still on that website?" One rule for the pages a member adds and for the redirects we follow: the same
// host (www. or not), or a host under it. Nothing counts as "under" a shared ending such as co.uk or a hosting platform,
// where every name belongs to someone else. Going up (blog.example.com to example.com) or across is another host: on a
// platform that is somebody else's page, and the member can always paste the address it ends on.

// Second-level names that registries of two-letter countries sell under (co.uk, com.au, ac.nz).
const SHARED_SECOND = new Set("ac asn asso co com edu gen go gob gouv gov gv id info ltd me med mil ne net nhs nic nom or org plc police sch school web".split(" "));
// Platforms that give each customer a name under their own.
const PLATFORMS = new Set((
  "blogspot.com wordpress.com wpcomstaging.com wixsite.com wixstudio.com squarespace.com weebly.com webflow.io framer.website framer.app framer.ai carrd.co " +
  "myshopify.com substack.com medium.com tumblr.com ghost.io notion.site super.site strikingly.com jimdosite.com jimdofree.com godaddysites.com wpengine.com " +
  "github.io gitlab.io vercel.app now.sh netlify.app netlify.com pages.dev workers.dev web.app firebaseapp.com appspot.com run.app cloudfunctions.net herokuapp.com " +
  "azurewebsites.net azurestaticapps.net cloudfront.net amazonaws.com amplifyapp.com onrender.com fly.dev surge.sh replit.app replit.dev lovable.app deno.dev " +
  "kajabi.com mykajabi.com teachable.com thinkific.com podia.com clickfunnels.com typepad.com livejournal.com neocities.org bravesites.com site123.me yolasite.com"
).split(" "));

const plain = (host: string) => host.toLowerCase().replace(/\.$/, "");
/** The host a member means by their site: lower case, without a final dot or a leading www. */
export const siteOf = (host: string) => plain(host).replace(/^www\./, "");

/** True for an ending that many owners share, so names under it are not one site. */
export function isSharedSuffix(host: string): boolean {
  const h = plain(host), labels = h.split(".");
  if (labels.length < 2) return true;
  return PLATFORMS.has(h) || (labels.length === 2 && labels[1].length === 2 && SHARED_SECOND.has(labels[0]));
}

/** Is `host` the website `site`, or a host under it? */
export function onSite(host: string, site: string): boolean {
  const h = siteOf(host), s = siteOf(site);
  if (!h || !s) return false;
  return h === s || (h.endsWith(`.${s}`) && !isSharedSuffix(s));
}
