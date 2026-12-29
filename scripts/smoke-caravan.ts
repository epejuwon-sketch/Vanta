import { CaravanReadOnlyConnector } from '../src/server/integrations/caravanConnector.js';
import {
  CaravanOperationalHealthSchema,
  CaravanOpportunitiesEnvelopeSchema,
} from '../src/server/integrations/caravanIntelligence.js';
import { redactSecrets } from '../src/server/crypto.js';

async function main() {
  const baseUrl = process.env.CARAVAN_API_BASE_URL?.trim() || null;
  const token = process.env.CARAVAN_API_TOKEN?.trim() || null;
  const healthPath = process.env.CARAVAN_HEALTH_PATH?.trim() || null;
  const opportunitiesPath = process.env.CARAVAN_OPPORTUNITIES_PATH?.trim() || null;

  if (!baseUrl || !token) {
    console.log('BLOCKED — CARAVAN_API_BASE_URL and/or CARAVAN_API_TOKEN not configured');
    process.exit(2);
  }

  if (!healthPath && !opportunitiesPath) {
    console.log('BLOCKED — No verified GET endpoint paths configured (set CARAVAN_HEALTH_PATH or CARAVAN_OPPORTUNITIES_PATH)');
    process.exit(2);
  }

  const connector = new CaravanReadOnlyConnector({
    baseUrl,
    token,
    requireHttps: process.env.VANTA_ENV === 'staging' || process.env.VANTA_ENV === 'production',
  });

  let failed = false;

  if (healthPath) {
    const res = await connector.readEndpoint('GET', healthPath);
    const valid = res.status === 'ok' && CaravanOperationalHealthSchema.safeParse(res.data).success;
    console.log(
      `health (${healthPath}): status=${res.status} http=${res.httpStatus ?? '—'} schemaValid=${valid} injectionFlagged=${res.injectionFlagged}`,
    );
    if (!valid) failed = true;
  }

  if (opportunitiesPath) {
    const res = await connector.readEndpoint('GET', opportunitiesPath);
    const parsed = res.status === 'ok' ? CaravanOpportunitiesEnvelopeSchema.safeParse(res.data) : null;
    console.log(
      `opportunities (${opportunitiesPath}): status=${res.status} http=${res.httpStatus ?? '—'} schemaValid=${Boolean(parsed?.success)} count=${parsed?.success ? parsed.data.opportunities.length : 0} injectionFlagged=${res.injectionFlagged}`,
    );
    if (!parsed?.success) failed = true;
  }

  if (failed) {
    console.error('FAILED — One or more CARAVAN read-only smoke checks failed.');
    process.exit(1);
  }
  console.log('LIVE VERIFIED — CARAVAN read-only smoke checks passed.');
}

main().catch((err) => {
  console.error('FAILED —', redactSecrets((err as Error).message || 'Unexpected error'));
  process.exit(1);
});
