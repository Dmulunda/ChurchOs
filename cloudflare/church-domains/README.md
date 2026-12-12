# Church domains (a church's own web address)

A church can open its ChurchOnPoint website on its own domain, for example
`www.gracechurch.ca`, with exactly the same content as
`www.churchonpoint.com/<church>`. Database and app side: `sql/saas_platform/183_church_custom_domain.sql`,
`supabase/functions/church-domain`, `js/churchContext.js`.

GitHub Pages can only serve one domain (www.churchonpoint.com), so church
domains go through Cloudflare for SaaS, which gives each church domain its
own free HTTPS certificate. The first 100 church domains are free, then
US$0.10 per domain per month (Cloudflare's price list).

## One-time setup (platform owner)

1. **Put churchonpoint.com on Cloudflare** (free plan): add the site in
   Cloudflare and change the nameservers at your registrar to the two
   Cloudflare gives you. Keep the existing `www` record (GitHub Pages)
   as it is.
2. **Fallback origin.** DNS → add `AAAA  sites  100::` (Proxied, orange
   cloud). SSL/TLS → Custom Hostnames → Enable Cloudflare for SaaS →
   Fallback Origin = `sites.churchonpoint.com`.
3. **Worker.** Workers & Pages → Create → Worker named `church-domains`,
   paste `worker.js`, Deploy. Then on the churchonpoint.com zone:
   Workers Routes → Add route `*/*` → worker `church-domains`.
   (The worker passes ChurchOnPoint's own addresses straight through.)
4. **Automatic connection.** Create an API token (My Profile → API Tokens
   → Custom token) with *Zone · SSL and Certificates · Edit* on
   churchonpoint.com. In Supabase (project towlqbxvhftzjfrtepsy) → Edge
   Functions → Secrets add `CLOUDFLARE_API_TOKEN` (the token) and
   `CLOUDFLARE_ZONE_ID` (Overview page of the zone, right column).
   Never put the token in the code.

Until step 4 is done a church can still save its domain; it shows
"Saved, ChurchOnPoint connects your address", and you add it by hand in
SSL/TLS → Custom Hostnames (`www.<domain>`).

## What each church does

Settings → Church logo & info → *Your own web address*: enter
`www.theirchurch.org`, Save, then at their domain provider add

| Type  | Name | Value                    |
|-------|------|--------------------------|
| CNAME | www  | sites.churchonpoint.com  |

and forward the bare domain (`theirchurch.org`) to `www.theirchurch.org`.
The status line turns to "Live" once Cloudflare has issued the
certificate (usually within an hour).

Sign-in and account creation links on a church domain go to
www.churchonpoint.com, where accounts live.
