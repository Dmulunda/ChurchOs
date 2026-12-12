// church-domain: a church's own web address (saas sql/183).
//
// Called by the church's super admin from Settings -> Church logo & info.
//   { action: 'set', domain }  saves tenants.custom_domain (as the caller,
//                              so RLS and the normalize trigger apply) and,
//                              when Cloudflare is set up, connects
//                              www.<domain> on ChurchOnPoint's zone (and
//                              removes the church's previous domain there)
//   { action: 'status' }       whether www.<domain> is live yet
// Answers { status: 'active' | 'pending' | 'missing' | 'not_configured'
// | 'none', hostname } or { error }.
//
// Cloudflare for SaaS (cloudflare/church-domains/README.md): secrets
// CLOUDFLARE_API_TOKEN (Zone > SSL and Certificates: Edit, on the
// churchonpoint.com zone) and CLOUDFLARE_ZONE_ID. Without them the domain
// is still saved and the answer is 'not_configured': the platform owner
// adds the hostname in Cloudflare by hand.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const CF_TOKEN = Deno.env.get('CLOUDFLARE_API_TOKEN') || '';
const CF_ZONE = Deno.env.get('CLOUDFLARE_ZONE_ID') || '';
const CF = `https://api.cloudflare.com/client/v4/zones/${CF_ZONE}/custom_hostnames`;
const cfHeaders = { Authorization: `Bearer ${CF_TOKEN}`, 'Content-Type': 'application/json' };

// deno-lint-ignore no-explicit-any
async function cfFind(hostname: string): Promise<any | null> {
  const res = await fetch(`${CF}?hostname=${encodeURIComponent(hostname)}`, { headers: cfHeaders });
  const body = await res.json().catch(() => null);
  return body?.result?.[0] || null;
}

// deno-lint-ignore no-explicit-any
function statusOf(h: any): string {
  if (!h) return 'missing';
  return h.status === 'active' && h.ssl?.status === 'active' ? 'active' : 'pending';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const authHeader = req.headers.get('Authorization') || '';
  const asUser = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
  });
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const [{ data: tenantId }, { data: isAdmin }] = await Promise.all([
    asUser.rpc('current_tenant_id'), asUser.rpc('is_super_admin'),
  ]);
  if (!tenantId || isAdmin !== true) return json({ error: 'forbidden' }, 403);

  const body = await req.json().catch(() => ({}));
  const { data: before } = await admin.from('tenants').select('custom_domain').eq('id', tenantId).single();
  let domain: string | null = before?.custom_domain || null;

  if (body?.action === 'set') {
    const raw = typeof body.domain === 'string' ? body.domain.slice(0, 300) : '';
    const { data: saved, error } = await asUser.from('tenants').update({ custom_domain: raw.trim() || null })
      .eq('id', tenantId).select('custom_domain').single();
    if (error) {
      const code = error.code === '23505' ? 'taken'
        : /reserved_domain/.test(error.message) ? 'reserved'
        : /invalid_domain/.test(error.message) ? 'invalid' : 'failed';
      return json({ error: code, message: code === 'failed' ? error.message : undefined }, 400);
    }
    domain = saved?.custom_domain || null;
    if (CF_TOKEN && CF_ZONE) {
      const old = before?.custom_domain || null;
      if (old && old !== domain) {
        const prev = await cfFind(`www.${old}`).catch(() => null);
        if (prev?.id) await fetch(`${CF}/${prev.id}`, { method: 'DELETE', headers: cfHeaders }).catch(() => {});
      }
      if (domain && !(await cfFind(`www.${domain}`).catch(() => null))) {
        await fetch(CF, {
          method: 'POST', headers: cfHeaders,
          body: JSON.stringify({ hostname: `www.${domain}`, ssl: { method: 'http', type: 'dv' } }),
        }).catch(() => {});
      }
    }
  }

  if (!domain) return json({ status: 'none', hostname: null });
  const hostname = `www.${domain}`;
  if (!CF_TOKEN || !CF_ZONE) return json({ status: 'not_configured', hostname });
  try {
    return json({ status: statusOf(await cfFind(hostname)), hostname });
  } catch (_e) {
    return json({ status: 'pending', hostname });
  }
});
