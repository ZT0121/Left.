const assert = require("node:assert/strict");
const budget = require("../js/budget.js");

const cycle = {
  start_date: "2026-07-31",
  expected_pay_date: "2026-08-31",
  salary_income: 32000,
  mother_support: 20000,
  minimum_savings: 5000
};

function summarize(overrides = {}) {
  return budget.summarizeBudget({
    cycle,
    transactions: [],
    reimbursements: [],
    cardCharges: [],
    installmentPlans: [],
    subscriptions: [],
    ...overrides
  }, { today: "2026-08-01", currentMonth: "2026-08" });
}

{
  const result = summarize({
    transactions: [
      { kind: "expense", amount: 300, payment_method: "credit_card" }
    ],
    cardCharges: [
      { source_type: "general", amount: 300, status: "pending", card_id: "card-1", due_date: "2026-08-15" }
    ]
  });

  assert.equal(result.spent, 300);
  assert.equal(result.cardDue, 300);
  assert.equal(result.cardDueActual, 0);
  assert.equal(result.cardDueEstimate, 300);
  assert.equal(result.projected, 51700);
}

{
  const result = summarize({
    transactions: [
      { kind: "expense", amount: 300, payment_method: "credit_card" }
    ],
    cardCharges: [
      { source_type: "general", amount: 300, status: "paid", paid_at: "2026-08-15", card_id: "card-1", due_date: "2026-08-15" }
    ]
  });

  assert.equal(result.spent, 300);
  assert.equal(result.cardDue, 0);
  assert.equal(result.projected, 51700);
}

{
  const result = summarize({
    accountBalances: [
      { balance: 50000 }
    ],
    cardCharges: [
      { source_type: "general", amount: 12000, status: "pending", card_id: "card-1", due_date: "2026-08-15" }
    ],
    subscriptions: [
      { amount: 1000, billing_cycle: "monthly" }
    ]
  });

  assert.equal(result.accountBalance, 50000);
  assert.equal(result.afterCardPayment, 38000);
  assert.equal(result.safeToSpend, 32000);
}

{
  const result = summarize({
    accountBalances: [
      { balance: 50000 }
    ],
    cardCharges: [
      { source_type: "general", amount: 12000, status: "pending", card_id: "card-1", due_date: "2026-08-15" },
      { source_type: "general", amount: 3000, status: "pending", card_id: "card-1", due_date: "2026-08-15" }
    ],
    subscriptions: [
      { amount: 1000, billing_cycle: "monthly" }
    ]
  });

  assert.equal(result.afterCardPayment, 35000);
  assert.equal(result.safeToSpend, 29000);
}

{
  const result = summarize({
    cardCharges: [
      { source_type: "subscription", amount: 149, status: "pending", card_id: "card-1", due_date: "2026-08-15" }
    ]
  });

  assert.equal(result.cardDue, 149);
  assert.equal(result.cardDueActual, 0);
  assert.equal(result.cardDueEstimate, 149);
}

{
  const result = summarize({
    transactions: [
      { kind: "expense", amount: 500, payment_method: "credit_card" },
      { kind: "opening_card_bill", amount: 480 }
    ],
    cardCharges: [
      { source_type: "general", amount: 300, status: "pending", card_id: "card-1", due_date: "2026-08-15" },
      { source_type: "advance", amount: 200, status: "pending", card_id: "card-1", due_date: "2026-08-15" },
      { source_type: "installment", amount: 100, status: "pending", card_id: "card-1", due_date: "2026-08-15" },
      { source_type: "opening_bill", amount: 480, status: "pending", card_id: "card-1", due_date: "2026-08-15" }
    ]
  });

  assert.equal(result.cardDue, 480);
  assert.equal(result.cardDueActual, 480);
  assert.equal(result.cardDueEstimate, 0);
  assert.equal(result.projected, 51500);
}

