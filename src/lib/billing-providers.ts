// Public metadata only. Keep credential resolution and all secrets on the server.
export const billingProviders = {
  openai: {
    name: 'OpenAI', env: 'OPENAI_ADMIN_API_KEY',
    url: 'https://platform.openai.com/settings/organization/admin-keys',
    hint: 'Organization Admin API key for costs. Project and service account keys cannot read this report.',
  },
  anthropic: {
    name: 'Claude', env: 'ANTHROPIC_ADMIN_API_KEY',
    url: 'https://console.anthropic.com/settings/admin-keys',
    hint: 'Anthropic Admin API key for organization costs.',
  },
  mistral: {
    name: 'Mistral', env: 'MISTRAL_ADMIN_API_KEY',
    url: 'https://admin.mistral.ai/',
    hint: 'Enterprise Admin API key for account usage. Check the billing dashboard for invoiced amounts.',
  },
  fireworks: {
    name: 'Fireworks', env: 'FIREWORKS_ADMIN_API_KEY',
    url: 'https://fireworks.ai/account/api-keys',
    hint: 'Optional API key with account billing access. Otherwise reports use the platform key.',
  },
} as const;

export type BillingProvider = keyof typeof billingProviders;
export const billingIds = Object.keys(billingProviders) as BillingProvider[];
export interface BillingKeyStatus {
  id: BillingProvider;
  saved: boolean;
  revision: string | null;
  fallback: 'environment' | 'platform' | 'none';
}
export interface BillingKeySettings {
  encryptionReady: boolean;
  providers: BillingKeyStatus[];
}
