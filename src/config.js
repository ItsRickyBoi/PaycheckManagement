require('dotenv').config();
const { z } = require('zod');
const { IANAZone } = require('luxon');

const discordWebhookSchema = (fieldName) =>
  z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : undefined))
    .refine(
      (v) => !v || /^https:\/\/(ptb\.|canary\.)?discord(app)?\.com\/api\/webhooks\//.test(v),
      {
        message: `${fieldName} must be a Discord webhook URL`,
      },
    );

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  CSRF_SECRET: z.string().min(32, 'CSRF_SECRET must be at least 32 characters'),
  DATABASE_PATH: z.string().min(1).default('./data/app.db'),
  DISCORD_WEBHOOK_URL: discordWebhookSchema('DISCORD_WEBHOOK_URL'),
  DISCORD_SAVINGS_WEBHOOK_URL: discordWebhookSchema('DISCORD_SAVINGS_WEBHOOK_URL'),
  APP_TIMEZONE: z
    .string()
    .default('Asia/Jakarta')
    .refine((zName) => IANAZone.isValidZone(zName), { message: 'Invalid IANA timezone' }),
  MONTHLY_REPORT_TIME: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'MONTHLY_REPORT_TIME must be HH:MM (24h)')
    .default('23:55'),
  CYCLE_START_DAY: z.coerce.number().int().min(1).max(28).default(25),
  PUBLIC_URL: z
    .string()
    .optional()
    .transform((v) => {
      if (!v || !v.trim()) return undefined;
      const clean = v.trim().replace(/\/+$/, '');
      return /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
    }),
  BACKUP_DIR: z.string().min(1).default('./data/backups'),
  COLAB_NOTEBOOK_URL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : undefined))
    .refine((v) => !v || /^https:\/\/colab\.research\.google\.com\//i.test(v), {
      message: 'COLAB_NOTEBOOK_URL must be a https://colab.research.google.com/ URL',
    }),
});

function loadConfig(env = process.env) {
  const res = schema.safeParse(env);
  if (!res.success) {
    const issues = res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const d = res.data;
  return {
    nodeEnv: d.NODE_ENV,
    isProd: d.NODE_ENV === 'production',
    port: d.PORT,
    sessionSecret: d.SESSION_SECRET,
    csrfSecret: d.CSRF_SECRET,
    databasePath: d.DATABASE_PATH,
    discordWebhookUrl: d.DISCORD_WEBHOOK_URL,
    discordSavingsWebhookUrl: d.DISCORD_SAVINGS_WEBHOOK_URL,
    timezone: d.APP_TIMEZONE,
    monthlyReportTime: d.MONTHLY_REPORT_TIME,
    cycleStartDay: d.CYCLE_START_DAY,
    publicUrl: d.PUBLIC_URL,
    backupDir: d.BACKUP_DIR,
    colabNotebookUrl: d.COLAB_NOTEBOOK_URL,
  };
}

module.exports = { loadConfig };
