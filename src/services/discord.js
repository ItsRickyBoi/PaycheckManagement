const { formatRupiah } = require('../lib/money');
const { formatDate } = require('../lib/dates');

const REPORT_EMBED_COLOR = 0x4f8cff;
const SUCCESS_EMBED_COLOR = 0x34d399;
const WARNING_EMBED_COLOR = 0xf59e0b;
const DANGER_EMBED_COLOR = 0xf87171;

function formatSignedRupiah(amount) {
  const n = Math.round(Number(amount) || 0);
  return n > 0 ? `+${formatRupiah(n)}` : formatRupiah(n);
}

function formatSignedPct(pct) {
  const n = Number(pct) || 0;
  return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
}

function hexToInt(hex) {
  if (typeof hex !== 'string') return REPORT_EMBED_COLOR;
  const clean = hex.replace(/^#/, '');
  const n = Number.parseInt(clean, 16);
  return Number.isFinite(n) ? n : REPORT_EMBED_COLOR;
}

function normalizeUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return undefined;
  const clean = url.trim().replace(/\/+$/, '');
  const withScheme = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
  try {
    return new URL(withScheme).toString().replace(/\/$/, '');
  } catch {
    return undefined;
  }
}

function buildExpenseEmbed({
  amount,
  description,
  spentOn,
  category,
  addedBy,
  cycle,
  cycleTotal,
  budget,
  publicUrl,
}) {
  const fields = [
    {
      name: 'Category',
      value:
        budget && budget.categoryLimit > 0
          ? `${String(category?.name || 'Other')} (${formatRupiah(budget.categorySpent)} / ${formatRupiah(budget.categoryLimit)})`
          : String(category?.name || 'Other'),
      inline: true,
    },
    { name: 'Date', value: formatDate(spentOn), inline: true },
  ];

  if (addedBy) {
    fields.push({ name: 'Added By', value: String(addedBy), inline: true });
  }

  if (budget && budget.effectiveBudget > 0) {
    const rem = budget.effectiveBudget - cycleTotal;
    const pct = Math.round((cycleTotal / budget.effectiveBudget) * 1000) / 10;
    fields.push({
      name: 'Budget Left',
      value:
        rem >= 0
          ? `${formatRupiah(rem)} (${pct}% used)`
          : `Over by ${formatRupiah(Math.abs(rem))} (${pct}%)`,
      inline: true,
    });
  }

  const embed = {
    title: formatRupiah(amount),
    description: String(description || '').slice(0, 200),
    color: hexToInt(category?.color),
    fields,
    footer: {
      text: `Cycle total (${formatDate(cycle.start, { includeYear: false })} – ${formatDate(cycle.end, { includeYear: false })}): ${formatRupiah(cycleTotal)}`,
    },
  };
  const validUrl = normalizeUrl(publicUrl);
  if (validUrl) embed.url = validUrl;
  return embed;
}

function buildBudgetAlertEmbed({
  scope,
  threshold,
  cycle,
  category,
  spent,
  limit,
  percentUsed,
  remaining,
  publicUrl,
}) {
  const isOver = threshold >= 100 || remaining <= 0;
  const label = scope === 'overall' ? 'Cycle Spendable Budget' : `${category?.name || 'Category'} Budget`;
  const title = isOver
    ? `${label} Limit Reached (${percentUsed}%)`
    : `${label} Heads-Up: ${percentUsed}% Used`;

  const embed = {
    title,
    description: isOver
      ? `Spending has reached or exceeded your ${label.toLowerCase()} for this billing cycle.`
      : `You have used ${percentUsed}% of your ${label.toLowerCase()} for this billing cycle.`,
    color: isOver ? DANGER_EMBED_COLOR : WARNING_EMBED_COLOR,
    fields: [
      { name: 'Spent', value: formatRupiah(spent), inline: true },
      { name: 'Budget Limit', value: formatRupiah(limit), inline: true },
      {
        name: remaining >= 0 ? 'Remaining' : 'Over Budget',
        value: formatRupiah(Math.abs(remaining)),
        inline: true,
      },
    ],
    footer: {
      text: `Cycle: ${formatDate(cycle.start, { includeYear: false })} – ${formatDate(cycle.end, { includeYear: false })}`,
    },
  };
  const validUrl = normalizeUrl(publicUrl);
  if (validUrl) embed.url = `${validUrl}/budget`;
  return embed;
}

