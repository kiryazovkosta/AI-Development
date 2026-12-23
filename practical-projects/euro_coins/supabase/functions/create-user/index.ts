// Supabase Edge Function: lets an Administrator create a new user without losing their own session.
// Deploy: npx supabase functions deploy create-user --project-ref <project-ref>
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

/**
 * The project's default API key of a kind. Prefers the new keys (Supabase retires the legacy
 * anon / service_role keys in early 2027), which the platform provides as JSON maps by name,
 * and falls back to the legacy key while the project still has it.
 */
function apiKey(kind: 'publishable' | 'secret'): string {
  const keys = Deno.env.get(kind === 'publishable' ? 'SUPABASE_PUBLISHABLE_KEYS' : 'SUPABASE_SECRET_KEYS');
  if (keys) {
    try {
      const value = (JSON.parse(keys) as Record<string, string>)['default'];
      if (value) return value;
    } catch {
      // Malformed value: use the legacy key below
    }
  }
  const legacy = Deno.env.get(kind === 'publishable' ? 'SUPABASE_ANON_KEY' : 'SUPABASE_SERVICE_ROLE_KEY');
  if (!legacy) throw new Error(`No ${kind} API key is available to this function`);
  return legacy;
}

/** Same rules as src/app/utils/password.utils.ts */
const PASSWORD_RULES = [/^.{8,}$/s, /[a-z]/, /[A-Z]/, /[0-9]/, /[!@#$%^&*()_+\-=[\]{};'\\:"|<>?,./`~]/];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  const url = Deno.env.get('SUPABASE_URL')!;

  // 1. Check the caller is an Administrator (is_admin() runs as the caller)
  // The caller's own session JWT (verify_jwt stays on) decides what this client may do
  const callerClient = createClient(url, apiKey('publishable'), {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  });
  const { data: isAdmin, error: roleError } = await callerClient.rpc('is_admin');
  if (roleError || !isAdmin) {
    return json({ code: 'forbidden', message: 'Only administrators can create users.' }, 403);
  }

  // 2. Validate input
  const { email, password, displayName, phone } = await req.json().catch(() => ({}));
  if (!email || !password || !displayName) {
    return json(
      { code: 'validation_failed', message: 'Email, password and display name are required.' },
      400
    );
  }

  if (typeof password !== 'string' || !PASSWORD_RULES.every((rule) => rule.test(password))) {
    return json(
      {
        code: 'weak_password',
        message:
          'The password needs at least 8 characters, with a lowercase letter, an uppercase letter, a digit and a symbol.',
      },
      422
    );
  }

  // 3. Create the user with the secret key (only available on the server)
  const admin = createClient(url, apiKey('secret'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { display_name: displayName, phone: phone || null },
  });
  if (error) {
    return json({ code: error.code ?? 'unknown', message: error.message }, error.status ?? 400);
  }

  // The on_auth_user_created trigger creates the profile and assigns the Member role
  return json({ id: data.user.id, email: data.user.email }, 201);
});
