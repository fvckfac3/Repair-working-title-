import { createClient } from 'npm:@supabase/supabase-js@2';
import { createDeleteAccountHandler } from './handler.mjs';

// Disabled until the deployed Auth/DB, external data, and recovery workflow are
// audited and integration-tested. Never expose this key to the application.
const enabled = Deno.env.get('ACCOUNT_DELETION_ENABLED') === 'true';
const url = Deno.env.get('SUPABASE_URL');
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

Deno.serve(createDeleteAccountHandler({
  enabled: enabled && Boolean(url && serviceKey),
  createAdminClient: () => createClient(url!, serviceKey!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }),
}));