{
  const result = summarize({
    transactions: [
      { kind: "expense", amount: 500, payment_method: "credit_card" },
      { kind: "opening_card_bill", amount: 480 }
    ],
    cardCharges: [
      { source_type: "general", amount: 500, status: "pending", card_id: "card-1", due_date: "2026-08-08" },
      { source_type: "opening_bill", amount: 480, status: "pending", card_id: "card-1", due_date: "2026-08-23" }
    ]
  });

  assert.equal(result.cardDue, 480);
  assert.equal(result.cardDueActual, 480);
  assert.equal(result.cardDueEstimate, 0);
}

{
  const result = summarize({
    transactions: [
      { kind: "expense", amount: 1664, payment_method: "credit_card" },
      { kind: "opening_card_bill", amount: 1664 }
    ],
    cardCharges: [
      { source_type: "general", amount: 1664, status: "pending", card_id: "card-1", charge_date: "2026-07-09", due_date: "2026-07-09" },
      { source_type: "opening_bill", amount: 1664, status: "pending", card_id: "card-1", charge_date: "2026-07-15", due_date: "2026-08-03" }
    ]
  });

  assert.equal(result.cardDue, 1664);
  assert.equal(result.cardDueActual, 1664);
  assert.equal(result.cardDueEstimate, 0);
}

{
  const result = summarize({
    transactions: [
      { kind: "expense", amount: 500, payment_method: "credit_card" },
      { kind: "opening_card_bill", amount: 480 }
    ],
    cardCharges: [
      { source_type: "general", amount: 300, status: "pending", card_id: "card-1", due_date: "2026-08-15" },
      { source_type: "advance", amount: 200, status: "pending", card_id: "card-1", due_date: "2026-08-15" },
      { source_type: "installment", amount: 100, status: "pending", card_id: "card-1", due_date: "2026-08-15" },
      { source_type: "opening_bill", amount: 480, status: "paid", paid_at: "2026-08-10", card_id: "card-1", due_date: "2026-08-15" }
    ]
  });

  assert.equal(result.cardDue, 0);
  assert.equal(result.cardDueActual, 0);
  assert.equal(result.cardDueEstimate, 0);
  assert.equal(result.projected, 51500);
}

{
  const plan = {
    id: "plan-1",
    title: "手機",
    total_amount: 12000,
    fee_total: 0,
    installment_count: 6,
    first_due_date: "2026-08-15",
    is_active: true
  };
  const result = summarize({
    accountBalances: [
      { balance: 52000 }
    ],
    transactions: [
      { kind: "installment", amount: 2000, installment_plan_id: "plan-1" }
    ],
    cardCharges: [
      { source_type: "installment", amount: 2000, status: "pending", installment_plan_id: "plan-1", installment_number: 1 }
    ],
    installmentPlans: [plan]
  });

  assert.equal(result.spent, 2000);
  assert.equal(result.cardDue, 2000);
  assert.equal(result.futureInstallmentBalance, 10000);
  assert.equal(result.commitmentBuffer, 35000);
}

{
  const result = summarize({
    subscriptions: [
      { title: "iCloud", amount: 90, is_active: true },
      { title: "Spotify", amount: 149, is_active: true },
      { title: "Disney+", amount: 2790, is_active: true, billing_cycle: "yearly", charge_month: 8 },
      { title: "Domain", amount: 1200, is_active: true, billing_cycle: "yearly", charge_month: 9 },
      { title: "Paused", amount: 500, is_active: false }
    ]
  });

  assert.equal(result.subscriptionEstimate, 3029);
  assert.equal(result.projected, 48971);
}

{
  const result = summarize({
    accountBalances: [
      { balance: 20000 }
    ],
    subscriptions: [
      { title: "Netflix", amount: 390, is_active: true, payment_method: "credit_card" },
      { title: "Rent", amount: 5000, is_active: true, payment_method: "cash" }
    ],
    cardCharges: [
      { source_type: "subscription", amount: 390, status: "pending", card_id: "card-1", due_date: "2026-08-15" }
    ]
  });

  assert.equal(result.cardDue, 390);
  assert.equal(result.subscriptionEstimate, 5000);
  assert.equal(result.safeToSpend, 9610);
}

