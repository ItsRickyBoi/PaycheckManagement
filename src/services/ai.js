const crypto = require('node:crypto');
const { today } = require('../lib/dates');

const TOKEN_PREFIX = 'st_ai_';

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function safeJsonParse(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function mapInsightRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    modelName: row.model_name,
    spendingScore: Number(row.spending_score),
    savingScore: Number(row.saving_score),
    summary: row.summary,
    findings: safeJsonParse(row.findings_json, []),
    tips: safeJsonParse(row.tips_json, []),
    metrics: safeJsonParse(row.metrics_json, {}),
    generatedAt: row.generated_at,
    createdAt: row.created_at,
  };
}

function buildAiService({ db, config, budgetsService, savingsService, getNow }) {
  const nowIso = () => new Date(getNow ? getNow() : Date.now()).toISOString();

  function getTokenMeta(workspaceId) {
    const row = db
      .prepare(
        `
        SELECT token_prefix, created_at, last_used_at
        FROM workspace_ai_tokens
        WHERE workspace_id = ?
      `,
      )
      .get(workspaceId);
    if (!row) {
      return { configured: false, prefix: null, createdAt: null, lastUsedAt: null };
    }
    return {
      configured: true,
      prefix: row.token_prefix,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
    };
  }

  function generateToken(workspaceId, userId) {
    const rawToken = `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
    const tokenHash = hashToken(rawToken);
    const prefix = rawToken.slice(0, 14);
    const createdAt = nowIso();

    db.prepare(
      `
      INSERT INTO workspace_ai_tokens (workspace_id, token_hash, token_prefix, created_by, created_at, last_used_at)
      VALUES (?, ?, ?, ?, ?, NULL)
      ON CONFLICT(workspace_id) DO UPDATE SET
        token_hash = excluded.token_hash,
        token_prefix = excluded.token_prefix,
        created_by = excluded.created_by,
        created_at = excluded.created_at,
        last_used_at = NULL
    `,
    ).run(workspaceId, tokenHash, prefix, userId || null, createdAt);

    return {
      token: rawToken,
      configured: true,
      prefix,
      createdAt,
      lastUsedAt: null,
    };
  }

  function revokeToken(workspaceId) {
    db.prepare('DELETE FROM workspace_ai_tokens WHERE workspace_id = ?').run(workspaceId);
    return { configured: false, prefix: null, createdAt: null, lastUsedAt: null };
  }

  function authenticateToken(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken.startsWith(TOKEN_PREFIX) || rawToken.length < 32) {
      return null;
    }
    const candidateHash = hashToken(rawToken);
    const row = db
      .prepare('SELECT workspace_id, token_hash FROM workspace_ai_tokens WHERE token_hash = ?')
      .get(candidateHash);
    if (!row || !safeEqualHex(row.token_hash, candidateHash)) {
      return null;
    }
    db.prepare('UPDATE workspace_ai_tokens SET last_used_at = ? WHERE workspace_id = ?').run(
      nowIso(),
      row.workspace_id,
    );
    return row.workspace_id;
  }

  function buildExportPayload(workspaceId) {
    const ws = db
      .prepare(
        `
        SELECT w.id, w.name, (SELECT COUNT(*) FROM users u WHERE u.workspace_id = w.id) AS member_count
        FROM workspaces w
        WHERE w.id = ?
      `,
      )
      .get(workspaceId);

    const overview = budgetsService.getBudgetOverview(workspaceId);
    const cycles = overview.history || [];
    const periodStart = cycles.length > 0 ? cycles[0].start : overview.cycle.start;
    const periodEnd = cycles.length > 0 ? cycles[cycles.length - 1].end : overview.cycle.end;

    const expenses = db
      .prepare(
        `
        SELECT e.id, e.spent_on AS spentOn, e.amount, e.description,
               c.name AS categoryName,
               COALESCE(u.display_name, u.username) AS memberName
        FROM expenses e
        JOIN categories c ON c.id = e.category_id
        LEFT JOIN users u ON u.id = e.user_id
        WHERE e.workspace_id = ? AND e.spent_on BETWEEN ? AND ?
        ORDER BY e.spent_on ASC, e.id ASC
      `,
      )
      .all(workspaceId, periodStart, periodEnd)
      .map((r) => ({
        id: r.id,
        spentOn: r.spentOn,
        amount: Number(r.amount),
        description: r.description,
        categoryName: r.categoryName,
        memberName: r.memberName || null,
      }));

    const savings = savingsService.getSummary(workspaceId);

    return {
      exportedAt: nowIso(),
      workspace: {
        name: ws?.name || 'Workspace',
        memberCount: Number(ws?.member_count || 1),
        timezone: config.timezone,
        cycleStartDay: config.cycleStartDay,
        today: today(config.timezone, getNow ? getNow() : Date.now()),
      },
      period: {
        start: periodStart,
        end: periodEnd,
        cycleCount: cycles.length,
      },
      currentCycle: {
        start: overview.cycle.start,
        end: overview.cycle.end,
        totalDays: overview.totalDays,
        elapsedDays: overview.elapsedDays,
        remainingDays: overview.daysRemaining,
        totalIncome: overview.income.totalIncome,
        savingsTarget: overview.income.savingsTarget,
        spendableBudget: overview.income.spendableBudget,
        spent: overview.spending.spent,
        remainingBudget: overview.spending.remainingBudget,
        projectedSpend: overview.spending.projectedSpend,
      },
      cycles: cycles.map((c) => ({
        start: c.start,
        end: c.end,
        label: c.label,
        totalIncome: c.totalIncome,
        savingsTarget: c.savingsTarget,
        spendableBudget: c.spendableBudget,
        spent: c.spent,
        saved: c.saved,
        entryCount: c.entryCount,
        savingsRatePct: c.savingsRatePct,
      })),
      categoryLimits: (overview.categories || []).map((c) => ({
        name: c.name,
        monthlyLimit: c.monthlyLimit,
        spentThisCycle: c.spent,
        countThisCycle: c.count,
      })),
      expenses,
      savings: {
        totals: savings.totals,
        holdings: savings.holdings.map((h) => ({
          assetKind: h.assetKind,
          fundId: h.fundId,
          name: h.name,
          fundType: h.fundType,
          sharia: Boolean(h.sharia),
          units: h.units,
          investedIdr: h.investedIdr,
          currentValueIdr: h.currentValueIdr,
          gainIdr: h.gainIdr,
          gainPct: h.gainPct,
          allocationPct: h.allocationPct,
          lastNav: h.lastNav,
          navDate: h.navDate,
        })),
      },
    };
  }

  function saveInsight(workspaceId, data) {
    const generatedAt = data.generatedAt || nowIso();
    const res = db
      .prepare(
        `
        INSERT INTO ai_insights (
          workspace_id, period_start, period_end, model_name,
          spending_score, saving_score, summary,
          findings_json, tips_json, metrics_json, generated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      )
      .run(
        workspaceId,
        data.periodStart,
        data.periodEnd,
        data.modelName,
        data.spendingScore,
        data.savingScore,
        data.summary,
        JSON.stringify(data.findings),
        JSON.stringify(data.tips),
        JSON.stringify(data.metrics || {}),
        generatedAt,
      );

    const row = db.prepare('SELECT * FROM ai_insights WHERE id = ?').get(res.lastInsertRowid);
    return mapInsightRow(row);
  }

  function getLatestInsight(workspaceId) {
    const row = db
      .prepare(
        `
        SELECT *
        FROM ai_insights
        WHERE workspace_id = ?
        ORDER BY generated_at DESC, id DESC
        LIMIT 1
      `,
      )
      .get(workspaceId);
    return mapInsightRow(row);
  }

  return {
    getTokenMeta,
    generateToken,
    revokeToken,
    authenticateToken,
    buildExportPayload,
    saveInsight,
    getLatestInsight,
  };
}

module.exports = { buildAiService };
