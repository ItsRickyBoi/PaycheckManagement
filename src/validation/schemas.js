const { z } = require('zod');
const { today, addDays, isValidISODate, diffDaysInclusive } = require('../lib/dates');

const MAX_AMOUNT = 1_000_000_000_000; // Rp 1 trillion ceiling
const MAX_REPORT_DAYS = 366 * 5; // 5 years

const isoDateField = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD')
  .refine((v) => isValidISODate(v), 'Invalid calendar date');

const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required').max(64),
  password: z.string().min(1, 'Password is required').max(256),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(256),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(256, 'New password is too long'),
});

function buildExpenseSchema({ zone = 'Asia/Jakarta', now } = {}) {
  return z.object({
    amount: z
      .number({ invalid_type_error: 'Amount must be a whole number' })
      .int('Amount must be a whole number in rupiah')
      .min(1, 'Amount must be greater than 0')
      .max(MAX_AMOUNT, 'Amount is too large'),
    description: z
      .string()
      .trim()
      .min(1, 'Description is required')
      .max(200, 'Description must be 200 characters or fewer'),
    categoryId: z.number().int().positive('Category is required'),
    spentOn: isoDateField.optional().transform((val) => val || today(zone, now)).refine(
      (val) => {
        const maxDate = addDays(today(zone, now), 1);
        return val >= '2000-01-01' && val <= maxDate;
      },
      { message: 'Date cannot be more than 1 day in the future' },
    ),
  });
}

const expenseListQuerySchema = z
  .object({
    start: isoDateField.optional(),
    end: isoDateField.optional(),
    categoryId: z.coerce.number().int().positive().optional(),
    memberId: z.coerce.number().int().positive().optional(),
    q: z.string().trim().max(200).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine((d) => !(d.start && d.end && d.start > d.end), {
    path: ['end'],
    message: 'End date must not be before start date',
  });

const categoryCreateSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Category name is required')
    .max(40, 'Category name must be 40 characters or fewer'),
  color: z
    .string()
    .trim()
    .regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be a 6-digit hex code (#RRGGBB)')
    .transform((v) => v.toUpperCase())
    .optional(),
});

const categoryUpdateSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Category name is required')
      .max(40, 'Category name must be 40 characters or fewer')
      .optional(),
    color: z
      .string()
      .trim()
      .regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be a 6-digit hex code (#RRGGBB)')
      .transform((v) => v.toUpperCase())
      .optional(),
    archived: z.boolean().optional(),
  })
  .refine((d) => d.name !== undefined || d.color !== undefined || d.archived !== undefined, {
    message: 'At least one field is required',
  });

const reportQuerySchema = z
  .object({
    start: isoDateField,
    end: isoDateField,
    theme: z.enum(['dark', 'light']).optional(),
  })
  .refine((d) => d.start <= d.end, {
    path: ['end'],
    message: 'End date must not be before start date',
  })
  .refine((d) => diffDaysInclusive(d.start, d.end) <= MAX_REPORT_DAYS, {
    path: ['end'],
    message: 'Report range cannot exceed 5 years',
  });

const dashboardQuerySchema = z.object({
  memberId: z.coerce.number().int().positive().optional(),
});

const budgetQuerySchema = z.object({
  date: isoDateField.optional(),
  memberId: z.coerce.number().int().positive().optional(),
  targetUserId: z.coerce.number().int().positive().optional(),
});

const budgetProfileSchema = z.object({
  monthlySalary: z
    .number({ invalid_type_error: 'Monthly salary must be a whole number' })
    .int('Monthly salary must be a whole number in rupiah')
    .min(0, 'Monthly salary cannot be negative')
    .max(MAX_AMOUNT, 'Amount is too large'),
  savingsTarget: z
    .number({ invalid_type_error: 'Savings target must be a whole number' })
    .int('Savings target must be a whole number in rupiah')
    .min(0, 'Savings target cannot be negative')
    .max(MAX_AMOUNT, 'Amount is too large')
    .optional(),
  targetUserId: z.number().int().positive().optional(),
});

const cycleIncomeSchema = z.object({
  cycleDate: isoDateField,
  targetUserId: z.number().int().positive().optional(),
  salaryOverride: z
    .number({ invalid_type_error: 'Salary override must be a whole number' })
    .int('Must be a whole number in rupiah')
    .min(0, 'Cannot be negative')
    .max(MAX_AMOUNT, 'Amount is too large')
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? null : v)),
  extraIncome: z
    .number({ invalid_type_error: 'Extra income must be a whole number' })
    .int('Must be a whole number in rupiah')
    .min(0, 'Cannot be negative')
    .max(MAX_AMOUNT, 'Amount is too large')
    .default(0),
  savingsOverride: z
    .number({ invalid_type_error: 'Savings target override must be a whole number' })
    .int('Must be a whole number in rupiah')
    .min(0, 'Cannot be negative')
    .max(MAX_AMOUNT, 'Amount is too large')
    .nullable()
    .optional(),
  note: z.string().trim().max(200, 'Note must be 200 characters or fewer').default(''),
});

