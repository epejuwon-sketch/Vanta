import { GeminiProvider } from '../src/server/ai/providers/gemini.js';
import { redactSecrets } from '../src/server/crypto.js';

async function main() {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || null;
  const model = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';

  if (!apiKey) {
    console.log('BLOCKED — GEMINI_API_KEY not configured');
    process.exit(2);
  }

  const provider = new GeminiProvider(apiKey, model);
  if (!provider.availableModels.includes(model)) {
    console.error(`FAILED — model '${model}' is not in the approved allowlist: ${provider.availableModels.join(', ')}`);
    process.exit(1);
  }

  console.log(`Running read-only Gemini metadata smoke check (model=${model}, 0 tokens consumed)...`);
  const res = await provider.healthCheck(6_000);
  if (!res.healthy) {
    console.error(
      `FAILED — HTTP ${res.statusCode ?? 'error'} (${res.latencyMs}ms): ${redactSecrets(res.error ?? 'Unknown error')}`,
    );
    process.exit(1);
  }

  console.log(`LIVE VERIFIED — Gemini metadata check passed (HTTP ${res.statusCode}, ${res.latencyMs}ms, model=${model}).`);
}

main().catch((err) => {
  console.error('FAILED —', redactSecrets((err as Error).message || 'Unexpected error'));
  process.exit(1);
});