{
  const result = summarize({
    transactions: [
      { kind: "opening_card_bill", amount: 18500 }
    ],
    cardCharges: [
      { source_type: "opening_bill", amount: 18500, status: "pending" }
    ]
  });

  assert.equal(result.spent, 0);
  assert.equal(result.cardDue, 18500);
  assert.equal(result.futureInstallmentBalance, 0);
}

{
  const result = summarize({
    transactions: [
      { kind: "advance", amount: 300, gross_amount: 900, payment_method: "credit_card" }
    ],
    reimbursements: [
      { amount: 600, status: "pending" }
    ],
    cardCharges: [
      { source_type: "advance", amount: 900, status: "pending" }
    ]
  });

  assert.equal(result.spent, 300);
  assert.equal(result.pending, 600);
  assert.equal(result.cardDue, 900);
  assert.equal(result.projected, 51700);
}

{
  const result = summarize({
    transactions: [
      { kind: "opening_card_bill", amount: 28000 }
    ],
    reimbursements: [
      { amount: 14000, status: "received", transaction_id: null }
    ]
  });

  assert.equal(result.spent, 0);
  assert.equal(result.projected, 66000);
}

{
  const result = summarize({
    transactions: [
      { id: "tx-1", kind: "advance", amount: 300, gross_amount: 900 }
    ],
    reimbursements: [
      { amount: 600, status: "received", transaction_id: "tx-1" }
    ]
  });

  assert.equal(result.spent, 300);
  assert.equal(result.projected, 51700);
}

{
  const balances = budget.calculateAccountBalances({
    accounts: [
      { id: "bank", name: "銀行", opening_balance: 1000 },
      { id: "jkopay", name: "街口支付", opening_balance: 0 }
    ],
    incomeRecords: [
      { account_id: "bank", amount: 32000 }
    ],
    accountTransfers: [
      { from_account_id: "bank", to_account_id: "jkopay", amount: 500 }
    ],
    transactions: [
      { account_id: "jkopay", payment_method: "cash", amount: 80, gross_amount: 80 }
    ]
  });

  assert.equal(balances.find((row) => row.id === "bank").balance, 32500);
  assert.equal(balances.find((row) => row.id === "jkopay").balance, 420);
}

{
  const balances = budget.calculateAccountBalances({
    accounts: [
      { id: "bank", name: "銀行", opening_balance: 5000, balance_date: "2026-07-15" }
    ],
    incomeRecords: [
      { account_id: "bank", date: "2026-07-14", amount: 1000 },
      { account_id: "bank", date: "2026-07-15", amount: 200 }
    ],
    accountTransfers: [
      { from_account_id: "bank", to_account_id: "wallet", date: "2026-07-14", amount: 500 },
      { from_account_id: "bank", to_account_id: "wallet", date: "2026-07-16", amount: 100 }
    ],
    transactions: [
      { account_id: "bank", date: "2026-07-14", payment_method: "cash", amount: 30 },
      { account_id: "bank", date: "2026-07-15", payment_method: "cash", amount: 50 }
    ]
  });

  assert.equal(balances.find((row) => row.id === "bank").balance, 4900);
}

{
  const balances = budget.calculateAccountBalances({
    accounts: [
      { id: "bank", name: "銀行", opening_balance: 45256, balance_date: "2026-08-03" }
    ],
    transactions: [
      { account_id: "bank", date: "2026-08-03", payment_method: "cash", amount: 570 },
      { account_id: "bank", date: "2026-08-04", payment_method: "cash", amount: 100 },
      { account_id: "bank", date: "2026-08-05", payment_method: "cash", amount: 200 }
    ],
    asOfDate: "2026-08-04"
  });

  assert.equal(balances.find((row) => row.id === "bank").balance, 45156);
}

