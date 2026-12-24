const express = require('express');
const {
  budgetQuerySchema,
  budgetProfileSchema,
  cycleIncomeSchema,
  categoryBudgetsBulkSchema,
} = require('../validation/schemas');
const { validate } = require('../middleware/errors');

function buildBudgetsRouter({ budgetsService }) {
  const router = express.Router();

  router.get('/', validate(budgetQuerySchema, 'query'), (req, res) => {
    const overview = budgetsService.getBudgetOverview(req.workspaceId, {
      date: req.query.date,
      userId: req.session.userId,
      memberId: req.query.memberId,
    });
    res.json(overview);
  });

  router.put('/profile', validate(budgetProfileSchema), (req, res) => {
    budgetsService.updateProfile(req.workspaceId, {
      ...req.body,
      userId: req.session.userId,
    });
    const overview = budgetsService.getBudgetOverview(req.workspaceId, {
      userId: req.session.userId,
    });
    res.json(overview);
  });

  router.put('/cycle', validate(cycleIncomeSchema), (req, res) => {
    const { cycleDate, targetUserId, salaryOverride, extraIncome, savingsOverride, note } = req.body;
    budgetsService.upsertCycleIncome(req.workspaceId, {
      cycleDate,
      targetUserId,
      salaryOverride,
      extraIncome,
      savingsOverride,
      note,
      userId: req.session.userId,
    });
    const overview = budgetsService.getBudgetOverview(req.workspaceId, {
      date: cycleDate,
      userId: req.session.userId,
    });
    res.json(overview);
  });

  router.delete('/cycle', validate(budgetQuerySchema, 'query'), (req, res) => {
    const targetDate = req.query.date;
    budgetsService.clearCycleIncome(req.workspaceId, targetDate || undefined, {
      userId: req.session.userId,
      targetUserId: req.query.targetUserId,
    });
    const overview = budgetsService.getBudgetOverview(req.workspaceId, {
      date: targetDate,
      userId: req.session.userId,
      memberId: req.query.memberId,
    });
    res.json(overview);
  });

  router.put('/categories', validate(categoryBudgetsBulkSchema), (req, res) => {
    budgetsService.saveCategoryBudgets(req.workspaceId, req.body.budgets);
    const overview = budgetsService.getBudgetOverview(req.workspaceId, {
      userId: req.session.userId,
    });
    res.json(overview);
  });

  return router;
}

module.exports = { buildBudgetsRouter };