const categoryBudgetsBulkSchema = z.object({
  budgets: z
    .array(
      z.object({
        categoryId: z.number().int().positive('Category ID must be positive'),
        monthlyLimit: z
          .number({ invalid_type_error: 'Limit must be a whole number' })
          .int('Limit must be a whole number in rupiah')
          .min(0, 'Limit cannot be negative')
          .max(MAX_AMOUNT, 'Limit is too large')
          .nullable(),
      }),
    )
    .max(200),
});

const assetKindField = z.enum(['reksadana', 'idx_stock', 'crypto']).default('reksadana');

const savingsFundSearchSchema = z.object({
  q: z.string().trim().max(120).default(''),
  type: z.string().trim().max(40).optional(),
});

const savingsCreateSchema = z.object({
  assetKind: assetKindField,
  fundId: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{2,24}$/, 'Invalid code or ticker'),
  units: z
    .number({ invalid_type_error: 'Units/lots must be a number' })
    .positive('Units/lots must be greater than 0')
    .max(1_000_000_000, 'Value is too large'),
  investedIdr: z
    .number({ invalid_type_error: 'Modal investasi must be a whole number' })
    .int('Modal investasi must be a whole number in rupiah')
    .min(0, 'Modal investasi cannot be negative')
    .max(MAX_AMOUNT, 'Amount is too large'),
  manualNav: z.number().positive().max(MAX_AMOUNT).optional(),
  manualName: z.string().trim().min(1).max(160).optional(),
});

const savingsUpdateSchema = z.object({
  units: z
    .number({ invalid_type_error: 'Units/lots must be a number' })
    .min(0, 'Cannot be negative')
    .max(1_000_000_000, 'Value is too large'),
  investedIdr: z
    .number({ invalid_type_error: 'Modal investasi must be a whole number' })
    .int('Modal investasi must be a whole number in rupiah')
    .min(0, 'Modal investasi cannot be negative')
    .max(MAX_AMOUNT, 'Amount is too large'),
  manualNav: z.number().positive().max(MAX_AMOUNT).optional(),
});

const savingsDepositSchema = z
  .object({
    assetKind: assetKindField,
    fundId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9._-]{2,24}$/, 'Invalid code or ticker'),
    amountIdr: z
      .number({ invalid_type_error: 'Amount must be a whole number' })
      .int('Amount must be a whole number in rupiah')
      .min(0, 'Amount cannot be negative')
      .max(MAX_AMOUNT, 'Amount is too large')
      .optional(),
    units: z
      .number({ invalid_type_error: 'Lots/units must be a number' })
      .positive('Lots/units must be greater than 0')
      .max(1_000_000_000, 'Value is too large')
      .optional(),
  })
  .refine((d) => (d.amountIdr && d.amountIdr > 0) || (d.units && d.units > 0), {
    path: ['amountIdr'],
    message: 'Enter a Rupiah amount or unit/lot quantity',
  });

const savingsHistoryQuerySchema = z.object({
  range: z.enum(['1m', '3m', '6m', '1y', 'all']).default('3m'),
});

const workspaceProfileSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(1, 'Display name is required')
    .max(64, 'Display name must be 64 characters or fewer'),
});

const workspaceRenameSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Workspace name is required')
    .max(80, 'Workspace name must be 80 characters or fewer'),
});

const workspaceInviteSchema = z.object({
  handle: z
    .string()
    .trim()
    .min(2, 'Handle is required')
    .max(40, 'Handle is too long')
    .transform((v) => (v.startsWith('@') ? v.toLowerCase() : `@${v.toLowerCase()}`)),
});

const workspaceInviteRespondSchema = z.object({
  action: z.enum(['accept', 'decline']),
});

const aiFindingSchema = z.object({
  area: z.enum(['spending', 'saving', 'portfolio', 'anomaly']),
  tone: z.enum(['positive', 'info', 'warning', 'danger']).default('info'),
  title: z.string().trim().min(1, 'Finding title is required').max(100),
  detail: z.string().trim().min(1, 'Finding detail is required').max(320),
});