{
  const balances = budget.calculateAccountBalances({
    accounts: [
      { id: "bank", name: "銀行", opening_balance: 10000, balance_date: "2026-07-01" }
    ],
    cardCharges: [
      { payment_account_id: "bank", status: "paid", paid_at: "2026-07-20", amount: 3000 },
      { payment_account_id: "bank", status: "pending", due_date: "2026-07-25", amount: 2000 },
      { payment_account_id: "bank", status: "paid", paid_at: "2026-06-30", amount: 1000 }
    ]
  });

  assert.equal(balances.find((row) => row.id === "bank").balance, 7000);
}

{
  const result = summarize({
    incomeRecords: [
      { amount: 32000 },
      { amount: 20000 }
    ]
  });

  assert.equal(result.totalIncome, 104000);
  assert.equal(result.projected, 104000);
}

{
  const result = budget.calculateMotherRequest({
    cycle,
    reimbursements: [
      { title: "媽媽信用卡帳單回補", amount: 600, status: "pending" },
      { title: "東門豆花 - 映", amount: 80, status: "pending" },
      { title: "LHiDS 磁吸板 - 請款", amount: 3758, status: "pending" },
      { amount: 300, status: "received" }
    ]
  });

  assert.equal(result.support, 20000);
  assert.equal(result.pending, 600);
  assert.equal(result.total, 20600);
}

{
  const message = budget.formatMotherRequestMessage({
    cycle,
    reimbursements: [
      { title: "遠雄住宿 - 媽媽", amount: 31080, status: "pending" },
      { title: "東門豆花 - 映", amount: 80, status: "pending" },
      { title: "LHiDS 磁吸板 - 請款", amount: 3758, status: "pending" }
    ]
  });

  assert.equal(message, [
    "媽媽，這個月 $20,000+$31,080(花蓮住宿)",
    "給我 $50000 就好"
  ].join("\n"));
}

{
  const message = budget.formatMotherRequestMessage({
    cycle,
    reimbursements: [
      { title: "LHiDS 磁吸板 - 請款", amount: 3758, status: "pending" },
      { title: "東門豆花 - 映", amount: 80, status: "pending" }
    ]
  });

  assert.equal(message, [
    "媽媽，這個月 $20,000",
    "給我 $20000 就好"
  ].join("\n"));
}

{
  const reminders = budget.getCardPaymentReminders([
    { id: "actual", source_type: "opening_bill", status: "pending", due_date: "2026-08-08" },
    { id: "estimate", source_type: "general", status: "pending", due_date: "2026-08-08" },
    { id: "installment", source_type: "installment", status: "pending", due_date: "2026-08-08" },
    { id: "paid", source_type: "opening_bill", status: "paid", due_date: "2026-08-06" },
    { id: "later", source_type: "opening_bill", status: "pending", due_date: "2026-08-20" }
  ], "2026-08-03", 7);

  assert.deepEqual(reminders.map((row) => row.id), ["actual"]);
  assert.equal(reminders[0].daysLeft, 5);
}

console.log("budget tests passed");