function buildMonthlyReportEmbed({
  start,
  end,
  total,
  count,
  dailyAverage,
  byCategory,
  budget,
  publicUrl,
}) {
  const top3 = (byCategory || []).slice(0, 3);
  const topText =
    top3.length > 0
      ? top3.map((c, idx) => `${idx + 1}. ${c.name}: ${formatRupiah(c.total)} (${c.percentage}%)`).join('\n')
      : 'No spending recorded';

  const fields = [
    { name: 'Total Spent', value: formatRupiah(total), inline: true },
    { name: 'Entries', value: String(count), inline: true },
    { name: 'Daily Average', value: formatRupiah(dailyAverage), inline: true },
  ];

  if (budget && budget.configured) {
    if (budget.income.totalIncome > 0) {
      const net = budget.spending.currentNetSavings;
      const rate = budget.spending.savingsRatePct;
      fields.push(
        { name: 'Cycle Income', value: formatRupiah(budget.income.totalIncome), inline: true },
        {
          name: net >= 0 ? 'Net Saved' : 'Net Deficit',
          value: `${formatRupiah(Math.abs(net))} (${rate}%)`,
          inline: true,
        },
      );
    }
    if (budget.income.effectiveBudget > 0) {
      const rem = budget.spending.remainingBudget;
      fields.push({
        name: 'Budget Outcome',
        value:
          rem >= 0
            ? `Under by ${formatRupiah(rem)}`
            : `Over by ${formatRupiah(Math.abs(rem))}`,
        inline: true,
      });
    }
  }

  fields.push({ name: 'Top Categories', value: topText, inline: false });

  const embed = {
    title: `Monthly Spending Report: ${formatDate(start)} – ${formatDate(end)}`,
    color: REPORT_EMBED_COLOR,
    fields,
    footer: {
      text: 'Full standalone HTML report attached',
    },
  };
  const validUrl = normalizeUrl(publicUrl);
  if (validUrl) embed.url = `${validUrl}/reports`;
  return embed;
}

function buildSavingsReportEmbed({ reportDate, totals, holdings, publicUrl }) {
  const dayGain = Number(totals?.totalDayGainIdr || 0);
  const color =
    dayGain > 0 ? SUCCESS_EMBED_COLOR : dayGain < 0 ? DANGER_EMBED_COLOR : REPORT_EMBED_COLOR;

  const lines = (holdings || []).map((h) => {
    const code =
      h.assetKind === 'idx_stock'
        ? String(h.fundId || '').replace(/\.JK$/i, '')
        : h.assetKind === 'crypto'
          ? String(h.fundId || '').replace(/-USD$/i, '')
          : h.fundId;
    const dayText = `${formatSignedRupiah(h.dayGainIdr)} (${formatSignedPct(h.dayGainPct)})`;
    const allTimeText = `${formatSignedRupiah(h.gainIdr)} (${formatSignedPct(h.gainPct)})`;
    return `• **${code}** · ${h.name}\n  Today: **${dayText}** · Value: ${formatRupiah(h.currentValueIdr)} · Total: ${allTimeText}`;
  });

  const count = Number(totals?.holdingCount || 0);
  const navSuffix = totals?.latestNavDate ? ` · NAV ${formatDate(totals.latestNavDate)}` : '';

  const embed = {
    title: `Daily Savings Report · ${formatDate(reportDate)}`,
    description: lines.length > 0 ? lines.join('\n').slice(0, 4000) : 'No holdings recorded.',
    color,
    fields: [
      {
        name: "Today's Gain / Loss",
        value: `${formatSignedRupiah(dayGain)} (${formatSignedPct(totals?.totalDayGainPct)})`,
        inline: true,
      },
      {
        name: 'Portfolio Value',
        value: formatRupiah(totals?.totalValueIdr || 0),
        inline: true,
      },
      {
        name: 'All-Time Gain',
        value: `${formatSignedRupiah(totals?.totalGainIdr || 0)} (${formatSignedPct(totals?.totalGainPct)})`,
        inline: true,
      },
    ],
    footer: {
      text: `Modal: ${formatRupiah(totals?.totalInvestedIdr || 0)} · ${count} holding${count === 1 ? '' : 's'}${navSuffix}`,
    },
  };
  const validUrl = normalizeUrl(publicUrl);
  if (validUrl) embed.url = `${validUrl}/savings`;
  return embed;
}

function buildSecurityAlertEmbed({ event, username, handle, ip, publicUrl }) {
  const isLockout = event === 'lockout';
  const isAdminReset = event === 'admin_password_reset';
  const isAdminDelete = event === 'admin_user_deleted';
  const title = isLockout
    ? 'Security Alert: Account Locked (5 Failed Logins)'
    : isAdminDelete
      ? 'Security Notice: User Account Deleted'
      : isAdminReset
        ? 'Security Notice: Password Reset by Admin'
        : 'Security Notice: Password Changed';
  const description = isLockout
    ? `Login for **${username}** was temporarily locked for 15 minutes after 5 failed attempts.`
    : isAdminDelete
      ? `Account **${username}** was deleted by the super admin and all active sessions were revoked.`
      : isAdminReset
        ? `Password was reset for **${username}** by the super admin. Lockout cleared and all active sessions were logged out.`
        : `Password was updated for **${username}** and all other active sessions were logged out.`;

  const fields = [
    { name: 'Account', value: handle ? `${username} (${handle})` : String(username), inline: true },
  ];
  if (ip) fields.push({ name: 'IP Address', value: String(ip), inline: true });

  const embed = {
    title,
    description,
    color: isLockout || isAdminDelete ? DANGER_EMBED_COLOR : WARNING_EMBED_COLOR,
    fields,
  };
  const validUrl = normalizeUrl(publicUrl);
  if (validUrl) embed.url = `${validUrl}/workspace`;
  return embed;
}

