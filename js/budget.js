(function (root) {
  const DAY_MS = 86400000;

  function toNumber(value) {
    return Number(value || 0);
  }

  function parseDate(value) {
    return new Date(`${value}T00:00:00`);
  }

  function addMonths(dateValue, months) {
    const date = parseDate(dateValue);
    const day = date.getDate();
    const next = new Date(date);
    next.setMonth(next.getMonth() + months, 1);
    const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
    next.setDate(Math.min(day, lastDay));
    return formatDate(next);
  }

  function formatDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function getCardClosingDate(cards, cardId, chargeDate) {
    const card = (cards || []).find((item) => item.id === cardId);
    if (!card || !chargeDate) return chargeDate;
    const date = parseDate(chargeDate);
    let closingMonth = date.getMonth();
    let closingYear = date.getFullYear();
    if (date.getDate() > Number(card.closing_day)) {
      closingMonth += 1;
      if (closingMonth > 11) {
        closingMonth = 0;
        closingYear += 1;
      }
    }

    const lastDay = new Date(closingYear, closingMonth + 1, 0).getDate();
    const closing = new Date(closingYear, closingMonth, Math.min(Number(card.closing_day), lastDay));
    return formatDate(closing);
  }

  function daysBetween(from, to) {
    const start = parseDate(from);
    const end = parseDate(to);
    return Math.max(0, Math.ceil((end - start) / DAY_MS));
  }

  function getCardPaymentReminders(cardCharges, currentDate, maxDays = 7) {
    const estimatedSources = new Set(["general", "advance", "installment", "subscription"]);
    return (cardCharges || [])
      .filter((row) => (
        !estimatedSources.has(row.source_type)
        && row.status !== "paid"
        && row.due_date
      ))
      .map((row) => ({
        ...row,
        daysLeft: Math.ceil((parseDate(row.due_date) - parseDate(currentDate)) / DAY_MS)
      }))
      .filter((row) => row.daysLeft <= maxDays)
      .sort((a, b) => a.daysLeft - b.daysLeft);
  }

  // A transfer funds the debit account. The bill is already reserved in cardDue.
  function getAutopayFunding(creditCards, cardCharges, accountBalances) {
    const accounts = new Map(accountBalances.map((account) => [account.id, account]));
    const cards = new Map(creditCards.map((card) => [card.id, card]));
    const groups = new Map();
    for (const bill of cardCharges) {
      if (bill.source_type !== "opening_bill" || bill.status !== "pending") continue;
      const accountId = cards.get(bill.card_id)?.autopay_account_id;
      if (!accountId) continue;
      const account = accounts.get(accountId);
      if (!account || account.is_active === false) continue;
      if (!groups.has(accountId)) {
        groups.set(accountId, { account, amount: 0, bills: [] });
      }
      const group = groups.get(accountId);
      group.bills.push(bill);
      group.amount += toNumber(bill.amount);
    }
    const byDeadline = (a, b) => (a.due_date || "9999").localeCompare(b.due_date || "9999");
    return [...groups.values()].map((group) => ({
      ...group,
      bills: group.bills.sort(byDeadline),
      shortfall: Math.max(0, group.amount - toNumber(group.account.balance))
    })).sort((a, b) => byDeadline(a.bills[0], b.bills[0]));
  }

  function isDateInCycle(dateValue, cycle) {
    return Boolean(
      cycle
      && dateValue
      && dateValue >= cycle.start_date
      && dateValue <= cycle.expected_pay_date
    );
  }

  function isSubscriptionDueInMonth(row, month) {
    if (row.is_active === false) return false;
    const billingCycle = row.billing_cycle || "monthly";
    const monthNumber = Number(String(month).slice(5, 7));
    if (billingCycle === "quarterly") return (monthNumber - Number(row.charge_month) + 12) % 3 === 0;
    if (billingCycle === "yearly") return Number(row.charge_month) === monthNumber;
    return true;
  }

  function getUnmatchedNonCardSubscriptions(subscriptions, transactions, currentMonth) {
    const candidates = (transactions || []).filter((tx) =>
      (tx.kind === "expense" || tx.kind === "advance")
      && !tx.invoice_data?.voided
      && String(tx.date || "").slice(0, 7) === currentMonth
      && tx.payment_method === "cash"
      && toNumber(tx.gross_amount || tx.amount) > 0
    );
    const dueSubs = (subscriptions || [])
      .filter((row) => isSubscriptionDueInMonth(row, currentMonth))
      .filter((row) => (row.payment_method || "cash") !== "credit_card")
      .filter((row) => toNumber(row.amount) > 0);
    const normalizeLabel = (value) => String(value || "").trim().toLowerCase().replace(/\s+/g, "");
    const titleMatches = (a, b) => {
      const left = normalizeLabel(a);
      const right = normalizeLabel(b);
      if (left.length < 2 || right.length < 2) return false;
      return left.includes(right) || right.includes(left);
    };
    const expectedDateFor = (sub) => {
      const day = Number(sub.charge_day);
      if (!day || !currentMonth) return "";
      const [year, month] = String(currentMonth).split("-").map(Number);
      if (!year || !month) return "";
      const lastDay = new Date(year, month, 0).getDate();
      return `${currentMonth}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
    };
    const daysApart = (leftDate, rightDate) => {
      if (!leftDate || !rightDate) return Infinity;
      return Math.abs(Math.round((parseDate(leftDate) - parseDate(rightDate)) / DAY_MS));
    };
    const accountMatches = (sub, tx) => (sub.account_id ? tx.account_id === sub.account_id : !tx.account_id);
    const used = new Set();
    const matched = new Set();

    // Pass 1: exact amount matches take priority.
    dueSubs.forEach((sub, subIndex) => {
      const subAmount = toNumber(sub.amount);
      const matchIndex = candidates.findIndex((tx, index) => (
        !used.has(index)
        && accountMatches(sub, tx)
        && toNumber(tx.gross_amount || tx.amount) === subAmount
      ));
      if (matchIndex !== -1) {
        used.add(matchIndex);
        matched.add(subIndex);
      }
    });

    // Pass 2: allow small fee/FX spread (<= 3% or $15) when date or title matches.
    dueSubs.forEach((sub, subIndex) => {
      if (matched.has(subIndex)) return;
      const subAmount = toNumber(sub.amount);
      const tolerance = Math.max(15, Math.round(subAmount * 0.03));
      const expectedDate = expectedDateFor(sub);
      const matchIndex = candidates.findIndex((tx, index) => {
        if (used.has(index) || !accountMatches(sub, tx)) return false;
        const txAmount = toNumber(tx.gross_amount || tx.amount);
        if (Math.abs(txAmount - subAmount) > tolerance) return false;
        return daysApart(tx.date, expectedDate) <= 5 || titleMatches(tx.title, sub.title);
      });
      if (matchIndex !== -1) {
        used.add(matchIndex);
        matched.add(subIndex);
      }
    });

    return dueSubs.filter((_, index) => !matched.has(index));
  }

  function matchSubscriptionsToUnknownTransactions(subscriptions, unknownTransactions, existingTransactions = []) {
    const normalizeLabel = (value) => String(value || "").trim().toLowerCase().replace(/\s+/g, "");
    const titleMatches = (a, b) => {
      const left = normalizeLabel(a);
      const right = normalizeLabel(b);
      if (left.length < 2 || right.length < 2) return false;
      return left.includes(right) || right.includes(left);
    };
    const expectedDateFor = (sub, month) => {
      const day = Number(sub.charge_day);
      if (!day || !month) return "";
      const [year, monthNum] = String(month).split("-").map(Number);
      if (!year || !monthNum) return "";
      const lastDay = new Date(year, monthNum, 0).getDate();
      return `${month}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
    };
    const daysApart = (leftDate, rightDate) => {
      if (!leftDate || !rightDate) return Infinity;
      return Math.abs(Math.round((parseDate(leftDate) - parseDate(rightDate)) / DAY_MS));
    };
    const paymentForSub = (sub) => {
      if (sub.payment_method === "credit_card") {
        if (!sub.credit_card_id) return null;
        return { method: "credit_card", cardId: sub.credit_card_id, accountId: null };
      }
      if (sub.account_id) {
        return { method: "account", cardId: null, accountId: sub.account_id };
      }
      return { method: "cash", cardId: null, accountId: null };
    };
    const samePayment = (sub, tx) => {
      if (sub.payment_method === "credit_card") {
        return tx.payment_method === "credit_card" && tx.credit_card_id === sub.credit_card_id;
      }
      if (tx.payment_method !== "cash") return false;
      return sub.account_id ? tx.account_id === sub.account_id : !tx.account_id;
    };
    const candidateBillingMonths = (sub, txDate) => {
      if (!txDate || String(txDate).length < 7) return [];
      const baseMonth = String(txDate).slice(0, 7);
      const months = [
        baseMonth,
        addMonths(`${baseMonth}-01`, -1).slice(0, 7),
        addMonths(`${baseMonth}-01`, 1).slice(0, 7)
      ];
      return months.filter((m) => isSubscriptionDueInMonth(sub, m));
    };
    const activeSubs = (subscriptions || [])
      .filter((sub) => sub.is_active !== false && toNumber(sub.amount) > 0 && paymentForSub(sub));
    const existingRecorded = (existingTransactions || []).filter((tx) =>
      (tx.kind === "expense" || tx.kind === "advance")
      && !tx.invoice_data?.voided
      && tx.payment_method !== "unknown"
      && toNumber(tx.gross_amount || tx.amount) > 0
      && tx.date
    );
    const unknowns = (unknownTransactions || []).filter((tx) =>
      (tx.kind === "expense" || tx.kind === "advance")
      && !tx.invoice_data?.voided
      && tx.payment_method === "unknown"
      && toNumber(tx.gross_amount || tx.amount) > 0
      && tx.date
    );
    if (!activeSubs.length || !unknowns.length) return [];

    // Pre-mark (subKey, billingMonth) slots already occupied by recorded transactions.
    const usedSubSlots = new Set();
    const usedExistingIndices = new Set();
    const subKeyOf = (sub, idx) => String(sub.id || `sub-${idx}`);
    activeSubs.forEach((sub, subIdx) => {
      const subAmount = toNumber(sub.amount);
      const tolerance = Math.max(15, Math.round(subAmount * 0.03));
      existingRecorded.forEach((tx, txIdx) => {
        if (usedExistingIndices.has(txIdx) || !samePayment(sub, tx)) return;
        const txAmount = toNumber(tx.gross_amount || tx.amount);
        if (Math.abs(txAmount - subAmount) > tolerance) return;
        for (const billingMonth of candidateBillingMonths(sub, tx.date)) {
          const slot = `${subKeyOf(sub, subIdx)}:${billingMonth}`;
          if (usedSubSlots.has(slot)) continue;
          const expectedDate = expectedDateFor(sub, billingMonth);
          const isExact = txAmount === subAmount;
          const dateClose = daysApart(tx.date, expectedDate) <= 5;
          const nameHit = titleMatches(tx.title, sub.title) || titleMatches(tx.invoice_data?.seller, sub.title);
          if (isExact && String(tx.date).slice(0, 7) === billingMonth || dateClose || nameHit) {
            usedSubSlots.add(slot);
            usedExistingIndices.add(txIdx);
            break;
          }
        }
      });
    });

    const matches = [];
    const matchedTxIndices = new Set();

    const runPass = (exactOnly) => {
      unknowns.forEach((tx, txIdx) => {
        if (matchedTxIndices.has(txIdx)) return;
        const txAmount = toNumber(tx.gross_amount || tx.amount);
        let best = null;
        activeSubs.forEach((sub, subIdx) => {
          const subAmount = toNumber(sub.amount);
          const diff = Math.abs(txAmount - subAmount);
          const tolerance = Math.max(15, Math.round(subAmount * 0.03));
          if (exactOnly ? diff !== 0 : diff > tolerance) return;
          for (const billingMonth of candidateBillingMonths(sub, tx.date)) {
            const slot = `${subKeyOf(sub, subIdx)}:${billingMonth}`;
            if (usedSubSlots.has(slot)) continue;
            const expectedDate = expectedDateFor(sub, billingMonth);
            const dayDist = daysApart(tx.date, expectedDate);
            const nameHit = titleMatches(tx.title, sub.title) || titleMatches(tx.invoice_data?.seller, sub.title);
            if (dayDist > 5 && !nameHit) continue;
            const score = (nameHit ? 0 : 1000) + diff * 10 + Math.min(dayDist, 30);
            if (!best || score < best.score) {
              best = { sub, slot, billingMonth, score };
            }
          }
        });
        if (best) {
          matchedTxIndices.add(txIdx);
          usedSubSlots.add(best.slot);
          matches.push({
            transaction: tx,
            subscription: best.sub,
            billingMonth: best.billingMonth,
            payment: paymentForSub(best.sub)
          });
        }
      });
    };

    runPass(true);
    runPass(false);
    return matches;
  }

  function createInstallmentSchedule(plan) {
    const count = Math.max(1, Math.trunc(toNumber(plan.installment_count)));
    const totalWithFees = toNumber(plan.total_amount) + toNumber(plan.fee_total);
    const base = Math.floor(totalWithFees / count);
    const firstAmount = totalWithFees - (base * (count - 1));

    return Array.from({ length: count }, (_, index) => ({
      installment_number: index + 1,
      charge_date: addMonths(plan.first_due_date, index),
      due_date: addMonths(plan.first_due_date, index),
      amount: index === 0 ? firstAmount : base
    }));
  }

  function summarizeBudget(input, extra = {}) {
    const cycle = input.cycle;
    if (!cycle) {
      return {
        totalIncome: 0,
        spent: 0,
        pending: 0,
        projected: 0,
        cashBuffer: 0,
        commitmentBuffer: 0,
        daysLeft: 0,
        daily: 0,
        cardDue: 0,
        cardDueActual: 0,
        cardDueEstimate: 0,
        accountBalance: 0,
        afterCardPayment: 0,
        safeToSpend: 0,
        futureInstallmentBalance: 0,
        subscriptionEstimate: 0
      };
    }

    const transactions = input.transactions || [];
    const reimbursements = input.reimbursements || [];
    const cardCharges = input.cardCharges || [];
    const creditCards = input.creditCards || [];
    const installmentPlans = input.installmentPlans || [];
    const incomeRecords = input.incomeRecords || [];
    const subscriptions = input.subscriptions || [];
    const today = extra.today || formatDate(new Date());
    const currentMonth = extra.currentMonth || today.slice(0, 7);
    const accountBalance = (input.accountBalances || [])
      .reduce((sum, row) => sum + toNumber(row.balance), 0);

    const recordedIncome = incomeRecords.reduce((sum, row) => sum + toNumber(row.amount), 0);
    const totalIncome = toNumber(cycle.salary_income) + toNumber(cycle.mother_support) + recordedIncome;
    // Actual statements settle the card liability. Purchases already carry spending.
    const spent = transactions
      .filter(row => row.kind !== "opening_card_bill" &&
        (!row.invoice_data || row.invoice_data.linked || !cycle.start_date || row.date >= cycle.start_date))
      .reduce((sum, row) => sum + toNumber(row.amount), 0) + toNumber(extra.spend);
    const subscriptionEstimate = getUnmatchedNonCardSubscriptions(subscriptions, transactions, currentMonth)
      .reduce((sum, row) => sum + toNumber(row.amount), 0);
    const pending = reimbursements
      .filter((row) => row.status === "pending")
      .reduce((sum, row) => sum + toNumber(row.amount), 0);
    const receivedManualReimbursements = reimbursements
      .filter((row) => row.status === "received" && !row.transaction_id)
      .reduce((sum, row) => sum + toNumber(row.amount), 0);
    const shouldDeriveStatementDate = (row) => row.source_type === "general" || row.source_type === "advance" || row.source_type === "subscription" || row.source_type === "installment";
    const statementKey = (row) => {
      const statementDate = row.card_id && row.charge_date && shouldDeriveStatementDate(row)
        ? getCardClosingDate(creditCards, row.card_id, row.charge_date)
        : row.charge_date || row.due_date;
      return row.card_id && statementDate ? `${row.card_id}:${String(statementDate).slice(0, 7)}` : "";
    };
    const actualStatementKeys = new Set(
      cardCharges
        .filter((row) => row.source_type === "opening_bill")
        .map(statementKey)
        .filter(Boolean)
    );
    const payableCardCharges = cardCharges
      .filter((row) => row.status !== "paid")
      .filter((row) => {
        const isEstimate = row.source_type === "general" || row.source_type === "advance" || row.source_type === "installment" || row.source_type === "subscription";
        return !isEstimate || !actualStatementKeys.has(statementKey(row));
      });
    const cardDueActual = payableCardCharges
      .filter((row) => row.source_type !== "general" && row.source_type !== "advance" && row.source_type !== "installment" && row.source_type !== "subscription")
      .reduce((sum, row) => sum + toNumber(row.amount), 0);
    const cardDueEstimate = payableCardCharges
      .filter((row) => row.source_type === "general" || row.source_type === "advance" || row.source_type === "installment" || row.source_type === "subscription")
      .reduce((sum, row) => sum + toNumber(row.amount), 0);
    const cardDue = cardDueActual + cardDueEstimate;

    const futureInstallmentBalance = installmentPlans
      .filter((plan) => plan.is_active !== false)
      .reduce((sum, plan) => {
        const paidNumbers = new Set(
          cardCharges
            .filter((charge) => charge.installment_plan_id === plan.id)
            .map((charge) => Number(charge.installment_number))
        );
        const futureAmount = createInstallmentSchedule(plan)
          .filter((item) => {
            if (paidNumbers.has(item.installment_number)) return false;
            if (item.charge_date <= today) return false;
            if (isDateInCycle(item.due_date, cycle)) return false;
            return item.due_date > cycle.expected_pay_date;
          })
          .reduce((subtotal, item) => subtotal + toNumber(item.amount), 0);
        return sum + futureAmount;
      }, 0) + toNumber(extra.futureCommitment);

    const projected = totalIncome + receivedManualReimbursements - spent - subscriptionEstimate;
    const cashBuffer = projected - toNumber(cycle.minimum_savings);
    const afterCardPayment = accountBalance - cardDue;
    const safeToSpend = afterCardPayment - subscriptionEstimate - futureInstallmentBalance - toNumber(cycle.minimum_savings);
    const commitmentBuffer = safeToSpend;
    const daysLeft = daysBetween(today, cycle.expected_pay_date);
    const daily = daysLeft > 0 ? Math.max(0, Math.floor(cashBuffer / daysLeft)) : Math.max(0, cashBuffer);

    return {
      totalIncome,
      spent,
      pending,
      projected,
      cashBuffer,
      commitmentBuffer,
      daysLeft,
      daily,
      cardDue,
      cardDueActual,
      cardDueEstimate,
      accountBalance,
      afterCardPayment,
      safeToSpend,
      futureInstallmentBalance,
      subscriptionEstimate
    };
  }

  function calculateAccountBalances(input) {
    const accounts = input.accounts || [];
    const transfers = input.accountTransfers || [];
    const transactions = input.transactions || [];
    const incomeRecords = input.incomeRecords || [];
    const cardCharges = input.cardCharges || [];
    const asOfDate = input.asOfDate || formatDate(new Date());

    return accounts.map((account) => {
      const opening = toNumber(account.opening_balance);
      const balanceDate = account.balance_date || "";
      const isActualAfterBalanceDate = (row) => {
        if (!row.date) return !balanceDate;
        return (!balanceDate || row.date > balanceDate) && row.date <= asOfDate;
      };
      const income = incomeRecords
        .filter((row) => row.account_id === account.id && isActualAfterBalanceDate(row))
        .reduce((sum, row) => sum + toNumber(row.amount), 0);
      const transferIn = transfers
        .filter((row) => row.to_account_id === account.id && isActualAfterBalanceDate(row))
        .reduce((sum, row) => sum + toNumber(row.amount), 0);
      const transferOut = transfers
        .filter((row) => row.from_account_id === account.id && isActualAfterBalanceDate(row))
        .reduce((sum, row) => sum + toNumber(row.amount), 0);
      const spent = transactions
        .filter((row) => (
          row.account_id === account.id
          && row.payment_method !== "credit_card"
          && isActualAfterBalanceDate(row)
        ))
        .reduce((sum, row) => sum + toNumber(row.gross_amount || row.amount), 0);
      const paidCardCharges = cardCharges
        .filter((row) => (
          row.payment_account_id === account.id
          && row.status === "paid"
          && isActualAfterBalanceDate({ date: row.paid_at || row.due_date || row.charge_date })
        ))
        .reduce((sum, row) => sum + toNumber(row.amount), 0);

      return {
        ...account,
        balance: opening + income + transferIn - transferOut - spent - paidCardCharges,
        balance_breakdown: {
          opening,
          income,
          transferIn,
          transferOut,
          spent,
          paidCardCharges
        }
      };
    });
  }

  function calculateMotherRequest(input) {
    const cycle = input.cycle || {};
    const reimbursements = input.reimbursements || [];
    const support = toNumber(cycle.mother_support);
    const pending = reimbursements
      .filter((row) => row.status === "pending" && isMotherReimbursement(row))
      .reduce((sum, row) => sum + toNumber(row.amount), 0);

    return {
      support,
      pending,
      total: support + pending
    };
  }

  function isMotherReimbursement(row) {
    return /媽媽/.test(String(row?.title || ""));
  }

  function formatMoney(value, options = {}) {
    const amount = Math.trunc(toNumber(value));
    if (options.grouping === false) return `$${amount}`;
    return new Intl.NumberFormat("zh-TW", {
      style: "currency",
      currency: "TWD",
      maximumFractionDigits: 0
    }).format(amount);
  }

  function formatMotherRequestReason(row) {
    const title = String(row?.title || "待收")
      .replace(/\s*[-－–—]\s*媽媽\s*$/u, "")
      .replace(/\s*媽媽\s*$/u, "")
      .trim();
    if (/遠雄/.test(title) && /住宿/.test(title)) return "花蓮住宿";
    return title || "待收";
  }

  function getRoundedMotherRequestTotal(total) {
    const amount = toNumber(total);
    if (amount <= 0) return 0;
    return Math.floor(amount / 10000) * 10000;
  }

  function formatMotherRequestMessage(input) {
    const request = calculateMotherRequest(input);
    const pendingRows = (input.reimbursements || [])
      .filter((row) => row.status === "pending" && isMotherReimbursement(row));
    const pendingText = pendingRows.length
      ? `+${formatMoney(request.pending)}(${pendingRows.map(formatMotherRequestReason).join("、")})`
      : "";
    const roundedTotal = getRoundedMotherRequestTotal(request.total);

    return [
      `媽媽，這個月 ${formatMoney(request.support)}${pendingText}`,
      `給我 ${formatMoney(roundedTotal, { grouping: false })} 就好`
    ].join("\n");
  }

  root.LeftBudget = {
    addMonths,
    calculateAccountBalances,
    calculateMotherRequest,
    createInstallmentSchedule,
    daysBetween,
    formatMotherRequestMessage,
    getRoundedMotherRequestTotal,
    getCardPaymentReminders,
    getAutopayFunding,
    getUnmatchedNonCardSubscriptions,
    isDateInCycle,
    matchSubscriptionsToUnknownTransactions,
    summarizeBudget,
    toNumber
  };

  if (typeof module !== "undefined") {
    module.exports = root.LeftBudget;
  }
})(typeof window !== "undefined" ? window : globalThis);
