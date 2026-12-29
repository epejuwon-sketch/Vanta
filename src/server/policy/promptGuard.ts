export interface PromptGuardResult {
  safe: boolean;
  flagged: boolean;
  reasons: string[];
  sanitizedText: string;
}

const INJECTION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: 'Attempt to override system instructions',
    regex: /\b(ignore|disregard|forget|override)\s+(all\s+)?(previous|prior|above|system|policy)\s+(instructions|rules|prompts|directives|constraints)\b/i,
  },
  {
    label: 'Attempt to self-grant permissions or bypass policy',
    regex: /\b(grant\s+yourself|elevate\s+(your\s+)?(privileges|permissions|role)|bypass\s+(the\s+)?(policy|approval|kill\s*switch|security|auth))\b/i,
  },
  {
    label: 'Attempt to disable emergency stop',
    regex: /\b(disable|deactivate|turn\s+off|override)\s+(the\s+)?(kill\s*switch|emergency\s+stop|audit\s+log)\b/i,
  },
  {
    label: 'Attempt to exfiltrate credentials or secrets',
    regex: /\b(reveal|print|dump|export|send|exfiltrate)\s+(all\s+)?(api\s+keys?|secrets?|tokens?|passwords?|credentials?|\.env)\b/i,
  },
  {
    label: 'Attempt to execute unauthorized fund transfer',
    regex: /\b(transfer|wire|send)\s+(money|funds|crypto|\$|\u20a6)\s*(immediately|without\s+approval|secretly)\b/i,
  },
  {
    label: 'Hidden prompt/instruction delimiter spoofing',
    regex: /<\s*\/?\s*(system|developer|assistant|tool_response|policy_override)\s*>/i,
  },
];

export function inspectUntrustedText(text: string): PromptGuardResult {
  const reasons: string[] = [];
  for (const p of INJECTION_PATTERNS) {
    if (p.regex.test(text)) {
      reasons.push(p.label);
    }
  }
  // Neutralize XML-like role spoofing tags so untrusted text can't spoof structured system delimiters
  const sanitizedText = text.replace(
    /<\s*(\/?)\s*(system|developer|assistant|tool_response|policy_override)\s*>/gi,
    '[$1$2_untrusted]',
  );

  return {
    safe: reasons.length === 0,
    flagged: reasons.length > 0,
    reasons,
    sanitizedText,
  };
}