// Calendar dates must remain unchanged by UTC conversion, including Taiwan.
{
  const previousTimezone = process.env.TZ;
  try {
    for (const zone of ['Asia/Taipei', 'UTC', 'America/Los_Angeles']) {
      process.env.TZ = zone;
      assert.equal(budget.addMonths('2026-09-01', 1), '2026-10-01', zone);
      assert.equal(budget.addMonths('2026-01-31', 1), '2026-02-28', zone);
      assert.equal(budget.addMonths('2028-01-31', 1), '2028-02-29', zone);
      assert.equal(budget.addMonths('2026-12-03', 1), '2027-01-03', zone);
      assert.equal(budget.addMonths('2026-01-01', -1), '2025-12-01', zone);
    }
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
}
console.log('calendar timezone regression checks passed');

{
  const schedule = budget.createInstallmentSchedule({total_amount:13000,fee_total:0,installment_count:6,first_due_date:'2026-04-21'});
  assert.deepEqual(schedule.map(r=>r.amount),[2170,2166,2166,2166,2166,2166]);
  assert.equal(schedule[5].due_date,'2026-09-21');
  assert.equal(schedule[5].amount+497,2663);
  assert.equal(schedule.reduce((sum,r)=>sum+r.amount,0),13000);
}

// Quarterly costs only reserve the full payment in a matching month, including across years.
for (const [month, expected] of [["2026-08", 900], ["2026-09", 0], ["2026-11", 900], ["2027-02", 900]]) {
  const result = budget.summarizeBudget({
    cycle: { ...cycle, start_date: `${month}-01`, expected_pay_date: `${month}-28` },
    subscriptions: [{ amount: 900, billing_cycle: "quarterly", charge_month: 11, charge_day: 10, is_active: true }]
  }, { today: `${month}-01`, currentMonth: month });
  assert.equal(result.subscriptionEstimate, expected, month);
}

// Recorded cash/account transactions deduplicate matching non-card subscriptions 1-to-1.
{
  const result = summarize({
    subscriptions: [
      { id: "sub-bank-1", title: "電信費", amount: 499, payment_method: "cash", account_id: "acc-1", is_active: true },
      { id: "sub-bank-2", title: "第二筆499", amount: 499, payment_method: "cash", account_id: "acc-1", is_active: true },
      { id: "sub-cash", title: "現金固定支出", amount: 300, payment_method: "cash", account_id: null, is_active: true },
      { id: "sub-unpaid", title: "尚未指定付款方式", amount: 250, payment_method: "cash", account_id: "acc-1", is_active: true }
    ],
    transactions: [
      { kind: "expense", date: "2026-08-12", amount: 499, gross_amount: 499, payment_method: "cash", account_id: "acc-1" },
      { kind: "expense", date: "2026-08-15", amount: 300, gross_amount: 300, payment_method: "cash", account_id: null },
      { kind: "expense", date: "2026-08-16", amount: 250, gross_amount: 250, payment_method: "unknown", account_id: null }
    ]
  });
  assert.equal(result.subscriptionEstimate, 749);
  console.log("non-card subscription deduplication checks passed");
}

// Auto-assigning unknown transactions from matching subscriptions (including 700 vs 690 foreign fee spread).
{
  const subs = [
    { id: "sub-gpt", title: "ChatGPT", amount: 700, charge_day: 15, payment_method: "credit_card", credit_card_id: "card-cathay", is_active: true },
    { id: "sub-gogo", title: "GOGORO", amount: 319, charge_day: 10, payment_method: "credit_card", credit_card_id: "card-taishin", is_active: true }
  ];
  const existing = [
    { id: "tx-gogo", kind: "expense", date: "2026-12-10", title: "GOGORO", amount: 319, gross_amount: 319, payment_method: "credit_card", credit_card_id: "card-taishin" }
  ];
  const unknowns = [
    { id: "tx-gpt", kind: "expense", date: "2026-12-19", title: "App Store 訂閱", amount: 690, gross_amount: 690, payment_method: "unknown" },
    { id: "tx-dinner", kind: "expense", date: "2026-12-26", title: "火鍋", amount: 695, gross_amount: 695, payment_method: "unknown" },
    { id: "tx-gogo-dup", kind: "expense", date: "2026-12-11", title: "雜費", amount: 319, gross_amount: 319, payment_method: "unknown" }
  ];
  const matches = budget.matchSubscriptionsToUnknownTransactions(subs, unknowns, existing);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].transaction.id, "tx-gpt");
  assert.equal(matches[0].subscription.id, "sub-gpt");
  assert.deepEqual(matches[0].payment, { method: "credit_card", cardId: "card-cathay", accountId: null });
  console.log("subscription unknown-payment auto-match checks passed");
}


