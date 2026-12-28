const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const budget = require("../js/budget");

const cards = [
  { id: "ts", autopay_account_id: "richart" },
  { id: "ts2", autopay_account_id: "richart" },
  { id: "cube", autopay_account_id: "cathay" },
  { id: "manual" }
];
const accounts = [
  { id: "fubon", opening_balance: 10000 },
  { id: "richart", opening_balance: 200 },
  { id: "cathay", opening_balance: 5000 }
];
function bill(card_id, amount, due_date = "2026-09-22") {
  return { card_id, amount, due_date, source_type: "opening_bill", status: "pending" };
}

test("each debit account uses its balance once, only for actual unpaid bills", () => {
  const rows = [
    bill("ts", 509), bill("ts2", 100, "2026-09-20"), bill("cube", 3000),
    bill("manual", 600), { ...bill("ts", 90), source_type: "subscription" },
    { ...bill("cube", 8000), status: "paid" }, { ...bill("cube", 10), source_type: "fee" }
  ];
  const balances = budget.calculateAccountBalances({ accounts });
  const groups = budget.getAutopayFunding(cards, rows, balances);
  assert.deepEqual(groups.map((g) => [g.account.id, g.bills.length, g.amount, g.shortfall]), [
    ["richart", 2, 609, 409], ["cathay", 1, 3000, 0]
  ]);
  assert.equal(groups[0].bills[0].due_date, "2026-09-20");
  assert.deepEqual(budget.getAutopayFunding(cards, rows, []), []);
});

test("transferring a shortfall preserves spending power, then confirmation clears the reserve once", () => {
  const today = "2026-09-22";
  const input = {
    cycle: { start_date: "2026-09-01", expected_pay_date: "2026-09-30", minimum_savings: 1000 },
    accounts, creditCards: cards, cardCharges: [bill("ts", 509), bill("cube", 800)], accountTransfers: []
  };
  function snapshot() {
    const accountBalances = budget.calculateAccountBalances({ ...input, asOfDate: today });
    const summary = budget.summarizeBudget({ ...input, accountBalances }, { today });
    const funding = budget.getAutopayFunding(cards, input.cardCharges, accountBalances);
    return [summary.safeToSpend, summary.spent, summary.cardDue, accountBalances.map((a) => a.balance),
      funding.map((g) => g.shortfall)];
  }
  assert.deepEqual(snapshot(), [12891, 0, 1309, [10000, 200, 5000], [309, 0]]);
  input.accountTransfers.push({ from_account_id: "fubon", to_account_id: "richart", date: today, amount: 309 });
  assert.deepEqual(snapshot(), [12891, 0, 1309, [9691, 509, 5000], [0, 0]]);
  Object.assign(input.cardCharges[0], { status: "paid", paid_at: today, payment_account_id: "richart" });
  assert.deepEqual(snapshot(), [12891, 0, 800, [9691, 0, 5000], [0]]);
});

test("monthly sheet keeps paid accounts and permits an explicit override for failed autopay", () => {
  const source = fs.readFileSync(require.resolve("../js/app.js"), "utf8");
  const ctx = { state: { accounts, creditCards: cards } };
  for (const name of ["getAutopayAccount", "getSheetPaymentAccount"]) {
    const start = source.indexOf(`  function ${name}(`);
    vm.runInNewContext(source.slice(start, source.indexOf("\n  }", start) + 4), ctx);
  }
  const resolve = (props) => ctx.getSheetPaymentAccount({ paid: true, cardId: "ts", ...props }, "fubon");
  assert.equal(resolve({}), "richart");
  assert.equal(resolve({ cardId: "cube" }), "cathay");
  assert.equal(resolve({ cardId: "manual" }), "fubon");
  assert.equal(resolve({ rowPaymentAccountId: "fubon" }), "fubon");
  assert.equal(resolve({ previousStatus: "paid", rowPaymentAccountId: "cathay" }), "cathay");
  assert.equal(resolve({ previousStatus: "paid" }), null);
  assert.equal(resolve({ paid: false, rowPaymentAccountId: "cathay" }), null);
});