const aiInsightCreateSchema = z
  .object({
    periodStart: isoDateField,
    periodEnd: isoDateField,
    modelName: z.string().trim().min(1, 'Model name is required').max(100),
    spendingScore: z.number().int().min(0).max(100),
    savingScore: z.number().int().min(0).max(100),
    summary: z.string().trim().min(1, 'Summary is required').max(600),
    findings: z.array(aiFindingSchema).min(1).max(8),
    tips: z.array(z.string().trim().min(1).max(260)).min(1).max(5),
    metrics: z
      .record(
        z.string().min(1).max(48),
        z.union([z.number().finite(), z.string().max(80), z.boolean(), z.null()]),
      )
      .default({})
      .refine((obj) => Object.keys(obj).length <= 24, {
        message: 'Metrics may contain at most 24 keys',
      }),
    generatedAt: z
      .string()
      .datetime({ offset: true })
      .optional(),
  })
  .refine((d) => d.periodStart <= d.periodEnd, {
    path: ['periodEnd'],
    message: 'Period end must not be before period start',
  });

const adminCreateUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(1, 'Username is required')
    .max(64, 'Username must be 64 characters or fewer')
    .regex(/^[A-Za-z0-9._-]+$/, 'Use letters, numbers, dots, underscores, or hyphens'),
  displayName: z
    .string()
    .trim()
    .max(64, 'Display name must be 64 characters or fewer')
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(256, 'Password is too long'),
});

const adminResetPasswordSchema = z.object({
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(256, 'New password is too long'),
});

const goalColorField = z
  .string()
  .trim()
  .regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be a 6-digit hex code (#RRGGBB)')
  .transform((v) => v.toUpperCase());

const goalCreateSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Goal name is required')
    .max(80, 'Goal name must be 80 characters or fewer'),
  targetIdr: z
    .number({ invalid_type_error: 'Target must be a whole number' })
    .int('Target must be a whole number in rupiah')
    .min(1, 'Target must be greater than 0')
    .max(MAX_AMOUNT, 'Amount is too large'),
  initialSavedIdr: z
    .number({ invalid_type_error: 'Starting balance must be a whole number' })
    .int('Starting balance must be a whole number in rupiah')
    .min(0, 'Starting balance cannot be negative')
    .max(MAX_AMOUNT, 'Amount is too large')
    .optional()
    .default(0),
  targetDate: isoDateField.nullable().optional().transform((v) => v || null),
  color: goalColorField.optional().default('#10B981'),
});

const goalUpdateSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Goal name is required')
      .max(80, 'Goal name must be 80 characters or fewer')
      .optional(),
    targetIdr: z
      .number({ invalid_type_error: 'Target must be a whole number' })
      .int('Target must be a whole number in rupiah')
      .min(1, 'Target must be greater than 0')
      .max(MAX_AMOUNT, 'Amount is too large')
      .optional(),
    targetDate: isoDateField.nullable().optional(),
    color: goalColorField.optional(),
    archived: z.boolean().optional(),
  })
  .refine(
    (d) =>
      d.name !== undefined ||
      d.targetIdr !== undefined ||
      d.targetDate !== undefined ||
      d.color !== undefined ||
      d.archived !== undefined,
    { message: 'At least one field is required' },
  );

function buildGoalEntrySchema({ zone = 'Asia/Jakarta', now } = {}) {
  return z.object({
    type: z.enum(['add', 'withdraw']),
    amount: z
      .number({ invalid_type_error: 'Amount must be a whole number' })
      .int('Amount must be a whole number in rupiah')
      .min(1, 'Amount must be greater than 0')
      .max(MAX_AMOUNT, 'Amount is too large'),
    note: z
      .string()
      .trim()
      .max(160, 'Note must be 160 characters or fewer')
      .optional()
      .default(''),
    entryDate: isoDateField
      .optional()
      .transform((val) => val || today(zone, now))
      .refine(
        (val) => {
          const maxDate = addDays(today(zone, now), 1);
          return val >= '2000-01-01' && val <= maxDate;
        },
        { message: 'Date cannot be more than 1 day in the future' },
      ),
  });
}

module.exports = {
  loginSchema,
  changePasswordSchema,
  buildExpenseSchema,
  expenseListQuerySchema,
  categoryCreateSchema,
  categoryUpdateSchema,
  reportQuerySchema,
  dashboardQuerySchema,
  budgetQuerySchema,
  budgetProfileSchema,
  cycleIncomeSchema,
  categoryBudgetsBulkSchema,
  savingsFundSearchSchema,
  savingsCreateSchema,
  savingsUpdateSchema,
  savingsDepositSchema,
  savingsHistoryQuerySchema,
  workspaceProfileSchema,
  workspaceRenameSchema,
  workspaceInviteSchema,
  workspaceInviteRespondSchema,
  aiInsightCreateSchema,
  adminCreateUserSchema,
  adminResetPasswordSchema,
  goalCreateSchema,
  goalUpdateSchema,
  buildGoalEntrySchema,
};