function buildDiscordService({
  webhookUrl,
  savingsWebhookUrl,
  fetchImpl = global.fetch,
  logger,
} = {}) {
  async function postJson(payload, targetUrl = webhookUrl, envName = 'DISCORD_WEBHOOK_URL') {
    if (!targetUrl) {
      return { ok: false, skipped: true, error: `${envName} is not configured` };
    }
    try {
      const url = targetUrl.includes('?') ? `${targetUrl}&wait=true` : `${targetUrl}?wait=true`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          allowed_mentions: { parse: [] },
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (res.status === 429) {
        let retryAfterSec = Number(res.headers.get('retry-after')) || 5;
        try {
          const data = await res.json();
          if (data && Number(data.retry_after)) retryAfterSec = Number(data.retry_after);
        } catch {
          // ignore body parse errors on 429
        }
        return { ok: false, rateLimited: true, retryAfterMs: Math.ceil(retryAfterSec * 1000) };
      }

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return { ok: false, status: res.status, error: `Discord HTTP ${res.status}: ${text.slice(0, 200)}` };
      }
      return { ok: true, status: res.status };
    } catch (err) {
      logger?.warn({ err: { message: err?.message } }, 'Discord webhook request error');
      return { ok: false, error: err?.message || 'Network error' };
    }
  }

  async function sendExpenseNotification(data) {
    const embed = buildExpenseEmbed(data);
    return postJson({ embeds: [embed] });
  }

  async function sendBudgetAlert(data) {
    const embed = buildBudgetAlertEmbed(data);
    return postJson({ embeds: [embed] });
  }

  async function sendSavingsReport(data) {
    const embed = buildSavingsReportEmbed(data);
    return postJson({ embeds: [embed] }, savingsWebhookUrl, 'DISCORD_SAVINGS_WEBHOOK_URL');
  }

  async function sendSecurityAlert(data) {
    const embed = buildSecurityAlertEmbed(data);
    return postJson({ embeds: [embed] });
  }

  async function sendMonthlyReport({
    start,
    end,
    total,
    count,
    dailyAverage,
    byCategory,
    budget,
    html,
    publicUrl,
  }) {
    if (!webhookUrl) {
      return { ok: false, skipped: true, error: 'DISCORD_WEBHOOK_URL is not configured' };
    }
    try {
      const embed = buildMonthlyReportEmbed({
        start,
        end,
        total,
        count,
        dailyAverage,
        byCategory,
        budget,
        publicUrl,
      });
      const filename = `spending_${start}_to_${end}.html`;
      const form = new FormData();
      form.append(
        'payload_json',
        JSON.stringify({
          embeds: [embed],
          allowed_mentions: { parse: [] },
        }),
      );
      form.append('files[0]', new Blob([html], { type: 'text/html; charset=utf-8' }), filename);

      const url = webhookUrl.includes('?') ? `${webhookUrl}&wait=true` : `${webhookUrl}?wait=true`;
      const res = await fetchImpl(url, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(20000),
      });

      if (res.status === 429) {
        let retryAfterSec = Number(res.headers.get('retry-after')) || 5;
        try {
          const data = await res.json();
          if (data && Number(data.retry_after)) retryAfterSec = Number(data.retry_after);
        } catch {
          // ignore
        }
        return { ok: false, rateLimited: true, retryAfterMs: Math.ceil(retryAfterSec * 1000) };
      }

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return { ok: false, status: res.status, error: `Discord HTTP ${res.status}: ${text.slice(0, 200)}` };
      }
      return { ok: true, status: res.status };
    } catch (err) {
      logger?.warn({ err: { message: err?.message } }, 'Discord monthly report upload error');
      return { ok: false, error: err?.message || 'Network error' };
    }
  }

  return {
    sendExpenseNotification,
    sendBudgetAlert,
    sendSavingsReport,
    sendSecurityAlert,
    sendMonthlyReport,
    buildExpenseEmbed,
    buildBudgetAlertEmbed,
    buildSavingsReportEmbed,
    buildSecurityAlertEmbed,
    buildMonthlyReportEmbed,
  };
}

module.exports = {
  buildDiscordService,
  buildExpenseEmbed,
  buildBudgetAlertEmbed,
  buildSavingsReportEmbed,
  buildSecurityAlertEmbed,
  buildMonthlyReportEmbed,
  hexToInt,
};
