export interface ProviderRegistryEntry {
  id: string;
  label: string;
  authMode: 'oauth2_read_only' | 'bearer_token' | 'api_key' | 'database_url' | 'planned';
  envVarsRequired: string[];
  verifiedReadOnlyProbeAvailable: boolean;
  requiresAdultAccount: boolean;
  reconnectGuidance: string;
  truthfulCapabilityNote: string;
}

/**
 * Truthful provider registry declaring actual implemented capabilities,
 * required environment variables (names only — never values), and
 * whether an authorised adult-owned account is required.
 */
export const PROVIDER_REGISTRY: Record<string, ProviderRegistryEntry> = {
  gmail: {
    id: 'gmail',
    label: 'Gmail',
    authMode: 'oauth2_read_only',
    envVarsRequired: ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET'],
    verifiedReadOnlyProbeAvailable: false,
    requiresAdultAccount: true,
    reconnectGuidance: 'Configure Google OAuth client credentials and authorise the read-only gmail.readonly scope via OAuth Begin.',
    truthfulCapabilityNote: 'OAuth lifecycle implemented (mock-tested). Sending emails is disabled in v0.4.',
  },
  whatsapp: {
    id: 'whatsapp',
    label: 'WhatsApp Business',
    authMode: 'bearer_token',
    envVarsRequired: [],
    verifiedReadOnlyProbeAvailable: false,
    requiresAdultAccount: true,
    reconnectGuidance: 'Requires an authorised adult-owned Meta Business & WhatsApp Cloud API account. No live probe endpoint wired yet.',
    truthfulCapabilityNote: 'Vault descriptor only; live WhatsApp Cloud API connector is not yet implemented.',
  },
  google_calendar: {
    id: 'google_calendar',
    label: 'Google Calendar',
    authMode: 'oauth2_read_only',
    envVarsRequired: ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET'],
    verifiedReadOnlyProbeAvailable: false,
    requiresAdultAccount: true,
    reconnectGuidance: 'Configure Google OAuth client credentials and authorise calendar.readonly scope.',
    truthfulCapabilityNote: 'OAuth lifecycle implemented (mock-tested). Event creation/writes disabled in v0.4.',
  },
  metricool: {
    id: 'metricool',
    label: 'Metricool',
    authMode: 'bearer_token',
    envVarsRequired: [],
    verifiedReadOnlyProbeAvailable: false,
    requiresAdultAccount: true,
    reconnectGuidance: 'Requires Metricool API token stored in vault. Automated health probe not wired until verified API docs are attached.',
    truthfulCapabilityNote: 'Vault descriptor only; publishing is disabled.',
  },
  meta_ads: {
    id: 'meta_ads',
    label: 'Meta Advertising',
    authMode: 'oauth2_read_only',
    envVarsRequired: ['META_APP_ID', 'META_APP_SECRET'],
    verifiedReadOnlyProbeAvailable: false,
    requiresAdultAccount: true,
    reconnectGuidance: 'Requires an adult-authorised Meta ad account and OAuth app credentials with ads_read scope.',
    truthfulCapabilityNote: 'OAuth lifecycle implemented (mock-tested). Budget increases and ad writes are strictly blocked.',
  },
  google_ads: {
    id: 'google_ads',
    label: 'Google Advertising',
    authMode: 'oauth2_read_only',
    envVarsRequired: ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET'],
    verifiedReadOnlyProbeAvailable: false,
    requiresAdultAccount: true,
    reconnectGuidance: 'Requires an adult-authorised Google Ads billing account and developer token. VANTA enforces read-only operations.',
    truthfulCapabilityNote: 'OAuth lifecycle implemented (mock-tested). Spending and budget changes are strictly blocked.',
  },
  caravan_backend: {
    id: 'caravan_backend',
    label: 'CARAVAN Backend API',
    authMode: 'bearer_token',
    envVarsRequired: ['CARAVAN_API_BASE_URL', 'CARAVAN_API_TOKEN'],
    verifiedReadOnlyProbeAvailable: false,
    requiresAdultAccount: false,
    reconnectGuidance: 'Attach the CARAVAN API spec and configure CARAVAN_API_BASE_URL, CARAVAN_API_TOKEN, and verified GET paths.',
    truthfulCapabilityNote: 'Generic GET-only connector & Zod intelligence layer ready. No CARAVAN repo/API spec is attached yet.',
  },
  cloudflare: {
    id: 'cloudflare',
    label: 'Cloudflare',
    authMode: 'bearer_token',
    envVarsRequired: [],
    verifiedReadOnlyProbeAvailable: true,
    requiresAdultAccount: true,
    reconnectGuidance: 'Store a scoped read-only Cloudflare API token in the vault, then run Health Probes to verify via /user/tokens/verify.',
    truthfulCapabilityNote: 'Official read-only token verification probe implemented.',
  },
  supabase: {
    id: 'supabase',
    label: 'Supabase',
    authMode: 'database_url',
    envVarsRequired: ['DATABASE_URL'],
    verifiedReadOnlyProbeAvailable: false,
    requiresAdultAccount: true,
    reconnectGuidance: 'Configure hosted DATABASE_URL with TLS (PG_SSL=true) and apply versioned migrations 0001–0004.',
    truthfulCapabilityNote: 'PostgreSQL runtime & RLS migrations verified on local Docker postgres:16-alpine. Awaiting hosted project.',
  },
  vercel: {
    id: 'vercel',
    label: 'Vercel',
    authMode: 'bearer_token',
    envVarsRequired: [],
    verifiedReadOnlyProbeAvailable: false,
    requiresAdultAccount: true,
    reconnectGuidance: 'Store a scoped read-only Vercel token in the vault once project monitoring is configured.',
    truthfulCapabilityNote: 'Vault descriptor only; deployments require explicit human approval.',
  },
  github: {
    id: 'github',
    label: 'GitHub',
    authMode: 'oauth2_read_only',
    envVarsRequired: [],
    verifiedReadOnlyProbeAvailable: true,
    requiresAdultAccount: false,
    reconnectGuidance: 'Local read-only inspection is operational. Store a fine-grained read-only GitHub token to enable live /user probe.',
    truthfulCapabilityNote: 'Local repo inspection operational; remote read-only /user probe implemented.',
  },
  browser_automation: {
    id: 'browser_automation',
    label: 'Isolated Browser Automation',
    authMode: 'planned',
    envVarsRequired: [],
    verifiedReadOnlyProbeAvailable: false,
    requiresAdultAccount: false,
    reconnectGuidance: 'No isolated headless browser worker runtime is attached in this deployment.',
    truthfulCapabilityNote: 'Planned only — not implemented.',
  },
};

export function getProviderRegistryEntry(id: string): ProviderRegistryEntry | null {
  return PROVIDER_REGISTRY[id] ?? null;
}

export function isEnvVarPresent(name: string): boolean {
  return Boolean(process.env[name]?.trim());
}

export function checkProviderEnvPresence(id: string): {
  required: string[];
  present: string[];
  missing: string[];
  allEnvPresent: boolean;
} {
  const entry = PROVIDER_REGISTRY[id];
  if (!entry || entry.envVarsRequired.length === 0) {
    return { required: [], present: [], missing: [], allEnvPresent: false };
  }
  const present: string[] = [];
  const missing: string[] = [];
  for (const name of entry.envVarsRequired) {
    if (isEnvVarPresent(name)) present.push(name);
    else missing.push(name);
  }
  return { required: entry.envVarsRequired, present, missing, allEnvPresent: missing.length === 0 };
}
