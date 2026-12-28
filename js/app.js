(function () {
  const config = window.LEFT_SUPABASE || window.MYLEDGER_SUPABASE || {};
  const hasConfig = Boolean(config.url && config.anonKey);
  const recoveryLinkParams = new URLSearchParams(window.location.hash.slice(1));
  const openedFromRecoveryLink = recoveryLinkParams.get("type") === "recovery";
  const recoveryLinkTokens = {
    access_token: recoveryLinkParams.get("access_token") || "",
    refresh_token: recoveryLinkParams.get("refresh_token") || ""
  };
  const client = hasConfig && window.supabase
    ? window.supabase.createClient(config.url, config.anonKey, {
      auth: {
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: "implicit",
        persistSession: true
      }
    })
    : null;

  const state = {
    user: null,
    settings: null,
    cycle: null,
    transactions: [],
    reimbursements: [],
    creditCards: [],
    cardCharges: [],
    installmentPlans: [],
    accounts: [],
    accountTransfers: [],
    accountBalanceTransfers: [],
    accountBalanceIncomeRecords: [],
    accountBalanceTransactions: [],
    accountBalanceCardCharges: [],
    incomeRecords: [],
    subscriptions: [],
    historyCycles: [],
    historyTransactions: [],
    historyIncomeRecords: [],
    historyReimbursements: [],
    historyLoaded: false,
    passwordRecovery: false,
    recordBatch: {
      active: false,
      auto: false,
      selectedIds: new Set(),
      editableRows: [],
      limit: 30,
      monthInitialized: false
    }
  };

  const $ = (id) => document.getElementById(id);
  const money = (value) => new Intl.NumberFormat("zh-TW", {
    style: "currency",
    currency: "TWD",
    maximumFractionDigits: 0
  }).format(Number(value || 0));
  const formatDate = (date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  };
  const parseLocalDate = (value) => {
    const [year, month, day] = String(value).split("-").map(Number);
    return new Date(year, month - 1, day);
  };
  const today = () => formatDate(new Date());
  const toNumber = window.LeftBudget.toNumber;
  const supabaseUrl = String(config.url || "").replace(/\/+$/, "");
  const daysBetween = window.LeftBudget.daysBetween;
  const estimatedCardSources = new Set(["general", "advance", "installment", "subscription"]);
  const pushPublicKey = "BN6FJFRU6jNrwzJ_bhi9K-2TADOYFwIwEvahgezvjl8hs87n2DcWw_f8ts9ol0rtN7_YYDneDHubzB9ZCq3-mH8";
  const preferredCardOrder = [
    { rank: 0, patterns: ["cube", "國泰世華"], displayName: "Cube" },
    { rank: 1, patterns: ["hsbc", "匯豐"], displayName: null },
    { rank: 2, patterns: ["富邦costco", "costco", "富邦"], displayName: null },
    { rank: 3, patterns: ["台新"], displayName: null },
    { rank: 4, patterns: ["中國信託", "中信"], displayName: null }
  ];

  function currentMonth() {
    return today().slice(0, 7);
  }

  function dateForMonthDay(month, day) {
    const [year, monthIndex] = month.split("-").map(Number);
    const lastDay = new Date(year, monthIndex, 0).getDate();
    return `${month}-${String(Math.min(Number(day) || 1, lastDay)).padStart(2, "0")}`;
  }

  function isSubscriptionDueInMonth(row, month = currentMonth()) {
    if (row.is_active === false) return false;
    const billingCycle = row.billing_cycle || "monthly";
    const monthNumber = Number(String(month).slice(5, 7));
    if (billingCycle === "quarterly") return (monthNumber - Number(row.charge_month) + 12) % 3 === 0;
    if (billingCycle === "yearly") return Number(row.charge_month) === monthNumber;
    return true;
  }

  function normalizedCardName(card) {
    return String(card?.name || "").replace(/\s+/g, "").toLowerCase();
  }

  function cardPreference(card) {
    const normalized = normalizedCardName(card);
    return preferredCardOrder.find((item) => item.patterns.some((pattern) => normalized.includes(pattern.toLowerCase())));
  }

  function cardDisplayName(card) {
    return cardPreference(card)?.displayName || card?.name || "信用卡";
  }

  function sortCards(cards) {
    return [...cards].sort((a, b) => {
      const aRank = cardPreference(a)?.rank ?? 99;
      const bRank = cardPreference(b)?.rank ?? 99;
      if (aRank !== bRank) return aRank - bRank;
      return cardDisplayName(a).localeCompare(cardDisplayName(b), "zh-Hant");
    });
  }

  function isEstimatedCardCharge(row) {
    return estimatedCardSources.has(row.source_type) && !isStatementLinkedCharge(row);
  }

  function isActualStatement(row) {
    return row.source_type === "opening_bill";
  }

  function getAutopayAccount(card) {
    if (!card?.autopay_account_id) return null;
    return state.accounts.find((account) =>
      account.id === card.autopay_account_id && account.is_active !== false
    ) || null;
  }

  function getPendingAutopay(row) {
    if (row.status !== "pending" || !isActualStatement(row)) return null;
    return getAutopayAccount(state.creditCards.find((card) => card.id === row.card_id));
  }

  function autopayReminder(account, days) {
    if (days < 0) return `${account.name} · 已過繳款期限，請核對扣款結果`;
    if (!days) return `${account.name} · 今天到期，請確認是否扣款成功`;
    return `${account.name} · ${days} 天後到期，請確認餘額`;
  }

  function getCardChargeTransaction(row) {
    if (!row?.transaction_id) return null;
    return state.transactions.find((item) => item.id === row.transaction_id)
      || state.accountBalanceTransactions.find((item) => item.id === row.transaction_id)
      || null;
  }

  function getActualStatementAmount(row) {
    const transaction = getCardChargeTransaction(row);
    const transactionAmount = toNumber(transaction?.gross_amount || transaction?.amount);
    return transactionAmount > 0 ? transactionAmount : toNumber(row.amount);
  }

  function isStatementLinkedCharge(row) {
    const transaction = getCardChargeTransaction(row);
    return transaction?.kind === "opening_card_bill";
  }

  function normalizeCardChargeAmounts(rows) {
    return (rows || []).map((row) => (
      isActualStatement(row)
        ? { ...row, amount: getActualStatementAmount(row) }
        : row
    ));
  }

  function shouldDeriveStatementDate(row) {
    return row.source_type === "general" || row.source_type === "advance" || row.source_type === "subscription" || row.source_type === "installment";
  }

  function getCardStatementDate(row) {
    if (!row.card_id) return row.charge_date || row.due_date || "";
    if (isEstimatedCardCharge(row) && row.charge_date && shouldDeriveStatementDate(row)) {
      return getCardClosingDate(row.card_id, row.charge_date);
    }
    return row.charge_date || row.due_date || "";
  }

  function getEffectiveCardChargeDueDate(row) {
    if (row.source_type === "installment" && row.card_id) {
      const actual = state.cardCharges.find((item) => isActualStatement(item) && cardStatementKey(item) === cardStatementKey(row));
      if (actual?.due_date) return actual.due_date;
    }
    if (!row.card_id) return row.due_date || "";
    if (isEstimatedCardCharge(row) && row.charge_date && shouldDeriveStatementDate(row)) {
      return getCardDueDate(row.card_id, row.charge_date);
    }
    return row.due_date || "";
  }

  function cardStatementKey(row) {
    const statementDate = getCardStatementDate(row);
    return row.card_id && statementDate ? `${row.card_id}:${String(statementDate).slice(0, 7)}` : "";
  }

  function formatDifference(value) {
    const amount = toNumber(value);
    if (amount === 0) return "$0";
    return `${amount > 0 ? "+" : "-"}${money(Math.abs(amount))}`;
  }

  function cardEstimateItemKey(row) {
    if (row.transaction_id) return `tx:${row.transaction_id}`;
    if (row.source_type === "subscription" && row.id) return `subscription:${row.id}`;
    if (row.installment_plan_id && row.installment_number) {
      return `installment:${row.installment_plan_id}:${row.installment_number}`;
    }
    return [
      row.source_type,
      row.card_id,
      row.charge_date || row.due_date || "",
      row.title || "",
      toNumber(row.amount)
    ].join(":");
  }

  function uniqueCardEstimateItems(rows) {
    const seen = new Set();
    return (rows || []).filter((row) => {
      const key = cardEstimateItemKey(row);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function urlBase64ToUint8Array(value) {
    const padding = "=".repeat((4 - value.length % 4) % 4);
    const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = window.atob(base64);
    return Uint8Array.from([...raw].map((character) => character.charCodeAt(0)));
  }

  function getEstimateFor(cardId, dueDate) {
    if (!cardId || !dueDate) return 0;
    const actualRow = state.cardCharges.find((row) => isActualStatement(row) && row.card_id === cardId && row.due_date === dueDate);
    const statementKey = actualRow ? cardStatementKey(actualRow) : `${cardId}:${String(dueDate).slice(0, 7)}`;
    return uniqueCardEstimateItems([...state.cardCharges, ...getSubscriptionCardEstimateRows(), ...getUpcomingInstallmentEstimateRows()]
      .filter((row) => isEstimatedCardCharge(row) && row.card_id === cardId && cardStatementKey(row) === statementKey)
    )
      .reduce((sum, row) => sum + toNumber(row.amount), 0);
  }

  function getEstimateItemsForActual(row) {
    if (!isActualStatement(row) || !row.card_id || !row.due_date) return [];
    const key = cardStatementKey(row);
    return uniqueCardEstimateItems([...state.cardCharges, ...getSubscriptionCardEstimateRows(), ...getUpcomingInstallmentEstimateRows()]
      .filter((item) => isEstimatedCardCharge(item) && item.card_id === row.card_id && cardStatementKey(item) === key)
    )
      .sort((a, b) => String(a.charge_date || a.due_date || "").localeCompare(String(b.charge_date || b.due_date || "")));
  }

  function getSubscriptionCardEstimateRows() {
    const month = currentMonth();
    const [year, monthNumber] = month.split("-").map(Number);
    // A charge can become payable up to two calendar months later.
    const chargeMonths = [0, -1, -2].map((offset) =>
      formatDate(new Date(year, monthNumber - 1 + offset, 1)).slice(0, 7)
    );
    const realCardCharges = (state.cardCharges || [])
      .filter((charge) => (charge.source_type === "general" || charge.source_type === "advance") && charge.card_id && charge.charge_date)
      .map((charge) => ({
        card_id: charge.card_id,
        charge_date: charge.charge_date,
        title: charge.title || "",
        statement_month: getCardClosingDate(charge.card_id, charge.charge_date).slice(0, 7),
        amount: toNumber(charge.amount)
      }));
    const estimates = state.subscriptions
      .filter((row) => row.payment_method === "credit_card" && row.credit_card_id)
      .flatMap((row) => chargeMonths
        .filter((chargeMonth) => isSubscriptionDueInMonth(row, chargeMonth))
        .map((chargeMonth) => {
          const chargeDate = dateForMonthDay(chargeMonth, row.charge_day);
          return {
            id: `subscription:${row.id}:${chargeMonth}`,
            source_type: "subscription",
            title: row.title,
            card_id: row.credit_card_id,
            charge_date: chargeDate,
            due_date: getCardDueDate(row.credit_card_id, chargeDate),
            amount: toNumber(row.amount),
            status: "pending",
            created_at: row.created_at || chargeDate
          };
        })
        .filter((estimate) => estimate.charge_date.startsWith(month) || estimate.due_date >= `${month}-01`));

    const normalizeLabel = (value) => String(value || "").trim().toLowerCase().replace(/\s+/g, "");
    const titleMatches = (a, b) => {
      const left = normalizeLabel(a);
      const right = normalizeLabel(b);
      if (left.length < 2 || right.length < 2) return false;
      return left.includes(right) || right.includes(left);
    };
    const daysApart = (leftDate, rightDate) => {
      if (!leftDate || !rightDate) return Infinity;
      return Math.abs(Math.round((parseLocalDate(leftDate) - parseLocalDate(rightDate)) / 86400000));
    };
    const usedChargeIndices = new Set();
    const matchedEstimateIndices = new Set();

    // Pass 1: exact amount matches take priority (same statement month or within 5 days across closing_day).
    estimates.forEach((estimate, estIndex) => {
      const statementMonth = getCardClosingDate(estimate.card_id, estimate.charge_date).slice(0, 7);
      const matchIndex = realCardCharges.findIndex((charge, index) => (
        !usedChargeIndices.has(index)
        && charge.card_id === estimate.card_id
        && charge.amount === estimate.amount
        && (charge.statement_month === statementMonth || daysApart(charge.charge_date, estimate.charge_date) <= 5)
      ));
      if (matchIndex !== -1) {
        usedChargeIndices.add(matchIndex);
        matchedEstimateIndices.add(estIndex);
      }
    });

    // Pass 2: allow small fee/FX spread (<= 3% or $15) when charge date is near charge_day or title matches.
    estimates.forEach((estimate, estIndex) => {
      if (matchedEstimateIndices.has(estIndex)) return;
      const statementMonth = getCardClosingDate(estimate.card_id, estimate.charge_date).slice(0, 7);
      const tolerance = Math.max(15, Math.round(estimate.amount * 0.03));
      const matchIndex = realCardCharges.findIndex((charge, index) => {
        if (usedChargeIndices.has(index)) return false;
        if (charge.card_id !== estimate.card_id) return false;
        if (Math.abs(charge.amount - estimate.amount) > tolerance) return false;
        const nearChargeDay = daysApart(charge.charge_date, estimate.charge_date) <= 5;
        const sameStatementName = charge.statement_month === statementMonth && titleMatches(charge.title, estimate.title);
        return nearChargeDay || sameStatementName;
      });
      if (matchIndex !== -1) {
        usedChargeIndices.add(matchIndex);
        matchedEstimateIndices.add(estIndex);
      }
    });

    return estimates.filter((_, index) => !matchedEstimateIndices.has(index));
  }

  function getInstallmentStatementSchedule(plan) {
    // first_due_date is the legacy storage name for the first posting date.
    return window.LeftBudget.createInstallmentSchedule(plan).map((item) => {
      const chargeDate = item.charge_date || item.due_date;
      const closingDate = getCardClosingDate(plan.card_id, chargeDate);
      const actual = state.cardCharges.find((row) =>
        isActualStatement(row) && row.card_id === plan.card_id &&
        String(getCardStatementDate(row)).slice(0, 7) === closingDate.slice(0, 7)
      );
      return { ...item, charge_date: chargeDate,
        due_date: actual?.due_date || getCardDueDate(plan.card_id, chargeDate) };
    });
  }

  function getUpcomingInstallmentEstimateRows() {
    const month = currentMonth();
    const nextMonth = window.LeftBudget.addMonths(`${month}-01`, 1).slice(0, 7);
    const visibleMonths = new Set([month, nextMonth]);
    const existingKeys = new Set(
      state.cardCharges
        .filter((row) => row.installment_plan_id && row.installment_number)
        .map((row) => `${row.installment_plan_id}:${row.installment_number}`)
    );

    return state.installmentPlans
      .filter((plan) => plan.is_active !== false)
      .flatMap((plan) => getInstallmentStatementSchedule(plan)
        .filter((item) => visibleMonths.has(String(item.due_date).slice(0, 7)))
        .filter((item) => !existingKeys.has(`${plan.id}:${item.installment_number}`))
        .map((item) => ({
          id: `installment-estimate:${plan.id}:${item.installment_number}`,
          source_type: "installment",
          title: `${plan.title} ${item.installment_number}/${plan.installment_count}`,
          card_id: plan.card_id,
          installment_plan_id: plan.id,
          installment_number: item.installment_number,
          charge_date: item.charge_date,
          due_date: item.due_date,
          amount: item.amount,
          status: "pending",
          created_at: item.due_date
        })));
  }

  function getEstimatedStatementGroups() {
    const actualKeys = new Set(
      state.cardCharges
        .filter(isActualStatement)
        .map(cardStatementKey)
        .filter(Boolean)
    );
    const groups = new Map();

    uniqueCardEstimateItems([...state.cardCharges, ...getSubscriptionCardEstimateRows(), ...getUpcomingInstallmentEstimateRows()])
      .filter((row) => isEstimatedCardCharge(row) && (row.due_date || row.charge_date))
      .forEach((row) => {
        const key = cardStatementKey(row);
        if (!key || actualKeys.has(key)) return;
        const dueDate = getEffectiveCardChargeDueDate(row);
        const current = groups.get(key) || {
          key,
          card_id: row.card_id,
          due_date: dueDate,
          amount: 0,
          count: 0,
          items: [],
          first_charge_date: row.charge_date || row.created_at || "",
          last_charge_date: row.charge_date || row.created_at || ""
        };
        if (dueDate && (!current.due_date || dueDate > current.due_date)) {
          current.due_date = dueDate;
        }
        current.amount += toNumber(row.amount);
        current.count += 1;
        current.items.push(row);
        if (row.charge_date && (!current.first_charge_date || row.charge_date < current.first_charge_date)) {
          current.first_charge_date = row.charge_date;
        }
        if (row.charge_date && (!current.last_charge_date || row.charge_date > current.last_charge_date)) {
          current.last_charge_date = row.charge_date;
        }
        groups.set(key, current);
      });

    // Keep one upcoming statement per card, after its latest actual statement.
    const latestActualKeys = new Map();
    state.cardCharges.filter(isActualStatement).forEach((row) => {
      const key = cardStatementKey(row);
      if (key && key > (latestActualKeys.get(row.card_id) || "")) {
        latestActualKeys.set(row.card_id, key);
      }
    });
    const nextByCard = new Map();
    [...groups.values()]
      .sort((a, b) => a.key.localeCompare(b.key))
      .forEach((group) => {
        if (group.key <= (latestActualKeys.get(group.card_id) || "")) return;
        if (!nextByCard.has(group.card_id)) nextByCard.set(group.card_id, group);
      });
    return [...nextByCard.values()]
      .sort((a, b) => a.due_date.localeCompare(b.due_date));
  }

  function getCardStatementRows() {
    return [
      ...getEstimatedStatementGroups().map((row) => ({ ...row, row_type: "estimate" })),
      ...state.cardCharges
        .filter((row) => !isEstimatedCardCharge(row))
        .map((row) => ({ ...row, row_type: "actual" }))
    ].sort((a, b) => `${b.due_date || ""}${b.created_at || b.last_charge_date || ""}`.localeCompare(`${a.due_date || ""}${a.created_at || a.last_charge_date || ""}`));
  }

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js?v=20261228-06")
        .then((registration) => {
          registration.update()
            .catch((error) => console.warn("Service worker update check failed", error));
        })
        .catch((error) => console.warn("Service worker registration failed", error));
    });
  }

  function showToast(message, duration = 2600) {
    const toast = $("toast");
    toast.textContent = message;
    toast.hidden = false;
    window.clearTimeout(showToast.timer);
    showToast.timer = window.setTimeout(() => {
      toast.hidden = true;
    }, duration);
  }

  function setVisible(id, visible) {
    $(id).hidden = !visible;
  }

  function showConfigWarning(title, text) {
    $("configWarningTitle").textContent = title;
    $("configWarningText").innerHTML = text;
    setVisible("configWarning", true);
  }

  function formatSupabaseFetchError(error) {
    const message = error?.message || "";
    if (/failed to fetch|networkerror|load failed/i.test(message)) {
      return "無法連到 Supabase 專案。請確認 js/config.js 的 url 是 Dashboard 顯示的 Project URL，且專案沒有被暫停或刪除。";
    }
    return message;
  }

  async function checkSupabaseConnection() {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(`${supabaseUrl}/auth/v1/settings`, {
        headers: { apikey: config.anonKey },
        signal: controller.signal
      });

      if (response.status === 401 || response.status === 403) {
        return "Supabase key 驗證失敗。請確認 js/config.js 使用的是 publishable/anon key，不是 service role key。";
      }

      if (!response.ok) {
        return `Supabase 連線異常（HTTP ${response.status}）。請稍後再試，或到 Supabase Dashboard 檢查專案狀態。`;
      }

      return "";
    } catch (error) {
      console.error(error);
      if (error?.name === "AbortError") {
        return "連線等候過久。你仍可嘗試登入，或按上方重新載入。";
      }
      return formatSupabaseFetchError(error);
    } finally {
      window.clearTimeout(timeout);
    }
  }

  function getDefaultNextPayDate() {
    const date = new Date();
    return formatDate(new Date(date.getFullYear(), date.getMonth() + 1, 0));
  }

  function calculateSummary(extraSpend = 0) {
    const accountBalances = getAccountBalances();
    const simulatedCardCharge = extraSpend > 0
      ? [{ source_type: "general", amount: extraSpend, status: "pending" }]
      : [];
    return window.LeftBudget.summarizeBudget({
      ...state,
      accountBalances,
      cardCharges: [
        ...state.cardCharges,
        ...getSubscriptionCardEstimateRows(),
        ...getUpcomingInstallmentEstimateRows(),
        ...simulatedCardCharge
      ]
    }, {
      today: today(),
      currentMonth: currentMonth()
    });
  }

  function applyStatus(buffer) {
    const hero = $("heroCard");
    const pill = $("statusPill");
    const headline = $("statusHeadline");
    hero.classList.remove("safe", "warning", "danger");
    pill.classList.remove("safe", "warning", "danger");

    if (buffer < 0) {
      hero.classList.add("danger");
      pill.classList.add("danger");
      pill.textContent = "低於底線";
      if (headline) headline.textContent = "最近先緩一緩";
      return;
    }

    if (buffer <= 1000) {
      hero.classList.add("warning");
      pill.classList.add("warning");
      pill.textContent = "接近底線";
      if (headline) headline.textContent = "留下的餘裕不多";
      return;
    }

    hero.classList.add("safe");
    pill.classList.add("safe");
    pill.textContent = "高於底線";
    if (headline) headline.textContent = "目前有留住";
  }

  function renderAttentionBanner() {
    const banner = $("attentionBanner");
    const list = $("attentionList");
    if (!banner || !list) return;
    const current = today();
    const reminders = [];

    state.cardCharges
      .filter((row) => isActualStatement(row) && row.status === "pending" && row.due_date)
      .forEach((row) => {
        const days = Math.ceil((parseLocalDate(row.due_date) - parseLocalDate(current)) / 86400000);
        if (days > 3) return;
        const timing = days < 0
          ? `已逾期 ${Math.abs(days)} 天`
          : days === 0
            ? "今天到期"
            : `${days} 天後到期`;
        const autopay = getPendingAutopay(row);
        const card = state.creditCards.find((item) => item.id === row.card_id);
        reminders.push({
          type: "card",
          title: autopay ? `${cardDisplayName(card)} 全額自動扣繳` : row.title || "信用卡帳單尚未繳款",
          detail: autopay ? autopayReminder(autopay, days) : timing,
          amount: toNumber(row.amount)
        });
      });

    state.reimbursements
      .filter((row) => row.status === "pending" && Date.now() - Date.parse(row.created_at) > 86400000)
      .forEach((row) => {
        const elapsedDays = Math.floor((Date.now() - Date.parse(row.created_at)) / 86400000);
        reminders.push({
          type: "reimbursement",
          title: row.title || "待收款尚未收回",
          detail: `已等待 ${elapsedDays} 天`,
          amount: toNumber(row.amount)
        });
      });

    banner.hidden = reminders.length === 0;
    $("attentionCount").textContent = reminders.length ? `${reminders.length} 件` : "";
    list.innerHTML = reminders.map((reminder) => `
      <button class="attention-item" type="button" data-attention-type="${reminder.type}">
        <span>
          <strong>${escapeHtml(reminder.title)}</strong>
          <span>${escapeHtml(reminder.detail)}</span>
        </span>
        <strong>${money(reminder.amount)}</strong>
      </button>
    `).join("");
  }

  async function updateNotificationSetup() {
    const setup = $("notificationSetup");
    const button = $("enableNotificationsButton");
    if (!setup || !button || !state.user) return;
    const supported = "Notification" in window
      && "serviceWorker" in navigator
      && "PushManager" in window;
    if (!supported) {
      setup.hidden = false;
      button.hidden = true;
      $("notificationSetupTitle").textContent = "此瀏覽器不支援推播";
      $("notificationSetupText").textContent = "請使用最新版 Android Chrome，並將 Left. 安裝到主畫面。";
      return;
    }

    if (Notification.permission === "granted") {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      setup.hidden = Boolean(subscription);
      button.hidden = false;
      button.textContent = subscription ? "已開啟" : "完成通知設定";
      return;
    }

    setup.hidden = false;
    button.hidden = Notification.permission === "denied";
    $("notificationSetupTitle").textContent = Notification.permission === "denied"
      ? "手機通知已被封鎖"
      : "開啟手機通知";
    $("notificationSetupText").textContent = Notification.permission === "denied"
      ? "請到 Android 的網站或 App 通知設定中允許 Left. 通知。"
      : "卡費到期前 3 天、到期當天，以及待收款超過 1 天時提醒你。";
  }

  async function enablePushNotifications() {
    if (!state.user) throw new Error("請先登入");
    if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
      throw new Error("此瀏覽器不支援推播通知");
    }
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      await updateNotificationSetup();
      throw new Error("需要允許通知，才能在手機收到提醒");
    }

    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(pushPublicKey)
      });
    }
    const serialized = subscription.toJSON();
    const { error } = await client.from("push_subscriptions").upsert({
      user_id: state.user.id,
      endpoint: subscription.endpoint,
      p256dh: serialized.keys?.p256dh,
      auth: serialized.keys?.auth
    }, { onConflict: "endpoint" });
    if (error) throw error;

    showToast("手機通知已開啟");
    await updateNotificationSetup();
  }

  function renderDashboard() {
    if (!state.cycle) return;

    invoiceView?.render();
    const summary = calculateSummary();
    $("projectedSavings").textContent = money(summary.afterCardPayment);
    $("safetyBuffer").textContent = money(Math.abs(summary.safeToSpend));
    const bottomLineLabel = $("bottomLineLabel");
    if (bottomLineLabel) bottomLineLabel.textContent = summary.safeToSpend >= 0 ? "高於底線" : "低於底線";
    const safetyBreakdown = $("safetyBreakdown");
    if (safetyBreakdown) {
      const breakdownParts = [
        `帳戶 ${money(summary.accountBalance)}`,
        `未繳卡費 ${money(summary.cardDueActual)}`,
        summary.cardDueEstimate > 0 ? `未出帳預估 ${money(summary.cardDueEstimate)}` : "",
        `固定扣款 ${money(summary.subscriptionEstimate)}`,
        `未繳分期 ${money(summary.futureInstallmentBalance)}`,
        `最低保留 ${money(state.cycle.minimum_savings)}`
      ].filter(Boolean);
      safetyBreakdown.textContent = breakdownParts.join(" - ");
    }
    const monthly = window.LeftInvoices.monthly(state.accountBalanceTransactions, currentMonth());
    $("spentAmount").textContent = money(monthly.total);
    $("unknownPaymentAmount").textContent = monthly.unknown
      ? `含付款方式未知 ${money(monthly.unknown)}，尚未扣帳` : "查看本月明細";
    $("pendingAmount").textContent = money(summary.pending);
    $("dailyAllowance").textContent = money(summary.accountBalance);
    $("cardDueAmount").textContent = money(summary.cardDueActual);
    const cardDueDetail = $("cardDueDetail");
    if (cardDueDetail) {
      const month = currentMonth();
      const paidActual = state.cardCharges
        .filter((row) => isActualStatement(row) && row.status === "paid" && String(row.paid_at || "").startsWith(month))
        .reduce((sum, row) => sum + toNumber(row.amount), 0);
      cardDueDetail.textContent = `本月已繳 ${money(paidActual)} · 未出帳預估 ${money(summary.cardDueEstimate)}`;
    }
    $("futureInstallmentAmount").textContent = money(summary.futureInstallmentBalance);
    const cycleRange = $("cycleRange");
    if (cycleRange) {
      cycleRange.textContent = "";
      cycleRange.hidden = true;
    }
    $("safetyText").textContent = summary.safeToSpend >= 0
      ? `卡費、固定扣款和分期都算進去後，還比你設定的底線多 ${money(summary.safeToSpend)}。`
      : `卡費、固定扣款和分期都算進去後，還差 ${money(Math.abs(summary.safeToSpend))} 才能留到你設定的金額。`;
    applyStatus(summary.safeToSpend);
    renderCardOptions();
    renderCreditCards();
    renderStatementMonthTabs();
    renderTransactions();
    renderReimbursements();
    renderCardCharges();
    renderInstallments();
    renderAccountOptions();
    ensureStatementSheetLoaded();
    renderAccounts();
    renderAutopayFunding();
    renderTransfers();
    renderIncomeRecords();
    renderSubscriptions();
    renderWishPurchases();
    renderBillReminders();
    renderMotherRequest();
    renderAttentionBanner();
    updateNotificationSetup().catch((error) => console.warn("Notification setup check failed", error));
  }

  function syncRecordBatchMethodFields() {
    const method = $("recordBatchMethod")?.value || "credit_card";
    const cardLabel = $("recordBatchCardLabel");
    const accountLabel = $("recordBatchAccountLabel");
    if (cardLabel) cardLabel.hidden = method !== "credit_card";
    if (accountLabel) accountLabel.hidden = method !== "account";
  }

  function updateRecordBatchUI() {
    const bar = $("recordBatchBar");
    const box = $("recordBatchBox");
    const summary = $("recordBatchSummary");
    const toggle = $("recordBatchToggle");
    const heading = $("recordBatchHeading");
    const selectAllBtn = $("recordBatchSelectAll");
    const clearAllBtn = $("recordBatchClearAll");
    const applyBtn = $("recordBatchApply");
    const message = $("recordBatchMessage");
    const typeFilter = $("recordTypeFilter")?.value || "all";
    const editableRows = state.recordBatch.editableRows || [];
    const total = editableRows.length;
    const active = state.recordBatch.active && total > 0;
    const selectedCount = editableRows.filter((row) => state.recordBatch.selectedIds.has(row.id)).length;

    if (bar) bar.hidden = total === 0;
    if (box) box.hidden = !active;
    if (toggle) toggle.textContent = active ? "完成批次" : "批次改付款";
    if (summary) {
      if (active) {
        summary.textContent = `已勾選 ${selectedCount} / ${total} 筆`;
      } else if (typeFilter === "unknown_payment") {
        summary.textContent = `${total} 筆待指定付款方式`;
      } else {
        summary.textContent = `${total} 筆支出可批次改付款`;
      }
    }
    if (heading) heading.textContent = `批次修改付款方式（已選 ${selectedCount} / ${total} 筆）`;
    if (selectAllBtn) selectAllBtn.disabled = total === 0 || selectedCount === total;
    if (clearAllBtn) clearAllBtn.disabled = selectedCount === 0;
    if (applyBtn) {
      applyBtn.textContent = `套用至已勾選（${selectedCount} 筆）`;
      applyBtn.disabled = selectedCount === 0;
    }
    if (!active && message) {
      message.textContent = "";
      message.hidden = true;
    }
    syncRecordBatchMethodFields();
  }

  function renderTransactions() {
    const list = $("recordList");
    const cardsById = new Map(state.creditCards.map((card) => [card.id, card]));
    const accountsById = new Map(state.accounts.map((account) => [account.id, account]));
    const paymentInfo = (row) => {
      if (row.invoice_data?.voided) return { label: "", badgeClass: "" };
      if (row.payment_method === "unknown") {
        return { label: "付款方式未知", badgeClass: "record-badge-unknown" };
      }
      if (row.payment_method === "credit_card") {
        const card = cardsById.get(row.credit_card_id);
        return { label: card ? cardDisplayName(card) : "信用卡", badgeClass: "record-badge-payment" };
      }
      if (row.account_id) {
        const account = accountsById.get(row.account_id);
        return { label: account ? account.name : "帳戶", badgeClass: "record-badge-payment" };
      }
      return { label: "現金", badgeClass: "record-badge-payment" };
    };
    const transactionRows = [...state.transactions]
      .filter((row) => row.kind === "expense" || row.kind === "advance")
      .map((row) => {
        const payment = paymentInfo(row);
        return {
          ...row,
          activityKind: "transaction",
          activityType: row.kind === "advance" ? "代墊" : "支出",
          paymentLabel: payment.label,
          paymentBadgeClass: payment.badgeClass,
          batchEditable: !row.invoice_data?.voided && toNumber(row.gross_amount || row.amount) > 0,
          activityMeta: row.invoice_data ? [
            row.invoice_data.number,
            row.invoice_data.voided ? "已作廢" : "",
            row.payment_method === "unknown" && !row.invoice_data.voided ? "付款方式未知" : ""
          ].filter(Boolean).join(" · ") : "",
          activityDate: row.date,
          activityTitle: row.title || (row.kind === "advance" ? "代墊" : "一般支出"),
          activityAmount: row.amount,
          amountPrefix: "−"
        };
      });
    const incomeRows = state.incomeRecords.map((row) => ({
      ...row,
      activityKind: "income",
      activityType: "收入",
      activityDate: row.date,
      activityTitle: row.title || "收入",
      activityAmount: row.amount,
      amountPrefix: "+"
    }));
    const transactionDates = new Map(state.transactions.map((row) => [row.id, row.date]));
    const reimbursementRows = state.reimbursements.map((row) => ({
      ...row,
      activityKind: "reimbursement",
      activityType: row.status === "received" ? "已收回補" : "待收",
      activityDate: transactionDates.get(row.transaction_id) || row.received_at || String(row.created_at || "").slice(0, 10),
      activityTitle: row.title || "待收款",
      activityAmount: row.amount,
      amountPrefix: ""
    }));
    const transferRows = state.accountTransfers.map((row) => ({
      ...row,
      activityKind: "transfer",
      activityType: "轉帳／儲值",
      activityDate: row.date,
      activityTitle: row.title || "轉帳／儲值",
      activityMeta: `${accountsById.get(row.from_account_id)?.name || "來源"} → ${accountsById.get(row.to_account_id)?.name || "目的"}`,
      activityAmount: row.amount,
      amountPrefix: ""
    }));
    const allRows = [...transactionRows, ...incomeRows, ...reimbursementRows, ...transferRows]
      .sort((a, b) => `${b.activityDate || ""}${b.created_at || ""}`.localeCompare(`${a.activityDate || ""}${a.created_at || ""}`));
    const fullList = $("allRecordList");
    const monthSelect = $("recordMonthFilter");
    const thisMonth = currentMonth();
    const availableMonths = [...new Set(
      allRows.map((row) => String(row.activityDate || "").slice(0, 7)).filter((m) => /^\d{4}-\d{2}$/.test(m))
    )].sort((a, b) => b.localeCompare(a));
    if (!availableMonths.includes(thisMonth)) availableMonths.unshift(thisMonth);
    if (monthSelect) {
      const prevValue = monthSelect.value;
      monthSelect.innerHTML = [
        ...availableMonths.map((m) => `<option value="${m}">${m === thisMonth ? `${m}（本月）` : m}</option>`),
        '<option value="all">全部月份</option>'
      ].join("");
      if (!state.recordBatch.monthInitialized) {
        const defaultMonth = allRows.some((r) => String(r.activityDate || "").slice(0, 7) === thisMonth)
          ? thisMonth
          : (availableMonths[0] || "all");
        monthSelect.value = defaultMonth;
        state.recordBatch.monthInitialized = true;
      } else if (prevValue === "all" || availableMonths.includes(prevValue)) {
        monthSelect.value = prevValue;
      } else {
        monthSelect.value = thisMonth;
      }
    }
    const monthFilter = monthSelect?.value || "all";
    const searchText = $("recordSearch")?.value.trim().toLocaleLowerCase("zh-Hant") || "";
    const typeFilter = $("recordTypeFilter")?.value || "all";
    const matchesTypeAndSearch = (row) => {
      const isUnknownPayment = row.activityKind === "transaction"
        && row.payment_method === "unknown"
        && !row.invoice_data?.voided;
      const matchesType = typeFilter === "all"
        || (typeFilter === "unknown_payment" ? isUnknownPayment : row.activityKind === typeFilter);
      const searchable = `${row.activityTitle || ""} ${row.activityType || ""} ${row.paymentLabel || ""} ${row.activityMeta || ""}`.toLocaleLowerCase("zh-Hant");
      return matchesType && (!searchText || searchable.includes(searchText));
    };
    const allMonthMatched = allRows.filter(matchesTypeAndSearch);
    const filteredRows = monthFilter === "all"
      ? allMonthMatched
      : allMonthMatched.filter((row) => String(row.activityDate || "").slice(0, 7) === monthFilter);
    const limit = Math.max(30, Number(state.recordBatch.limit || 30));
    const visibleRows = filteredRows.slice(0, limit);
    const remainingCount = Math.max(0, filteredRows.length - visibleRows.length);
    const editableRows = visibleRows.filter((row) => row.activityKind === "transaction" && row.batchEditable);
    state.recordBatch.editableRows = editableRows;
    if (!editableRows.length && state.recordBatch.active) {
      state.recordBatch.active = false;
      state.recordBatch.auto = false;
      state.recordBatch.selectedIds.clear();
    }
    const subAutoBox = $("recordSubAutoBox");
    if (subAutoBox) {
      const unknownRows = filteredRows.filter((row) =>
        row.activityKind === "transaction" && row.payment_method === "unknown" && row.batchEditable
      );
      const subMatches = window.LeftBudget?.matchSubscriptionsToUnknownTransactions
        ? window.LeftBudget.matchSubscriptionsToUnknownTransactions(
          state.subscriptions, unknownRows, state.accountBalanceTransactions
        )
        : [];
      state.recordBatch.subMatches = subMatches;
      if (subMatches.length) {
        const targetLabel = (payment) => {
          if (payment.method === "credit_card") {
            const card = cardsById.get(payment.cardId);
            return card ? cardDisplayName(card) : "信用卡";
          }
          if (payment.method === "account") {
            return accountsById.get(payment.accountId)?.name || "帳戶";
          }
          return "現金";
        };
        subAutoBox.innerHTML = `
          <div class="invoice-batch-header">
            <strong>偵測到 ${subMatches.length} 筆符合固定扣款</strong>
          </div>
          ${subMatches.map((m) => `<p class="record-meta">${escapeHtml(m.transaction.date)} · ${money(m.transaction.amount)} → ${escapeHtml(targetLabel(m.payment))}（對應：${escapeHtml(m.subscription.title || "固定扣款")}）</p>`).join("")}
          <button class="primary-button full-width" id="recordSubAutoApply" type="button">一鍵套用固定扣款付款方式（${subMatches.length} 筆）</button>
        `;
        subAutoBox.hidden = false;
      } else {
        subAutoBox.innerHTML = "";
        subAutoBox.hidden = true;
      }
    }
    updateRecordBatchUI();

    if (!allRows.length) {
      list.innerHTML = '<p class="empty-state">還沒有紀錄。記下第一筆收入或支出吧。</p>';
      if (fullList) fullList.innerHTML = '<p class="empty-state">還沒有任何紀錄。</p>';
      return;
    }

    const formatGroupHeading = (dateStr) => {
      if (!dateStr) return "未填日期";
      const todayStr = today();
      const yesterdayDate = parseLocalDate(todayStr);
      yesterdayDate.setDate(yesterdayDate.getDate() - 1);
      const yesterdayStr = formatDate(yesterdayDate);
      const weekday = ["日", "一", "二", "三", "四", "五", "六"][parseLocalDate(dateStr).getDay()];
      if (dateStr === todayStr) return `今天 · ${dateStr}（週${weekday}）`;
      if (dateStr === yesterdayStr) return `昨天 · ${dateStr}（週${weekday}）`;
      return `${dateStr}（週${weekday}）`;
    };

    const batchActive = state.recordBatch.active && editableRows.length > 0;
    const renderRow = (row, showActions, includeDate) => {
      let actions = "";
      if (showActions && row.activityKind === "transaction") {
        actions = `<button type="button" data-edit="${row.id}">編輯</button><button type="button" data-delete="${row.id}">刪除</button>`;
      } else if (showActions && row.activityKind === "income") {
        actions = `<button type="button" data-delete-income="${row.id}">刪除</button>`;
      } else if (showActions && row.activityKind === "reimbursement") {
        actions = `${row.status === "pending" ? `<button type="button" data-received="${row.id}">標記已收</button>` : ""}<button type="button" data-delete-reimbursement="${row.id}">刪除</button>`;
      } else if (showActions && row.activityKind === "transfer") {
        actions = `<button type="button" data-delete-transfer="${row.id}">刪除</button>`;
      }

      const canBatch = showActions && batchActive && row.activityKind === "transaction" && row.batchEditable;
      const isSelected = canBatch && state.recordBatch.selectedIds.has(row.id);
      const checkbox = canBatch
        ? `<input type="checkbox" class="record-batch-check" data-record-batch="${row.id}" aria-label="選取 ${escapeHtml(row.activityTitle)}" ${isSelected ? "checked" : ""}>`
        : "";
      const badgeKind = row.activityKind === "transaction"
        ? (row.kind === "advance" ? "advance" : "expense")
        : row.activityKind;
      const badges = [
        checkbox,
        `<span class="record-badge record-badge-${badgeKind}">${escapeHtml(row.activityType)}</span>`,
        row.paymentLabel ? `<span class="record-badge ${row.paymentBadgeClass}">${escapeHtml(row.paymentLabel)}</span>` : ""
      ].filter(Boolean).join("");

      const cleanMeta = row.invoice_data
        ? [row.invoice_data.number, row.invoice_data.voided ? "已作廢" : ""].filter(Boolean).join(" · ")
        : row.activityMeta;
      const details = [
        includeDate ? (row.activityDate || "未填日期") : "",
        cleanMeta,
        row.kind === "advance" ? `總金額 ${money(row.gross_amount)}` : ""
      ].filter(Boolean).join(" · ");

      const itemClasses = [
        "record-item",
        canBatch ? "is-batch-selectable" : "",
        isSelected ? "is-batch-selected" : ""
      ].filter(Boolean).join(" ");

      return `
      <article class="${itemClasses}"${canBatch ? ` data-record-batch-item="${row.id}"` : ""}>
        <div>
          <div class="record-title-row">${badges}<p class="record-title">${escapeHtml(row.activityTitle)}</p></div>
          ${details ? `<p class="record-meta">${escapeHtml(details)}</p>` : ""}
        </div>
        <div class="record-amount">${row.amountPrefix}${money(row.activityAmount)}</div>
        ${actions ? `<div class="record-actions">${actions}</div>` : ""}
      </article>
    `;
    };

    list.innerHTML = allRows.slice(0, 3).map((row) => renderRow(row, false, true)).join("");
    if (fullList) {
      if (!filteredRows.length) {
        const otherMonthsCount = monthFilter !== "all" ? allMonthMatched.length : 0;
        fullList.innerHTML = otherMonthsCount
          ? `<div class="empty-state"><p>${escapeHtml(monthFilter)} 找不到符合條件的紀錄（其他月份還有 ${otherMonthsCount} 筆）。</p><button class="secondary-button records-load-more" type="button" data-show-all-months>切換全部月份</button></div>`
          : '<p class="empty-state">找不到符合條件的紀錄。</p>';
      } else {
        const grouped = new Map();
        visibleRows.forEach((row) => {
          const key = row.activityDate || "";
          if (!grouped.has(key)) grouped.set(key, []);
          grouped.get(key).push(row);
        });
        const otherMonthsHint = monthFilter !== "all" && typeFilter === "unknown_payment" && allMonthMatched.length > filteredRows.length
          ? `<button class="secondary-button full-width records-load-more" type="button" data-show-all-months>其他月份還有 ${allMonthMatched.length - filteredRows.length} 筆付款方式未知 · 切換全部月份</button>`
          : "";
        const loadMoreButton = remainingCount > 0
          ? `<button class="secondary-button full-width records-load-more" type="button" data-load-more-records>顯示更多（還有 ${remainingCount} 筆）</button>`
          : "";
        fullList.innerHTML = [...grouped.entries()].map(([dateStr, items]) => `
          <div class="record-date-group">
            <p class="record-date-heading">${escapeHtml(formatGroupHeading(dateStr))}</p>
            ${items.map((row) => renderRow(row, true, false)).join("")}
          </div>
        `).join("") + loadMoreButton + otherMonthsHint;
      }
    }
  }

  function renderWishPurchases() {
    const list = $("wishPurchaseList");
    if (!list) return;

    const rows = [...state.transactions]
      .filter((row) => row.kind === "expense" && row.payment_method === "credit_card")
      .sort((a, b) => `${b.date || ""}${b.created_at || ""}`.localeCompare(`${a.date || ""}${a.created_at || ""}`))
      .slice(0, 8);

    if (!rows.length) {
      list.innerHTML = '<p class="empty-state">還沒有從這裡記下購物。試算後可以直接記成信用卡支出。</p>';
      return;
    }

    const cardsById = new Map(state.creditCards.map((card) => [card.id, card]));
    list.innerHTML = rows.map((row) => {
      const card = cardsById.get(row.credit_card_id);
      return `
        <article class="record-item">
          <div>
            <p class="record-title">${escapeHtml(row.title || "一般消費")}</p>
            <p class="record-meta">${row.date || "未填日期"} · ${escapeHtml(cardDisplayName(card))}</p>
          </div>
          <div class="record-amount">${money(row.amount)}</div>
          <div class="record-actions">
            <button type="button" data-edit-wish="${row.id}">編輯</button>
            <button type="button" data-delete-wish="${row.id}">刪除</button>
          </div>
        </article>
      `;
    }).join("");
  }

  function renderReimbursements() {
    const list = $("reimbursementList");
    const transactionDates = new Map(state.transactions.map((row) => [row.id, row.date]));
    const rows = [...state.reimbursements]
      .filter((row) => row.status === "pending")
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === "pending" ? -1 : 1;
        return String(b.created_at).localeCompare(String(a.created_at));
      });

    if (!rows.length) {
      list.innerHTML = '<p class="empty-state">目前沒有等著收回的款項。</p>';
      return;
    }

    list.innerHTML = rows.map((row) => `
      <article class="record-item">
        <div>
          <p class="record-title">${escapeHtml(row.title || "待收款")}</p>
          <p class="record-meta">${transactionDates.get(row.transaction_id) || String(row.created_at || "").slice(0, 10)} · ${row.status === "received" ? `已收 ${row.received_at || ""}` : "未收"}</p>
        </div>
        <div class="record-amount">${money(row.amount)}</div>
        <div class="record-actions">
          ${row.status === "pending" ? `<button type="button" data-received="${row.id}">標記已收</button>` : ""}
          <button type="button" data-delete-reimbursement="${row.id}">刪除</button>
        </div>
      </article>
    `).join("");
  }

  function compactText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function setupListTabs() {
    if ($("listTabs")) return;

    const sections = [
      { id: "recordSection", key: "records", listId: "recordList", label: "近期紀錄" },
      { id: "reimbursementSection", key: "reimbursements", listId: "reimbursementList", label: "待收款" },
      { id: "billReminderSection", key: "billReminders", listId: "billReminderList", label: "帳單提醒" },
      { id: "cardChargeSection", key: "cardCharges", listId: "cardChargeList", label: "信用卡明細" },
      { id: "installmentSection", key: "installments", listId: "installmentList", label: "分期計畫" }
    ].map((item) => ({
      ...item,
      section: $(item.listId)?.closest(".list-section")
    })).filter((item) => item.section);

    if (!sections.length) return;

    sections.forEach((item) => {
      if (item.key === "billReminders") item.label = "帳單提醒";
      if (item.key === "cardCharges") item.label = "信用卡帳單";
      if (item.key === "installments") item.label = "分期計畫";
    });

    const nav = document.createElement("nav");
    nav.id = "listTabs";
    nav.className = "list-tabs";
    nav.setAttribute("aria-label", "資料清單");

    sections.forEach((item) => {
      item.section.id = item.id;
      item.section.classList.add("collapsible-list-section");
      item.section.classList.remove("active");

      const button = document.createElement("button");
      button.className = "list-tab-button";
      button.type = "button";
      button.dataset.listSection = item.id;
      button.dataset.listKey = item.key;
      button.innerHTML = `<span>${item.label}</span><strong class="list-tab-count">0</strong>`;
      nav.appendChild(button);
    });

    sections[0].section.before(nav);

    nav.addEventListener("click", (event) => {
      const button = event.target.closest(".list-tab-button");
      if (!button) return;
      const shouldOpen = !button.classList.contains("active");
      nav.querySelectorAll(".list-tab-button").forEach((item) => {
        item.classList.toggle("active", shouldOpen && item === button);
      });
      sections.forEach((item) => {
        item.section.classList.toggle("active", shouldOpen && item.id === button.dataset.listSection);
      });
    });
  }

  function updateListTabCounts() {
    const nav = $("listTabs");
    if (!nav) return;
    const counts = {
      records: state.transactions.filter((row) => row.kind === "expense" || row.kind === "advance").length,
      reimbursements: state.reimbursements.filter((row) => row.status === "pending").length,
      billReminders: getBillReminderRows().length,
      cardCharges: getCardStatementRows().length,
      installments: state.installmentPlans.length
    };
    nav.querySelectorAll(".list-tab-button").forEach((button) => {
      const count = counts[button.dataset.listKey] || 0;
      const badge = button.querySelector(".list-tab-count");
      if (badge) badge.textContent = count;
      button.classList.toggle("has-items", count > 0);
    });
  }

  function openListSection(sectionId) {
    const nav = $("listTabs");
    if (!nav) return;
    nav.querySelectorAll(".list-tab-button").forEach((button) => {
      button.classList.toggle("active", button.dataset.listSection === sectionId);
    });
    document.querySelectorAll(".collapsible-list-section").forEach((section) => {
      section.classList.toggle("active", section.id === sectionId);
    });
  }

  let detailHistoryActive = false;

  function closeDetailView() {
    document.body.classList.remove("detail-view-active");
    $("dashboard")?.classList.remove("detail-view");
    $("detailHeader").hidden = true;
    document.querySelectorAll(".tab-button[data-panel]").forEach((item) => item.classList.remove("active"));
    document.querySelectorAll(".work-panel").forEach((item) => item.classList.remove("active"));
    $("openAppMenuButton")?.classList.remove("active");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openDetailView(panelId, title, pushHistory = true) {
    const panel = $(panelId);
    if (!panel) return;
    document.querySelectorAll(".tab-button[data-panel]").forEach((item) => {
      item.classList.toggle("active", item.dataset.panel === panelId);
    });
    document.querySelectorAll(".work-panel").forEach((item) => item.classList.remove("active"));
    panel.classList.add("active");
    document.body.classList.add("detail-view-active");
    $("dashboard").classList.add("detail-view");
    $("detailTitle").textContent = title;
    $("detailHeader").hidden = false;
    $("appMenuBackdrop").hidden = true;
    $("openAppMenuButton")?.classList.toggle("active", Boolean(document.querySelector(`.app-menu [data-panel="${panelId}"]`)));
    if (pushHistory && !detailHistoryActive) {
      window.history.pushState({ ...(window.history.state || {}), leftDetail: true }, "");
      detailHistoryActive = true;
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function showPendingStatements() {
    const list = $("cardChargeList");
    list.dataset.cardStatementTab = "actual";
    renderCardCharges();
    openDetailView("cardPanel", "信用卡與帳單");
    list.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function showPendingCardEstimateDetails() {
    const list = $("cardChargeList");
    if (!list) return;
    list.dataset.cardStatementTab = "estimate";
    renderCardCharges();
    document.querySelector('[data-panel="cardPanel"]')?.click();
    const target = list.closest(".list-section") || list;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    if (!getEstimatedStatementGroups().length) {
      showToast("目前沒有未出帳預估明細");
    }
  }

  function showReimbursementDetails() {
    const list = $("reimbursementList");
    if (!list) return;
    openDetailView("reimbursementPanel", "待收款");
    $("reimbursementPanel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (!state.reimbursements.some((row) => row.status === "pending")) {
      showToast("目前沒有待收款明細");
    }
  }

  function showIncomeDetails() {
    const panelButton = document.querySelector('[data-panel="incomePanel"]');
    if (panelButton) panelButton.click();
    const target = $("incomeList") || $("incomePanel");
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (!state.incomeRecords.length) {
      showToast("目前沒有收入明細");
    }
  }

  function showInstallmentDetails() {
    const list = $("installmentList");
    if (!list) return;
    document.querySelector('[data-panel="installmentPanel"]')?.click();
    const target = list.closest(".list-section") || list;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    if (!state.installmentPlans.length) {
      showToast("目前沒有分期細項");
    }
  }

  function makeMetricClickable(amountId, label, handler) {
    const metric = $(amountId)?.closest(".metric-card");
    if (!metric) return;
    metric.classList.add("clickable-metric");
    metric.setAttribute("role", "button");
    metric.setAttribute("tabindex", "0");
    metric.setAttribute("aria-label", label);
    metric.addEventListener("click", handler);
    metric.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      handler();
    });
  }

  function renderCardOptions() {
    const activeCards = sortCards(state.creditCards.filter((card) => card.is_active));
    const options = activeCards.length
      ? activeCards.map((card) => `<option value="${card.id}">${escapeHtml(cardDisplayName(card))}</option>`).join("")
      : '<option value="">請先新增信用卡</option>';

    ["expenseCardSelect", "advanceCardSelect", "openingBillCardSelect", "installmentCardSelect", "cardFeeCardSelect", "subscriptionCardSelect", "editCardSelect", "recordBatchCard"].forEach((id) => {
      const select = $(id);
      if (!select) return;
      const prev = select.value;
      select.innerHTML = options;
      if (id === "recordBatchCard" && prev && activeCards.some((card) => card.id === prev)) {
        select.value = prev;
      }
    });
    document.querySelectorAll("[data-sheet-card]").forEach((select) => {
      const value = select.value;
      select.innerHTML = options;
      if (value) select.value = value;
    });

    toggleCardFields();
    fillOpeningBillDatesFromCard();
  }

  function renderAccountOptions() {
    const activeAccounts = state.accounts.filter((account) => account.is_active !== false);
    const preferredIncomeAccount = getPreferredIncomeAccount(activeAccounts);
    const options = activeAccounts.length
      ? activeAccounts.map((account) => `<option value="${account.id}">${escapeHtml(account.name)}</option>`).join("")
      : '<option value="">請先新增帳戶</option>';
    const incomeOptions = activeAccounts.length
      ? activeAccounts.map((account) => `<option value="${account.id}"${account.id === preferredIncomeAccount?.id ? " selected" : ""}>${escapeHtml(account.name)}</option>`).join("")
      : options;

    ["expenseAccountSelect", "advanceAccountSelect", "incomeAccountSelect", "transferFromSelect", "transferToSelect", "subscriptionAccountSelect", "editAccountSelect", "recordBatchAccount"].forEach((id) => {
      const select = $(id);
      if (!select) return;
      const prev = select.value;
      select.innerHTML = id === "incomeAccountSelect" ? incomeOptions : options;
      if (id === "recordBatchAccount" && prev && activeAccounts.some((account) => account.id === prev)) {
        select.value = prev;
      }
    });
    const statementPaymentSelect = $("statementSheetPaymentAccount");
    if (statementPaymentSelect) {
      const value = statementPaymentSelect.value;
      statementPaymentSelect.innerHTML = activeAccounts.length
        ? `<option value="">不指定</option>${options}`
        : '<option value="">不指定</option>';
      if (value) statementPaymentSelect.value = value;
    }

    const autopaySelect = $("cardAutopayAccount");
    const selected = autopaySelect.value;
    autopaySelect.innerHTML = '<option value="">手動繳款</option>' + activeAccounts
      .filter((account) => account.type === "bank")
      .map((account) => `<option value="${account.id}">全額自動扣繳 · ${escapeHtml(account.name)}</option>`).join("");
    if (selected) autopaySelect.value = selected;
    document.querySelectorAll("#statementSheetRows tr").forEach((row) => {
      renderSheetPaymentOptions(row, row.querySelector("[data-sheet-payment-account]").value);
    });
    selectPreferredIncomeAccount(activeAccounts);
  }

  function getPreferredIncomeAccount(accounts) {
    return accounts.find((account) => {
      const name = String(account.name || "").replace(/\s+/g, "").toLowerCase();
      return name.includes("富邦") || name.includes("fubon");
    });
  }

  function selectPreferredIncomeAccount(accounts) {
    const select = $("incomeAccountSelect");
    const preferredAccount = getPreferredIncomeAccount(accounts);
    if (select && preferredAccount) select.value = preferredAccount.id;
  }

  function getAccountBalances() {
    return window.LeftBudget.calculateAccountBalances({
      ...state,
      accountTransfers: state.accountBalanceTransfers,
      incomeRecords: state.accountBalanceIncomeRecords,
      transactions: state.accountBalanceTransactions,
      cardCharges: state.accountBalanceCardCharges,
      asOfDate: today()
    });
  }

  function getFundingAccount(destinationId) {
    const accounts = state.accounts.filter((account) => account.is_active !== false &&
      account.type === "bank" && account.id !== destinationId && /富邦|fubon/i.test(account.name));
    return accounts.length === 1 ? accounts[0] : null;
  }

  function getFundingGroups() {
    return window.LeftBudget.getAutopayFunding(state.creditCards, state.cardCharges, getAccountBalances());
  }

  function renderAutopayFunding() {
    const groups = getFundingGroups();
    $("autopayPanel").hidden = !groups.length;
    $("autopayFunding").innerHTML = groups.map(({ account, bills, amount, shortfall }) => {
      const source = getFundingAccount(account.id);
      const deadline = bills[0].due_date;
      const dueText = deadline ? `${bills.length > 1 ? "最近" : ""}繳款期限 ${deadline}` : "未填繳款期限";
      const action = source ? `記錄從${source.name}轉入` : "記錄轉入";
      return `
        <article class="funding-row">
          <div class="funding-title">
            <strong>${escapeHtml(account.name)}</strong>
            <strong class="${shortfall ? "funding-short" : "funding-ready"}">${shortfall ? `還差 ${money(shortfall)}` : "已備足"}</strong>
          </div>
          <p class="record-meta">待扣 ${money(amount)} · 帳本餘額 ${money(account.balance)}</p>
          <p class="record-meta">${bills.length} 張帳單 · ${dueText}</p>
          ${shortfall ? `<button class="secondary-button" type="button" data-fund-account="${account.id}">${escapeHtml(action)} ${money(shortfall)}</button>` : ""}
        </article>
      `;
    }).join("");
    const total = groups.reduce((sum, group) => sum + group.shortfall, 0);
    $("autopayFundingNote").textContent = total
      ? `合計需補 ${money(total)}。請先在銀行轉帳，再到這裡記錄。`
      : "已為實際帳單備足款項。銀行扣款成功後，請到帳單確認。";
  }

  function prepareFundingTransfer(accountId) {
    const group = getFundingGroups().find((item) => item.account.id === accountId);
    if (!group?.shortfall) return;
    const form = $("transferForm");
    if ($("transferAmount").value || $("transferTitle").value) {
      if (!window.confirm("已有未儲存的轉帳內容，要改填這筆備款嗎？")) return;
    }
    const source = getFundingAccount(accountId);
    openDetailView("accountPanel", "帳戶");
    form.closest("details").open = true;
    $("transferFromSelect").value = source?.id || "";
    $("transferToSelect").value = accountId;
    $("transferDate").value = today();
    $("transferTitle").value = "信用卡自動扣繳備款";
    $("transferAmount").value = group.shortfall;
    form.scrollIntoView({ block: "center" });
    $(source ? "transferAmount" : "transferFromSelect").focus({ preventScroll: true });
  }

  function renderAccounts() {
    const list = $("accountList");
    if (!list) return;
    const rows = getAccountBalances();
    if (!rows.length) {
      list.innerHTML = '<p class="empty-state">先新增一個帳戶，之後就能記錄餘額和轉帳。</p>';
      return;
    }

    const typeLabel = {
      bank: "銀行",
      wallet: "電子錢包",
      cash: "現金",
      other: "其他"
    };

    list.innerHTML = rows.map((account) => {
      const breakdown = account.balance_breakdown || {};
      const detail = `原有 ${money(breakdown.opening)} + 收入 ${money(breakdown.income)} + 轉入 ${money(breakdown.transferIn)} - 轉出 ${money(breakdown.transferOut)} - 支出 ${money(breakdown.spent)} - 繳卡費 ${money(breakdown.paidCardCharges)}`;
      return `
      <article class="record-item">
        <div>
          <p class="record-title">${escapeHtml(account.name)}</p>
          <p class="record-meta">${typeLabel[account.type] || "其他"} · ${account.balance_date || "未設定日期"} 的餘額是 ${money(account.opening_balance)}</p>
          <p class="record-meta">${detail}</p>
        </div>
        <div class="record-amount">${money(account.balance)}</div>
        <div class="record-actions">
          <button type="button" data-edit-account="${account.id}">編輯</button>
          <button type="button" data-delete-account="${account.id}">刪除</button>
        </div>
      </article>
    `;
    }).join("");
  }

  function renderTransfers() {
    const list = $("transferList");
    if (!list) return;
    const accountsById = new Map(state.accounts.map((account) => [account.id, account]));
    const rows = [...state.accountTransfers]
      .sort((a, b) => `${b.date}${b.created_at}`.localeCompare(`${a.date}${a.created_at}`))
      .slice(0, 8);

    if (!rows.length) {
      list.innerHTML = '<p class="empty-state">還沒有轉帳或儲值紀錄。</p>';
      return;
    }

    list.innerHTML = rows.map((row) => `
      <article class="record-item">
        <div>
          <p class="record-title">${escapeHtml(row.title || "轉帳／儲值")}</p>
          <p class="record-meta">${row.date} · ${escapeHtml(accountsById.get(row.from_account_id)?.name || "來源")} → ${escapeHtml(accountsById.get(row.to_account_id)?.name || "目的")}</p>
        </div>
        <div class="record-amount">${money(row.amount)}</div>
        <div class="record-actions">
          <button type="button" data-delete-transfer="${row.id}">刪除</button>
        </div>
      </article>
    `).join("");
  }

  function renderIncomeRecords() {
    const list = $("incomeList");
    if (!list) return;
    const accountsById = new Map(state.accounts.map((account) => [account.id, account]));
    const rows = [...state.incomeRecords]
      .sort((a, b) => `${b.date}${b.created_at}`.localeCompare(`${a.date}${a.created_at}`))
      .slice(0, 8);

    if (!rows.length) {
      list.innerHTML = '<p class="empty-state">還沒記過收入。</p>';
      return;
    }

    const typeLabel = {
      salary: "薪水",
      mother: "媽媽支援",
      other: "其他收入"
    };

    list.innerHTML = rows.map((row) => `
      <article class="record-item">
        <div>
          <p class="record-title">${escapeHtml(row.title || typeLabel[row.income_type] || "收入")}</p>
          <p class="record-meta">${row.date} · ${typeLabel[row.income_type] || "收入"} · ${escapeHtml(accountsById.get(row.account_id)?.name || "未指定帳戶")}</p>
        </div>
        <div class="record-amount">${money(row.amount)}</div>
        <div class="record-actions">
          <button type="button" data-delete-income="${row.id}">刪除</button>
        </div>
      </article>
    `).join("");
  }

  function renderSubscriptions() {
    const list = $("subscriptionList");
    if (!list) return;
    const cardsById = new Map(state.creditCards.map((card) => [card.id, card]));
    const accountsById = new Map(state.accounts.map((account) => [account.id, account]));
    const rows = [...state.subscriptions]
      .sort((a, b) => Number(a.charge_day) - Number(b.charge_day) || String(a.title).localeCompare(String(b.title)));

    if (!rows.length) {
      list.innerHTML = '<p class="empty-state">還沒有固定扣款。</p>';
      return;
    }

    list.innerHTML = rows.map((row) => {
      const payTarget = row.payment_method === "credit_card"
        ? cardDisplayName(cardsById.get(row.credit_card_id))
        : accountsById.get(row.account_id)?.name || "帳戶／現金";
      const statusText = row.is_active === false ? "已停用" : isRecorded ? "本月已記入" : "本月待記入";

      return `
        <article class="record-item">
          <div>
            <p class="record-title">${escapeHtml(row.title)}</p>
            <p class="record-meta">每月 ${row.charge_day} 日 · ${escapeHtml(payTarget)} · ${statusText}</p>
          </div>
          <div class="record-amount">${money(row.amount)}</div>
          <div class="record-actions">
            ${row.is_active !== false && !isRecorded ? `<button type="button" data-record-subscription="${row.id}">記入本月</button>` : ""}
            <button type="button" data-toggle-subscription="${row.id}">${row.is_active === false ? "啟用" : "停用"}</button>
            <button type="button" data-delete-subscription="${row.id}">刪除</button>
          </div>
        </article>
      `;
    }).join("");
  }

  function renderSubscriptions() {
    const list = $("subscriptionList");
    if (!list) return;
    const cardsById = new Map(state.creditCards.map((card) => [card.id, card]));
    const accountsById = new Map(state.accounts.map((account) => [account.id, account]));
    const rows = [...state.subscriptions]
      .sort((a, b) => Number(a.charge_day) - Number(b.charge_day) || String(a.title).localeCompare(String(b.title)));

    if (!rows.length) {
      list.innerHTML = '<p class="empty-state">還沒有固定扣款。</p>';
      return;
    }

    list.innerHTML = rows.map((row) => {
      const payTarget = row.payment_method === "credit_card"
        ? cardDisplayName(cardsById.get(row.credit_card_id))
        : accountsById.get(row.account_id)?.name || "帳戶／現金";
      const statusText = row.is_active === false ? "已停用" : "每月自動預估";

      return `
        <article class="record-item">
          <div>
            <p class="record-title">${escapeHtml(row.title)}</p>
            <p class="record-meta">每月 ${row.charge_day} 日 · ${escapeHtml(payTarget)} · ${statusText}</p>
          </div>
          <div class="record-amount">${money(row.amount)}</div>
          <div class="record-actions">
            <button type="button" data-toggle-subscription="${row.id}">${row.is_active === false ? "啟用" : "停用"}</button>
            <button type="button" data-delete-subscription="${row.id}">刪除</button>
          </div>
        </article>
      `;
    }).join("");
  }

  function renderSubscriptions() {
    const list = $("subscriptionList");
    if (!list) return;
    const cardsById = new Map(state.creditCards.map((card) => [card.id, card]));
    const accountsById = new Map(state.accounts.map((account) => [account.id, account]));
    const month = currentMonth();
    const unmatchedNonCard = new Set(
      window.LeftBudget.getUnmatchedNonCardSubscriptions(state.subscriptions, state.transactions, month)
        .map((row) => row.id)
    );
    const activeCardEstimateIds = new Set(getSubscriptionCardEstimateRows().map((row) => row.id));
    const actualStatementKeys = new Set(
      state.cardCharges
        .filter(isActualStatement)
        .map(cardStatementKey)
        .filter(Boolean)
    );
    const rows = [...state.subscriptions]
      .sort((a, b) => Number(a.charge_month || 0) - Number(b.charge_month || 0)
        || Number(a.charge_day) - Number(b.charge_day)
        || String(a.title).localeCompare(String(b.title)));

    if (!rows.length) {
      list.innerHTML = '<p class="empty-state">還沒有固定扣款。</p>';
      return;
    }

    list.innerHTML = rows.map((row) => {
      const payTarget = row.payment_method === "credit_card"
        ? cardDisplayName(cardsById.get(row.credit_card_id))
        : accountsById.get(row.account_id)?.name || "帳戶／現金";
      const scheduleText = (row.billing_cycle || "monthly") === "yearly"
        ? `每年 ${row.charge_month || "?"} 月 ${row.charge_day} 日`
        : row.billing_cycle === "quarterly"
          ? `每 3 個月 · ${Array.from({ length: 12 }, (_, i) => i + 1).filter(m => (m - Number(row.charge_month) + 12) % 3 === 0).join("、")} 月 ${row.charge_day} 日`
          : `每月 ${row.charge_day} 日`;
      const isDueThisMonth = isSubscriptionDueInMonth(row, month);
      const cardSubKey = row.payment_method === "credit_card" && row.credit_card_id && isDueThisMonth
        ? cardStatementKey({
          card_id: row.credit_card_id,
          source_type: "subscription",
          charge_date: dateForMonthDay(month, row.charge_day)
        })
        : "";
      const coveredByActual = Boolean(cardSubKey && actualStatementKeys.has(cardSubKey));
      const isMatchedThisMonth = isDueThisMonth && (
        row.payment_method === "credit_card"
          ? Boolean(row.credit_card_id) && !activeCardEstimateIds.has(`subscription:${row.id}:${month}`)
          : !unmatchedNonCard.has(row.id)
      );
      const statusText = row.is_active === false
        ? "已停用"
        : isMatchedThisMonth
          ? "本月已入帳（不重複預估）"
          : coveredByActual
            ? "已納入實際帳單（不重複預估）"
            : "自動納入預估";

      return `
        <article class="record-item">
          <div>
            <p class="record-title">${escapeHtml(row.title)}</p>
            <p class="record-meta">${scheduleText} · ${escapeHtml(payTarget)} · ${statusText}</p>
          </div>
          <div class="record-amount">${money(row.amount)}</div>
          <div class="record-actions">
            <button type="button" data-toggle-subscription="${row.id}">${row.is_active === false ? "啟用" : "停用"}</button>
            <button type="button" data-delete-subscription="${row.id}">刪除</button>
          </div>
        </article>
      `;
    }).join("");
  }

  function getBillReminderRows() {
    return window.LeftBudget.getCardPaymentReminders(state.cardCharges, today(), 7)
      .map((row) => ({ ...row, row_type: "actual" }));
  }

  function renderBillReminders() {
    const list = $("billReminderList");
    if (!list) return;
    const rows = getBillReminderRows();
    if (!rows.length) {
      list.innerHTML = '<p class="empty-state">接下來 7 天沒有已出帳的卡費要繳。</p>';
      return;
    }

    list.innerHTML = rows.map((row) => {
      const card = state.creditCards.find((item) => item.id === row.card_id);
      const cardName = cardDisplayName(card);
      const dueText = row.daysLeft < 0
        ? `逾期 ${Math.abs(row.daysLeft)} 天`
        : row.daysLeft === 0
          ? "今天到期"
          : `${row.daysLeft} 天後到期`;
      const autopay = getPendingAutopay(row);
      const note = autopay ? autopayReminder(autopay, row.daysLeft) : `${dueText} · 手動繳款`;
      const title = `${cardName} ${autopay ? "全額自動扣繳" : row.title || "實際帳單"}`;

      return `
        <article class="record-item reminder-item ${row.daysLeft < 0 ? "overdue" : ""}">
          <div>
            <p class="record-title">${escapeHtml(title)}</p>
            <p class="record-meta">${row.due_date} · ${escapeHtml(note)}</p>
          </div>
          <div class="record-amount">${money(row.amount)}</div>
          <div class="record-actions">
            <button type="button" data-pay-card-charge="${row.id}">${autopay ? "確認已扣款" : "標記已繳款"}</button>
          </div>
        </article>
      `;
    }).join("");
  }

  function renderMotherRequest() {
    const total = $("motherRequestTotal");
    const message = $("motherRequestMessage");
    if (!total || !message) return;

    const request = window.LeftBudget.calculateMotherRequest(state);
    total.textContent = money(request.total);
    message.value = window.LeftBudget.formatMotherRequestMessage(state);
  }

  function renderCreditCards() {
    const list = $("cardList");
    if (!list) return;
    if (!state.creditCards.length) {
      list.innerHTML = '<p class="empty-state">先新增一張信用卡，就能開始記刷卡和分期。</p>';
      return;
    }

    list.innerHTML = sortCards(state.creditCards).map((card) => `
      <article class="record-item">
        <div>
          <p class="record-title">${escapeHtml(cardDisplayName(card))}</p>
          <p class="record-meta">結帳 ${card.closing_day} 號 · 繳款 ${card.payment_day} 號 · ${card.is_active ? "啟用中" : "已停用"}</p>
          <p class="record-meta">${card.autopay_account_id ? `全額自動扣繳 · ${escapeHtml(getAutopayAccount(card)?.name || "請重新選擇帳戶")}` : "手動繳款"}</p>
        </div>
        <div class="record-amount">${card.is_active ? "啟用" : "停用"}</div>
        <div class="record-actions">
          <button type="button" data-edit-card="${card.id}">編輯</button>
          <button type="button" data-toggle-card="${card.id}">${card.is_active ? "停用" : "啟用"}</button>
          <button type="button" data-delete-card="${card.id}">刪除</button>
        </div>
      </article>
    `).join("");
  }

  function renderCardCharges() {
    const list = $("cardChargeList");
    const rows = getCardStatementRows();
    const activeTab = list.dataset.cardStatementTab || "actual";
    const actualRows = rows.filter((row) => row.row_type !== "estimate" && row.status !== "paid")
      .sort((a, b) => (a.due_date || "9999").localeCompare(b.due_date || "9999"));
    const paidRows = rows.filter((row) => row.row_type !== "estimate" && row.status === "paid");
    const estimateRows = rows.filter((row) => row.row_type === "estimate");
    const visibleRows = activeTab === "estimate" ? estimateRows : activeTab === "paid" ? paidRows : actualRows;

    const renderEstimateRow = (row) => {
      const card = state.creditCards.find((item) => item.id === row.card_id);
      const cardName = cardDisplayName(card);
      const sourceLabel = {
        general: "一般刷卡",
        advance: "代墊",
        installment: "分期",
        subscription: "訂閱"
      };
      const detailRows = [...(row.items || [])]
        .sort((a, b) => String(a.charge_date || "").localeCompare(String(b.charge_date || "")))
        .map((item) => `
          <div class="statement-detail-row">
            <span>${item.charge_date || "未填"} · ${sourceLabel[item.source_type] || "預估"} · ${escapeHtml(item.title || "未命名")}</span>
            <strong>${money(item.amount)}</strong>
          </div>
        `).join("");

      return `
        <article class="record-item statement-estimate">
          <div>
            <p class="record-title"><span class="statement-status statement-status-estimate">預估</span> ${escapeHtml(cardName)} 未出帳預估</p>
            <p class="record-meta">繳款期限 ${row.due_date || "未填"} · ${row.count} 筆未出帳預估</p>
            <details class="statement-details">
              <summary>查看未出帳明細</summary>
              <div class="statement-detail-list">${detailRows}</div>
            </details>
          </div>
          <div class="record-amount">${money(row.amount)}</div>
          <div class="record-actions"></div>
        </article>
      `;
    };

    const renderActualRow = (row) => {
      const card = state.creditCards.find((item) => item.id === row.card_id);
      const cardName = cardDisplayName(card);
      const sourceLabel = {
        opening_bill: "實際帳單",
        installment: "分期",
        fee: "費用／利息"
      }[row.source_type] || "信用卡";
      const displayTitle = isActualStatement(row)
        ? `${cardName} ${sourceLabel}`
        : `${cardName} ${row.title || sourceLabel}`;
      const estimate = isActualStatement(row) ? getEstimateFor(row.card_id, row.due_date) : 0;
      const autopay = getPendingAutopay(row);
      const paidAccount = row.payment_account_id && state.accounts.find((item) => item.id === row.payment_account_id);
      const paidText = row.status === "paid"
        ? ` · 已繳 ${row.paid_at || ""}${paidAccount ? ` · ${escapeHtml(paidAccount.name)}` : ""}` : "";
      const status = row.status === "paid" ? "已繳清" : autopay
        ? (row.due_date && row.due_date <= today() ? "扣款待確認" : "待自動扣款") : "待繳";
      const estimateItems = isActualStatement(row) ? getEstimateItemsForActual(row) : [];
      const estimateSourceLabel = {
        general: "一般刷卡",
        advance: "代墊",
        installment: "分期",
        subscription: "訂閱"
      };
      const estimateDetailRows = estimateItems.map((item) => `
        <div class="statement-detail-row">
          <span>${item.charge_date || item.due_date || "未填日期"} · ${estimateSourceLabel[item.source_type] || "預估"} · ${escapeHtml(item.title || "未命名")}</span>
          <strong>${money(item.amount)}</strong>
        </div>
      `).join("");
      const differenceDetails = isActualStatement(row)
        ? `
          <details class="statement-details">
            <summary>查看預估明細（${estimateItems.length} 筆，共 ${money(estimate)}）</summary>
            <div class="statement-detail-list">
              ${estimateDetailRows || '<p class="record-meta">這期目前沒有 App 預估明細。</p>'}
              <div class="statement-detail-row statement-difference-row">
                <span>實際帳單 - App 預估</span>
                <strong>${formatDifference(toNumber(row.amount) - estimate)}</strong>
              </div>
            </div>
          </details>
        `
        : "";

      return `
        <article class="record-item">
          <div>
            <p class="record-title"><span class="statement-status ${row.status === "paid" ? "statement-status-paid" : autopay ? "statement-status-autopay" : "statement-status-pending"}">${status}</span> ${escapeHtml(displayTitle)}</p>
            <p class="record-meta">帳單日 ${row.charge_date || "未填"} · 繳款期限 ${row.due_date || "未填"}${paidText}</p>
            ${autopay ? `<p class="record-meta">全額自動扣繳 · ${escapeHtml(autopay.name)}</p>` : ""}
            ${differenceDetails}
          </div>
          <div class="record-amount">${money(row.amount)}</div>
          <div class="record-actions">
            ${row.status === "pending" ? `<button type="button" data-pay-card-charge="${row.id}">${autopay ? "確認已扣款" : "標記已繳款"}</button>` : ""}
            <button type="button" data-edit-card-charge="${row.id}">編輯</button>
            <button type="button" data-delete-card-charge="${row.id}">刪除</button>
          </div>
        </article>
      `;
    };

    const autoRows = activeTab === "actual" ? actualRows.filter(getPendingAutopay) : [];
    const manualRows = autoRows.length ? actualRows.filter((row) => !getPendingAutopay(row)) : [];
    const body = autoRows.length
      ? `${manualRows.length ? `<h3 class="payment-group">待手動繳款 · ${manualRows.length}</h3>${manualRows.map(renderActualRow).join("")}` : ""}
         <h3 class="payment-group">全額自動扣繳 · ${autoRows.length}</h3>${autoRows.map(renderActualRow).join("")}`
      : visibleRows.length
      ? visibleRows.map((row) => activeTab === "estimate" ? renderEstimateRow(row) : renderActualRow(row)).join("")
      : `<p class="empty-state">${activeTab === "estimate" ? "目前沒有未出帳預估。" : activeTab === "paid" ? "目前沒有已繳紀錄。" : "目前沒有待繳實際帳單，已繳款帳單可至「已繳紀錄」查看。"}</p>`;

    list.innerHTML = `
      <div class="statement-tabbar" role="tablist" aria-label="信用卡帳單分類">
        <button type="button" class="${activeTab === "actual" ? "active" : ""}" data-card-statement-tab="actual">實際待繳 <strong>${actualRows.length}</strong></button>
        <button type="button" class="${activeTab === "estimate" ? "active" : ""}" data-card-statement-tab="estimate">未出帳預估 <strong>${estimateRows.length}</strong></button>
        <button type="button" class="${activeTab === "paid" ? "active" : ""}" data-card-statement-tab="paid">已繳紀錄 <strong>${paidRows.length}</strong></button>
      </div>
      <p class="record-meta statement-hint">${activeTab === "estimate" ? "每張卡只顯示最新實際帳單之後的第一期預估，輸入該期實際帳單後才顯示下一期。金額以銀行帳單為準。" : activeTab === "paid" ? "已繳清的帳單保留於此，方便查詢。" : autoRows.length ? "自動扣繳請先核對銀行紀錄。確認已扣款後，帳單會移至「已繳紀錄」。" : "只顯示尚未繳款的實際帳單，標記已繳款後會移至「已繳紀錄」。"}</p>
      <div class="statement-tab-panel">${body}</div>
    `;
  }

  function getInstallmentPaymentState(plan, schedule) {
    const periods = schedule.map((item) => {
      const month = getCardClosingDate(plan.card_id, item.charge_date).slice(0, 7);
      const statements = state.cardCharges.filter((row) => isActualStatement(row) &&
        row.card_id === plan.card_id && String(getCardStatementDate(row)).slice(0, 7) === month);
      const charges = statements.length ? statements : state.cardCharges.filter((row) =>
        row.installment_plan_id === plan.id && Number(row.installment_number) === item.installment_number);
      const paid = charges.length > 0 && charges.every((row) => row.status === "paid");
      return { ...item, paid, pending: !paid && charges.some((row) => row.status === "pending") };
    });
    const last = periods[periods.length - 1];
    const hasPending = periods.some((item) => item.pending);
    const matured = Boolean(last && (last.due_date || last.charge_date) < today());
    const settled = Boolean(last) && (
      plan.is_active === false ||
      (!hasPending && (last.paid || matured))
    );
    const label = settled ? "已結清" : last?.charge_date <= today()
      ? "最後一期待繳" : "分期中";
    return { settled, label, last };
  }

  function renderInstallments() {
    const list = $("installmentList");
    const rows = [...state.installmentPlans]
      .sort((a, b) => String(b.purchase_date).localeCompare(String(a.purchase_date)));

    if (!rows.length) {
      list.innerHTML = '<p class="empty-state">目前沒有分期。</p>';
      return;
    }

    const activeRows = [];
    const settledRows = [];
    rows.forEach((plan) => {
      const card = state.creditCards.find((item) => item.id === plan.card_id);
      const schedule = getInstallmentStatementSchedule(plan);
      const billed = new Set(state.cardCharges
        .filter((charge) => charge.installment_plan_id === plan.id)
        .map((charge) => Number(charge.installment_number)));
      const futureItems = schedule
        .filter((item) => !billed.has(item.installment_number) && item.charge_date > today());
      const future = futureItems.reduce((sum, item) => sum + toNumber(item.amount), 0);
      const total = schedule.reduce((sum, item) => sum + toNumber(item.amount), 0);
      const latestPosted = [...schedule].reverse().find((item) => item.charge_date <= today());
      const progressText = latestPosted
        ? `已到第 ${latestPosted.installment_number}/${plan.installment_count} 期${latestPosted.installment_number === Number(plan.installment_count) ? "（最後一期）" : ""} · 本期分期 ${money(latestPosted.amount)}`
        : "尚未到首期入帳日";

      const payment = getInstallmentPaymentState(plan, schedule);
      const markup = `
        <article class="record-item">
          <div>
            <p class="record-title"><span class="statement-status ${payment.settled ? "statement-status-paid" : "statement-status-pending"}">${payment.label}</span> ${escapeHtml(plan.title)}</p>
            <p class="record-meta">${escapeHtml(cardDisplayName(card))} · 共 ${plan.installment_count} 期 · 總額（含手續費）${money(total)}</p>
            <p class="record-meta">首期入帳日 ${plan.first_due_date}</p>
            <p class="record-meta">${payment.settled ? "分期已期滿結清" : progressText}</p>
          </div>
          ${payment.settled ? '<div class="record-amount">已結清</div>' : `<div class="record-amount"><span class="installment-amount-label">後續未入帳（${futureItems.length} 期）</span>${money(future)}</div>`}
          <p class="record-meta installment-amount-note">${payment.settled ? "保留分期紀錄供查詢。" : payment.label === "最後一期待繳" ? `最後一期 ${money(payment.last.amount)} 尚未繳清；繳清後會自動移至已結清。` : `截至 ${today()}，只計算之後尚未入帳的分期；本期與過往是否已繳清，請至信用卡帳單查看。`}</p>
          <div class="record-actions">
            <button type="button" data-delete-installment="${plan.id}">刪除</button>
          </div>
        </article>
      `;
      (payment.settled ? settledRows : activeRows).push(markup);
    });
    list.innerHTML = (activeRows.join("") || '<p class="empty-state">目前沒有進行中的分期。</p>') +
      (settledRows.length ? `<details class="panel-disclosure"><summary>已結清分期（${settledRows.length} 筆）</summary>${settledRows.join("")}</details>` : "");
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function toggleCardFields() {
    const expenseMode = $("expensePaymentMethod")?.value;
    const advanceMode = $("advancePaymentMethod")?.value;
    const subscriptionUsesCard = $("subscriptionPaymentMethod")?.value === "credit_card";
    const subscriptionNeedsMonth = ["quarterly", "yearly"].includes($("subscriptionBillingCycle")?.value);
    const editMode = $("editPaymentMethod")?.value;
    if ($("expenseCardLabel")) $("expenseCardLabel").hidden = expenseMode !== "credit_card";
    if ($("advanceCardLabel")) $("advanceCardLabel").hidden = advanceMode !== "credit_card";
    if ($("subscriptionCardLabel")) $("subscriptionCardLabel").hidden = !subscriptionUsesCard;
    if ($("subscriptionMonthLabel")) $("subscriptionMonthLabel").hidden = !subscriptionNeedsMonth;
    if ($("subscriptionMonth")) $("subscriptionMonth").required = subscriptionNeedsMonth;
    if ($("editCardLabel")) $("editCardLabel").hidden = editMode !== "credit_card";
    if ($("expenseAccountLabel")) $("expenseAccountLabel").hidden = expenseMode !== "account";
    if ($("advanceAccountLabel")) $("advanceAccountLabel").hidden = advanceMode !== "account";
    if ($("subscriptionAccountLabel")) $("subscriptionAccountLabel").hidden = subscriptionUsesCard;
    if ($("editAccountLabel")) $("editAccountLabel").hidden = editMode !== "account";
  }

  function requireCard(selectId) {
    const cardId = $(selectId).value;
    if (!cardId) throw new Error("請先新增並選擇一張信用卡");
    return cardId;
  }

  function optionalAccount(selectId) {
    return $(selectId)?.value || null;
  }

  function getLatestCardClosingDate(cardId, baseDate = today()) {
    const card = state.creditCards.find((item) => item.id === cardId);
    if (!card) return baseDate;
    const base = parseLocalDate(baseDate);
    let year = base.getFullYear();
    let month = base.getMonth();
    const closingDay = Number(card.closing_day);
    if (base.getDate() < closingDay) {
      month -= 1;
      if (month < 0) {
        month = 11;
        year -= 1;
      }
    }

    const lastDay = new Date(year, month + 1, 0).getDate();
    const closing = new Date(year, month, Math.min(closingDay, lastDay));
    return formatDate(closing);
  }

  function getCardClosingDate(cardId, chargeDate) {
    const card = state.creditCards.find((item) => item.id === cardId);
    if (!card) return chargeDate;
    const date = parseLocalDate(chargeDate);
    // An entered statement defines that month's cutoff, even when it differs
    // from the card's usual closing day. Purchases after it belong to next month.
    for (const offset of [0, 1]) {
      const month = new Date(date.getFullYear(), date.getMonth() + offset, 1);
      const monthKey = formatDate(month).slice(0, 7);
      const actual = (state.cardCharges || []).find((row) =>
        row.source_type === "opening_bill" && row.card_id === cardId &&
        String(row.charge_date || "").slice(0, 7) === monthKey
      );
      const lastDay = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
      const closing = actual?.charge_date || formatDate(new Date(
        month.getFullYear(), month.getMonth(), Math.min(Number(card.closing_day), lastDay)
      ));
      if (closing >= chargeDate) return closing;
    }
  }

  function parseAmountLines(value, fieldName) {
    return String(value || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const match = line.match(/^(.*?)[\s:：,，]+(\d+(?:\.\d+)?)$/);
        if (!match) {
          throw new Error(`${fieldName}格式看不懂：「${line}」。請用「姓名 金額」。`);
        }

        const title = match[1].trim();
        const amount = toNumber(match[2]);
        if (!title || amount <= 0) {
          throw new Error(`${fieldName}格式看不懂：「${line}」。請用「姓名 金額」。`);
        }

        return { title, amount };
      });
  }

  function splitSharedFee(total, count) {
    if (!total || !count) return Array.from({ length: count }, () => 0);
    const base = Math.floor(total / count);
    const remainder = total - (base * count);
    return Array.from({ length: count }, (_, index) => base + (index < remainder ? 1 : 0));
  }

  function splitSharedFeeForMealRows(total, count, mealRowCount, ownParticipates = count > mealRowCount) {
    const otherCount = Math.max(0, mealRowCount);
    if (!total || !count) {
      return {
        own: 0,
        others: Array.from({ length: otherCount }, () => 0)
      };
    }

    const shares = splitSharedFee(total, count);
    return {
      own: ownParticipates ? shares[0] : 0,
      others: Array.from(
        { length: otherCount },
        (_, index) => shares[ownParticipates ? index + 1 : index] || 0
      )
    };
  }

  function getAdvanceSplitFromForm() {
    const grossInput = toNumber($("advanceGross").value);
    const peopleInput = toNumber($("advancePeople").value);
    const personal = toNumber($("advancePersonal").value);
    const shared = toNumber($("advanceShared").value);
    const hasOwnOverride = $("advanceOwn").value !== "";
    const ownOverride = hasOwnOverride ? toNumber($("advanceOwn").value) : 0;
    const mealRows = parseAmountLines($("advanceMeals").value, "別人的餐點明細");
    const usesMealSplit = mealRows.length > 0;
    const ownParticipatesInMealSplit = usesMealSplit && personal > 0 && !hasOwnOverride;
    const minimumSplitPeople = usesMealSplit
      ? mealRows.length + (ownParticipatesInMealSplit ? 1 : 0)
      : 0;
    const splitPeople = hasOwnOverride && usesMealSplit
      ? mealRows.length
      : peopleInput || minimumSplitPeople;
    const otherMealSubtotal = mealRows.reduce((sum, row) => sum + row.amount, 0);
    const mealSubtotal = (hasOwnOverride ? ownOverride : personal) + otherMealSubtotal;
    if (usesMealSplit && grossInput < mealSubtotal) {
      throw new Error(`個別餐點合計 ${money(mealSubtotal)}，已經超過總金額 ${money(grossInput)}。`);
    }
    const sharedToSplit = usesMealSplit
      ? Math.max(0, grossInput - mealSubtotal)
      : shared;
    if (usesMealSplit && splitPeople < minimumSplitPeople) {
      throw new Error("分攤人數不能少於有餐點明細的人數。");
    }
    const mealShares = splitSharedFeeForMealRows(
      sharedToSplit,
      splitPeople,
      mealRows.length,
      ownParticipatesInMealSplit
    );
    const ownMealTotal = hasOwnOverride ? ownOverride : personal + mealShares.own;
    const mealTotals = mealRows.map((row, index) => ({
      ...row,
      baseAmount: row.amount,
      sharedAmount: mealShares.others[index] || 0,
      amount: row.amount + (mealShares.others[index] || 0)
    }));
    const mealTotal = ownMealTotal + mealTotals.reduce((sum, row) => sum + row.amount, 0);
    const gross = usesMealSplit ? mealTotal : grossInput;
    const usesItemizedSplit = Boolean($("advancePersonal").value || $("advanceShared").value);
    if (!usesMealSplit && usesItemizedSplit && shared > 0 && peopleInput <= 0) {
      throw new Error("有平均分攤費時，請填分攤人數。");
    }
    if (usesMealSplit && shared > 0 && splitPeople <= 0) {
      throw new Error("有平均分攤費時，請填分攤人數或別人的餐點明細。");
    }

    const own = hasOwnOverride
      ? ownOverride
      : usesMealSplit
        ? ownMealTotal
      : usesItemizedSplit
        ? personal + (peopleInput > 0 ? Math.ceil(shared / peopleInput) : 0)
      : peopleInput > 0
        ? Math.ceil(gross / peopleInput)
        : gross;
    if (own > gross) throw new Error("自己負擔不能大於總金額。");
    const receivable = Math.max(0, gross - own);
    const receivableRows = usesMealSplit
      ? mealTotals
      : [];
    const detailedReceivable = receivableRows.reduce((sum, row) => sum + row.amount, 0);
    if (receivableRows.length && detailedReceivable !== receivable) {
      throw new Error(`待收明細合計 ${money(detailedReceivable)}，但應待收 ${money(receivable)}。`);
    }

    return {
      gross,
      own,
      receivable,
      receivableRows,
      splitPeople,
      peopleInput
    };
  }

  function formatAdvanceRequestMessage(rows) {
    return (rows || []).map((row) => {
      const name = String(row.title || "").trim();
      const prefix = name.startsWith("@") ? name : `@${name}`;
      if (toNumber(row.sharedAmount) > 0) {
        return `${prefix} ${money(row.baseAmount)}+平台費 ${money(row.sharedAmount)} = ${money(row.amount)}`;
      }
      return `${prefix} ${money(row.amount)}`;
    }).join("\n");
  }

  function fillOpeningBillDatesFromCard() {
    const select = $("openingBillCardSelect");
    if (!select?.value) return;
    const closingDate = getLatestCardClosingDate(select.value);
    $("openingBillDate").value = closingDate;
    $("openingBillDueDate").value = getCardDueDate(select.value, closingDate);
  }

  function getCardDueDate(cardId, chargeDate) {
    const card = state.creditCards.find((item) => item.id === cardId);
    if (!card) return chargeDate;
    const statementDate = getCardClosingDate(cardId, chargeDate);
    const actual = (state.cardCharges || []).find((row) =>
      row.source_type === "opening_bill" && row.card_id === cardId && row.charge_date === statementDate
    );
    if (actual?.due_date) return actual.due_date;
    const closingDate = parseLocalDate(statementDate);
    let paymentMonth = closingDate.getMonth();
    let paymentYear = closingDate.getFullYear();

    if (Number(card.payment_day) <= Number(card.closing_day)) {
      paymentMonth += 1;
      if (paymentMonth > 11) {
        paymentMonth = 0;
        paymentYear += 1;
      }
    }

    const lastDay = new Date(paymentYear, paymentMonth + 1, 0).getDate();
    const due = new Date(paymentYear, paymentMonth, Math.min(Number(card.payment_day), lastDay));
    return formatDate(due);
  }

  async function ensureSettings() {
    const { data, error } = await client
      .from("user_settings")
      .select("*")
      .eq("user_id", state.user.id)
      .maybeSingle();

    if (error) throw error;
    if (data) {
      state.settings = data;
      return data;
    }

    const defaults = {
      user_id: state.user.id,
      default_mother_support: 20000,
      default_minimum_savings: 5000
    };
    const inserted = await client
      .from("user_settings")
      .insert(defaults)
      .select()
      .single();
    if (inserted.error) throw inserted.error;
    state.settings = inserted.data;
    return inserted.data;
  }

  async function loadActiveCycle() {
    const { data, error } = await client
      .from("budget_cycles")
      .select("*")
      .eq("user_id", state.user.id)
      .eq("is_closed", false)
      .order("start_date", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) throw error;
    state.cycle = data;
  }

  // PostgREST caps a single response. Keep preview, budget, history and
  // backups on the same complete, deterministically ordered ledger.
  async function ledgerRows(table, cycleId) {
    const data = [];
    for (;;) {
      let query = client.from(table).select("*", { count: "exact" }).eq("user_id", state.user.id);
      if (cycleId) query = query.eq("cycle_id", cycleId);
      query = query.order(table === "transactions" ? "date" : "charge_date", { ascending: false }).order("id");
      const result = await query.range(data.length, data.length + 499);
      if (result.error) return result;
      data.push(...result.data);
      if (!result.data.length || (result.count == null ? result.data.length < 500 : data.length >= result.count)) return { data };
    }
  }

  async function loadCycleData() {
    if (!state.cycle) return;

    await loadCreditCards();
    await loadAccounts();
    await loadAccountTransfers();
    await loadIncomeRecords();
    await loadAccountBalanceEntries();
    await loadSubscriptions();
    await loadInstallmentPlans();
    await generateDueInstallments();

    const [txResult, reimbursementResult, chargeResult] = await Promise.all([
      ledgerRows("transactions", state.cycle.id),
      client
        .from("reimbursements")
        .select("*")
        .eq("user_id", state.user.id)
        .eq("cycle_id", state.cycle.id),
      ledgerRows("credit_card_charges")
    ]);

    if (txResult.error) throw txResult.error;
    if (reimbursementResult.error) throw reimbursementResult.error;
    if (chargeResult.error) throw chargeResult.error;
    state.transactions = txResult.data || [];
    state.reimbursements = reimbursementResult.data || [];
    state.cardCharges = normalizeCardChargeAmounts(chargeResult.data);
  }

  async function loadCreditCards() {
    const { data, error } = await client
      .from("credit_cards")
      .select("*")
      .eq("user_id", state.user.id)
      .order("name", { ascending: true });
    if (error) throw error;
    state.creditCards = data || [];
    fillOpeningBillDatesFromCard();
  }

  async function loadInstallmentPlans() {
    const { data, error } = await client
      .from("installment_plans")
      .select("*")
      .eq("user_id", state.user.id)
      .order("purchase_date", { ascending: false });
    if (error) throw error;
    state.installmentPlans = data || [];
  }

  async function loadAccounts() {
    const { data, error } = await client
      .from("accounts")
      .select("*")
      .eq("user_id", state.user.id)
      .order("name", { ascending: true });
    if (error) throw error;
    state.accounts = data || [];
  }

  async function loadAccountTransfers() {
    const { data, error } = await client
      .from("account_transfers")
      .select("*")
      .eq("user_id", state.user.id)
      .eq("cycle_id", state.cycle.id)
      .order("date", { ascending: false });
    if (error) throw error;
    state.accountTransfers = data || [];
  }

  async function loadIncomeRecords() {
    const { data, error } = await client
      .from("income_records")
      .select("*")
      .eq("user_id", state.user.id)
      .eq("cycle_id", state.cycle.id)
      .order("date", { ascending: false });
    if (error) throw error;
    state.incomeRecords = data || [];
  }

  async function loadAccountBalanceEntries() {
    const [transferResult, incomeResult, transactionResult, cardChargeResult] = await Promise.all([
      client
        .from("account_transfers")
        .select("*")
        .eq("user_id", state.user.id)
        .order("date", { ascending: false }),
      client
        .from("income_records")
        .select("*")
        .eq("user_id", state.user.id)
        .order("date", { ascending: false }),
      ledgerRows("transactions"),
      ledgerRows("credit_card_charges")
    ]);

    if (transferResult.error) throw transferResult.error;
    if (incomeResult.error) throw incomeResult.error;
    if (transactionResult.error) throw transactionResult.error;
    if (cardChargeResult.error) throw cardChargeResult.error;
    state.accountBalanceTransfers = transferResult.data || [];
    state.accountBalanceIncomeRecords = incomeResult.data || [];
    state.accountBalanceTransactions = transactionResult.data || [];
    state.accountBalanceCardCharges = normalizeCardChargeAmounts(cardChargeResult.data);
  }

  async function loadSubscriptions() {
    const { data, error } = await client
      .from("monthly_subscriptions")
      .select("*")
      .eq("user_id", state.user.id)
      .order("charge_day", { ascending: true });
    if (error) {
      if (error.code === "42P01" || /monthly_subscriptions/i.test(error.message || "")) {
        state.subscriptions = [];
        showConfigWarning("需要更新資料表", "請到 Supabase SQL Editor 執行最新版 <code>schema.sql</code>，新增每月訂閱項目資料表。");
        return;
      }
      throw error;
    }
    state.subscriptions = data || [];
  }

  async function generateDueInstallments() {
    if (!state.cycle || !state.installmentPlans.length) return;

    const existing = await client
      .from("credit_card_charges")
      .select("installment_plan_id, installment_number")
      .eq("user_id", state.user.id)
      .eq("cycle_id", state.cycle.id)
      .eq("source_type", "installment");
    if (existing.error) throw existing.error;

    const existingKeys = new Set((existing.data || []).map((row) => (
      `${row.installment_plan_id}:${row.installment_number}`
    )));

    for (const plan of state.installmentPlans.filter((item) => item.is_active !== false)) {
      const schedule = getInstallmentStatementSchedule(plan);
      for (const item of schedule) {
        const key = `${plan.id}:${item.installment_number}`;
        if (existingKeys.has(key)) continue;
        if (!window.LeftBudget.isDateInCycle(item.charge_date, state.cycle)) continue;

        const tx = await insertTransaction({
          kind: "installment",
          date: item.charge_date,
          title: `${plan.title} ${item.installment_number}/${plan.installment_count}`,
          amount: item.amount,
          gross_amount: item.amount,
          payment_method: "credit_card",
          credit_card_id: plan.card_id,
          installment_plan_id: plan.id
        }, false);

        const { error } = await client.from("credit_card_charges").insert({
          user_id: state.user.id,
          cycle_id: state.cycle.id,
          card_id: plan.card_id,
          transaction_id: tx.id,
          installment_plan_id: plan.id,
          installment_number: item.installment_number,
          source_type: "installment",
          title: `${plan.title} ${item.installment_number}/${plan.installment_count}`,
          charge_date: item.charge_date,
          due_date: item.due_date,
          amount: item.amount
        });
        if (error && error.code !== "23505") throw error;
      }
    }
  }

  async function refresh() {
    state.historyLoaded = false;
    if ($("historyList")) $("historyList").hidden = true;
    if ($("historyButton")) $("historyButton").textContent = "查看歷史";
    await ensureSettings();
    await loadActiveCycle();
    setVisible("authPanel", false);

    if (!state.cycle) {
      setVisible("cyclePanel", true);
      setVisible("dashboard", false);
      fillCycleDefaults();
      return;
    }

    await loadCycleData();
    setVisible("cyclePanel", false);
    setVisible("dashboard", true);
    renderDashboard();
    const reminder = new URL(window.location.href).searchParams.get("reminder");
    if (reminder === "card") showPendingStatements();
    if (reminder === "reimbursement") showReimbursementDetails();
    if (reminder) {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("reminder");
      window.history.replaceState({}, "", cleanUrl.toString());
    }
  }

  function fillCycleDefaults() {
    const settings = state.settings || {};
    $("minimumInput").value = settings.default_minimum_savings || 5000;
  }

  function enterPasswordRecoveryMode() {
    state.passwordRecovery = true;
    setVisible("bootPanel", false);
    setVisible("authPanel", true);
    setVisible("cyclePanel", false);
    setVisible("dashboard", false);
    $("authEmailLabel").hidden = true;
    $("emailInput").required = false;
    $("passwordInput").value = "";
    $("passwordInput").autocomplete = "new-password";
    $("signInButton").textContent = "儲存新密碼";
    $("resetPasswordButton").hidden = true;
    $("authMessage").textContent = "請輸入新的密碼（至少 6 個字元）。";
  }

  async function ensureRecoverySession() {
    const { data } = await client.auth.getSession();
    if (data.session) return data.session;

    if (recoveryLinkTokens.access_token && recoveryLinkTokens.refresh_token) {
      const { data: sessionData, error } = await client.auth.setSession(recoveryLinkTokens);
      if (error) throw error;
      if (sessionData.session) return sessionData.session;
    }

    throw new Error("重設連結已失效，請回登入頁重新寄送忘記密碼信。");
  }

  async function initAuth() {
    if (!hasConfig || !client) {
      setVisible("bootPanel", false);
      showConfigWarning(
        hasConfig ? "無法載入 Supabase。" : "尚未設定 Supabase。",
        hasConfig
          ? "連線元件載入失敗，請重新整理頁面後再試。"
          : '請先依 README 建立 Supabase 專案，並填入 <code>js/config.js</code>。'
      );
      setVisible("authPanel", hasConfig);
      return;
    }

    const connectionError = await checkSupabaseConnection();
    if (connectionError) {
      setVisible("bootPanel", false);
      showConfigWarning(
        "Supabase 設定無法使用。",
        '目前 <code>js/config.js</code> 有設定值，但專案網址或 key 無法連線。'
      );
      setVisible("authPanel", true);
      setVisible("cyclePanel", false);
      setVisible("dashboard", false);
      $("authMessage").textContent = connectionError;
      return;
    }

    client.auth.onAuthStateChange((event) => {
      if (event !== "PASSWORD_RECOVERY") return;
      enterPasswordRecoveryMode();
    });

    const { data } = await client.auth.getSession();
    setVisible("bootPanel", false);
    state.user = data.session?.user || null;
    $("signOutButton").hidden = !state.user;
    $("changePasswordButton").hidden = !state.user;

    if (state.user && openedFromRecoveryLink) {
      enterPasswordRecoveryMode();
      return;
    }

    if (!state.user) {
      setVisible("authPanel", true);
      setVisible("cyclePanel", false);
      setVisible("dashboard", false);
      return;
    }

    await refresh();
  }

  async function createCycle(event) {
    event.preventDefault();
    const payload = {
      user_id: state.user.id,
      start_date: today(),
      expected_pay_date: "2999-12-31",
      salary_income: 0,
      mother_support: 0,
      minimum_savings: toNumber($("minimumInput").value)
    };

    const { data, error } = await client
      .from("budget_cycles")
      .insert(payload)
      .select()
      .single();
    if (error) throw error;

    state.cycle = data;
    await client
      .from("user_settings")
      .upsert({
        user_id: state.user.id,
        default_minimum_savings: payload.minimum_savings
      }, { onConflict: "user_id" });

    showToast("設定完成，可以開始記帳了");
    await refresh();
  }

  async function addExpense(event) {
    event.preventDefault();
    const amount = toNumber($("expenseAmount").value);
    const paymentMode = $("expensePaymentMethod").value;
    const paymentMethod = paymentMode === "credit_card" ? "credit_card" : "cash";
    const cardId = paymentMode === "credit_card" ? requireCard("expenseCardSelect") : null;
    const accountId = paymentMode === "account" ? optionalAccount("expenseAccountSelect") : null;
    const tx = await insertTransaction({
      kind: "expense",
      date: $("expenseDate").value,
      title: $("expenseTitle").value.trim() || "一般支出",
      amount,
      gross_amount: amount,
      payment_method: paymentMethod,
      credit_card_id: cardId,
      account_id: accountId
    }, false);
    if (cardId) {
      await insertCardCharge({
        card_id: cardId,
        transaction_id: tx.id,
        source_type: "general",
        title: tx.title,
        charge_date: tx.date,
        due_date: getCardDueDate(cardId, tx.date),
        amount
      });
    }
    event.target.reset();
    setDefaultDates();
    toggleCardFields();
    showToast("這筆支出已記下");
    await refresh();
  }

  async function addAdvance(event) {
    event.preventDefault();
    const split = getAdvanceSplitFromForm();
    const title = $("advanceTitle").value.trim() || "代墊";
    const paymentMode = $("advancePaymentMethod").value;
    const paymentMethod = paymentMode === "credit_card" ? "credit_card" : "cash";
    const cardId = paymentMode === "credit_card" ? requireCard("advanceCardSelect") : null;
    const accountId = paymentMode === "account" ? optionalAccount("advanceAccountSelect") : null;
    const tx = await insertTransaction({
      kind: "advance",
      date: $("advanceDate").value,
      title,
      amount: split.own,
      gross_amount: split.gross,
      participant_count: split.splitPeople || split.peopleInput || null,
      payment_method: paymentMethod,
      credit_card_id: cardId,
      account_id: accountId
    }, false);

    if (cardId) {
      await insertCardCharge({
        card_id: cardId,
        transaction_id: tx.id,
        source_type: "advance",
        title,
        charge_date: tx.date,
        due_date: getCardDueDate(cardId, tx.date),
        amount: split.gross
      });
    }

    if (split.receivable > 0) {
      const rows = split.receivableRows.length
        ? split.receivableRows.map((row) => ({
          user_id: state.user.id,
          cycle_id: state.cycle.id,
          transaction_id: tx.id,
          title: `${title} - ${row.title}`,
          amount: row.amount,
          status: "pending"
        }))
        : [{
          user_id: state.user.id,
          cycle_id: state.cycle.id,
          transaction_id: tx.id,
          title,
          amount: split.receivable,
          status: "pending"
        }];
      const { error } = await client.from("reimbursements").insert(rows);
      if (error) throw error;
    }

    $("advanceRequestMessage").value = formatAdvanceRequestMessage(split.receivableRows);
    event.target.reset();
    setDefaultDates();
    toggleCardFields();
    showToast("這筆代墊已記下");
    await refresh();
  }

  async function addManualReimbursement(event) {
    event.preventDefault();
    const amount = toNumber($("reimbursementAmount").value);
    const status = $("reimbursementStatus").value;
    const title = $("reimbursementTitle").value.trim() || "媽媽信用卡帳單回補";
    const { error } = await client.from("reimbursements").insert({
      user_id: state.user.id,
      cycle_id: state.cycle.id,
      transaction_id: null,
      title,
      amount,
      status,
      received_at: status === "received" ? today() : null
    });
    if (error) throw error;
    event.target.reset();
    $("reimbursementStatus").value = "received";
    showToast(status === "received" ? "回補款已記下" : "待收款已記下");
    await refresh();
  }

  async function addIncome(event) {
    event.preventDefault();
    const incomeType = $("incomeType").value;
    const defaultTitle = {
      salary: "薪水",
      mother: "媽媽生活費",
      other: "其他收入"
    }[incomeType] || "收入";

    const { error } = await client.from("income_records").insert({
      user_id: state.user.id,
      cycle_id: state.cycle.id,
      account_id: optionalAccount("incomeAccountSelect"),
      date: $("incomeDate").value,
      income_type: incomeType,
      title: $("incomeTitle").value.trim() || defaultTitle,
      amount: toNumber($("incomeAmount").value)
    });
    if (error) throw error;
    event.target.reset();
    setDefaultDates();
    selectPreferredIncomeAccount(state.accounts.filter((account) => account.is_active !== false));
    showToast("這筆收入已記下");
    await refresh();
  }

  async function addSubscription(event) {
    event.preventDefault();
    const paymentMethod = $("subscriptionPaymentMethod").value;
    const usesCard = paymentMethod === "credit_card";
    const billingCycle = $("subscriptionBillingCycle")?.value || "monthly";
    const { error } = await client.from("monthly_subscriptions").insert({
      user_id: state.user.id,
      title: $("subscriptionTitle").value.trim(),
      amount: toNumber($("subscriptionAmount").value),
      billing_cycle: billingCycle,
      charge_month: billingCycle !== "monthly" ? toNumber($("subscriptionMonth").value) : null,
      charge_day: toNumber($("subscriptionDay").value),
      payment_method: paymentMethod,
      credit_card_id: usesCard ? requireCard("subscriptionCardSelect") : null,
      account_id: usesCard ? null : optionalAccount("subscriptionAccountSelect"),
      is_active: true
    });
    if (error) throw error;
    event.target.reset();
    $("subscriptionDay").value = new Date().getDate();
    toggleCardFields();
    showToast("訂閱項目已新增");
    await refresh();
  }

  async function toggleSubscription(id) {
    const row = state.subscriptions.find((item) => item.id === id);
    if (!row) return;
    const { error } = await client
      .from("monthly_subscriptions")
      .update({ is_active: row.is_active === false })
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;
    showToast(row.is_active === false ? "訂閱已啟用" : "訂閱已停用");
    await refresh();
  }

  async function deleteSubscription(id) {
    if (!window.confirm("確定要刪除這個訂閱項目嗎？")) return;
    const { error } = await client
      .from("monthly_subscriptions")
      .delete()
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;
    showToast("訂閱項目已刪除");
    await refresh();
  }

  async function insertTransaction(payload, reload = true) {
    const { data, error } = await client
      .from("transactions")
      .insert({
        user_id: state.user.id,
        cycle_id: state.cycle.id,
        ...payload
      })
      .select()
      .single();
    if (error) throw error;
    if (reload) await refresh();
    return data;
  }

  async function insertCardCharge(payload) {
    const { data, error } = await client
      .from("credit_card_charges")
      .insert({
        user_id: state.user.id,
        cycle_id: state.cycle.id,
        ...payload
      })
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  function parseSheetAmount(value) {
    return toNumber(String(value || "").replace(/[^\d.-]/g, ""));
  }

  function getDefaultStatementSheetMonth() {
    return state.cardCharges
      .filter(isActualStatement)
      .map((row) => String(row.charge_date || row.due_date || "").slice(0, 7))
      .filter((month) => /^\d{4}-\d{2}$/.test(month))
      .sort((a, b) => b.localeCompare(a))[0] || currentMonth();
  }

  function getStatementSheetMonth() {
    const form = $("statementSheetForm");
    if (!form?.dataset.month) form.dataset.month = getDefaultStatementSheetMonth();
    return form.dataset.month;
  }

  function setStatementSheetMonth(month) {
    const form = $("statementSheetForm");
    if (!form) return;
    form.dataset.month = month || currentMonth();
    renderStatementMonthTabs();
    loadStatementSheetBills();
  }

  function formatSheetMonth(month) {
    return String(month || "").replace("-", "/");
  }

  function getStatementSheetMonths() {
    const defaultMonth = getDefaultStatementSheetMonth();
    const months = new Set([defaultMonth]);
    state.cardCharges
      .filter(isActualStatement)
      .forEach((row) => {
        const month = String(row.charge_date || row.due_date || "").slice(0, 7);
        if (/^\d{4}-\d{2}$/.test(month)) months.add(month);
      });

    const base = parseLocalDate(`${defaultMonth}-01`);
    for (let index = 1; index < 6; index += 1) {
      const date = new Date(base);
      date.setMonth(base.getMonth() - index);
      months.add(formatDate(date).slice(0, 7));
    }

    return [...months].sort((a, b) => b.localeCompare(a));
  }

  function renderStatementMonthTabs() {
    const tabs = $("statementMonthTabs");
    if (!tabs) return;
    const activeMonth = getStatementSheetMonth();
    tabs.innerHTML = getStatementSheetMonths().map((month) => (
      `<button type="button" class="${month === activeMonth ? "active" : ""}" data-statement-month="${month}">${formatSheetMonth(month)}</button>`
    )).join("");
  }

  function splitStatementSheetTitle(title) {
    const [note, ...rest] = String(title || "").split(" / ");
    const normalizedNote = /^(實際信用卡帳單|期初信用卡帳單|信用卡帳單)$/.test(note || "") ? "" : note;
    return {
      note: normalizedNote || "",
      noteAmount: parseSheetAmount(rest.join(" / "))
    };
  }

  function clearStatementSheetRow(row) {
    delete row.dataset.sheetChargeId;
    delete row.dataset.sheetTransactionId;
    delete row.dataset.sheetStatus;
    row.querySelectorAll("input").forEach((input) => {
      if (input.type === "checkbox") input.checked = false;
      else input.value = "";
    });
    row.querySelectorAll("select").forEach((select) => {
      select.selectedIndex = 0;
    });
  }

  function renderSheetPaymentOptions(row, selected = "") {
    const select = row.querySelector("[data-sheet-payment-account]");
    const paid = row.querySelector("[data-sheet-paid]").checked;
    const cardId = row.querySelector("[data-sheet-card]").value;
    const autopay = getAutopayAccount(state.creditCards.find((card) => card.id === cardId));
    const wasPaid = row.dataset.sheetStatus === "paid";
    const fallback = wasPaid ? "未指定" : autopay ? `自動 · ${autopay.name}` : "手動預設";
    select.innerHTML = `<option value="">${escapeHtml(fallback)}</option>` + state.accounts
      .filter((account) => account.is_active !== false || account.id === selected)
      .map((account) => `<option value="${account.id}">${escapeHtml(account.name)}</option>`).join("");
    select.value = selected || "";
    select.disabled = !paid;
  }

  function setStatementSheetRow(row, values = {}) {
    clearStatementSheetRow(row);
    row.dataset.sheetChargeId = values.id || "";
    row.dataset.sheetTransactionId = values.transaction_id || "";
    row.dataset.sheetStatus = values.status || "pending";
    const titleParts = splitStatementSheetTitle(values.title);
    const paid = values.status === "paid";
    const setValue = (selector, value) => {
      const field = row.querySelector(selector);
      if (field) field.value = value || "";
    };
    const paidInput = row.querySelector("[data-sheet-paid]");
    if (paidInput) paidInput.checked = paid;
    setValue("[data-sheet-card]", values.card_id);
    setValue("[data-sheet-amount]", values.amount ? money(values.amount) : "");
    setValue("[data-sheet-note]", titleParts.note);
    setValue("[data-sheet-note-amount]", titleParts.noteAmount ? money(titleParts.noteAmount) : "");
    setValue("[data-sheet-date]", values.charge_date);
    setValue("[data-sheet-due]", values.due_date);
    setValue("[data-sheet-paid-date]", paid ? values.paid_at : "");
    renderSheetPaymentOptions(row, values.payment_account_id);
  }

  function loadStatementSheetBills() {
    const body = $("statementSheetRows");
    const template = body?.querySelector("tr");
    if (!body || !template) return;
    const month = getStatementSheetMonth();
    const rows = state.cardCharges
      .filter(isActualStatement)
      .filter((row) => String(row.charge_date || row.due_date || "").slice(0, 7) === month)
      .sort((a, b) => `${a.due_date || ""}${a.created_at || ""}`.localeCompare(`${b.due_date || ""}${b.created_at || ""}`));

    body.innerHTML = "";
    const sourceRows = rows.length ? rows : [{}];
    const sheetRows = sourceRows.map(() => {
      const row = template.cloneNode(true);
      body.appendChild(row);
      return row;
    });
    renderCardOptions();
    sheetRows.forEach((row, index) => {
      setStatementSheetRow(row, sourceRows[index]);
    });

    $("statementSheetPaymentAccount").value = "";
    $("statementSheetForm").dataset.loadedMonth = month;
    updateStatementSheetTotals();
  }

  function ensureStatementSheetLoaded() {
    const form = $("statementSheetForm");
    if (!form) return;
    if (form.dataset.loadedMonth === getStatementSheetMonth()) return;
    loadStatementSheetBills();
  }

  function getStatementSheetRows() {
    return [...document.querySelectorAll("#statementSheetRows tr")].map((row) => {
      const chargeId = row.dataset.sheetChargeId || "";
      const transactionId = row.dataset.sheetTransactionId || "";
      const rowPaymentAccountId = row.querySelector("[data-sheet-payment-account]").value;
      const previousStatus = row.dataset.sheetStatus;
      const cardId = row.querySelector("[data-sheet-card]")?.value || "";
      const amount = parseSheetAmount(row.querySelector("[data-sheet-amount]")?.value);
      const note = row.querySelector("[data-sheet-note]")?.value.trim() || "";
      const noteAmount = parseSheetAmount(row.querySelector("[data-sheet-note-amount]")?.value);
      const statementDate = row.querySelector("[data-sheet-date]")?.value || "";
      const dueDate = row.querySelector("[data-sheet-due]")?.value || "";
      const paid = Boolean(row.querySelector("[data-sheet-paid]")?.checked);
      const paidAt = row.querySelector("[data-sheet-paid-date]")?.value || "";
      return { row, chargeId, transactionId, rowPaymentAccountId, previousStatus, cardId, amount, note, noteAmount, statementDate, dueDate, paid, paidAt };
    }).filter((item) => item.chargeId || item.amount || item.note || item.noteAmount || item.statementDate || item.dueDate || item.paid || item.paidAt);
  }

  function updateStatementSheetTotals() {
    const rows = getStatementSheetRows();
    const amountTotal = rows.reduce((sum, row) => sum + toNumber(row.amount), 0);
    const noteAmountTotal = rows.reduce((sum, row) => sum + toNumber(row.noteAmount), 0);
    const amountCell = $("statementSheetAmountTotal");
    const noteAmountCell = $("statementSheetNoteAmountTotal");
    if (amountCell) amountCell.textContent = money(amountTotal);
    if (noteAmountCell) noteAmountCell.textContent = money(noteAmountTotal);
  }

  function addStatementSheetRow() {
    const body = $("statementSheetRows");
    const template = body?.querySelector("tr");
    if (!body || !template) return;
    const row = template.cloneNode(true);
    clearStatementSheetRow(row);
    body.appendChild(row);
    renderCardOptions();
    renderSheetPaymentOptions(row);
    updateStatementSheetTotals();
  }

  function enableStatementSheetDragScroll() {
    const scroller = document.querySelector(".statement-sheet-scroll");
    if (!scroller || scroller.dataset.dragScrollReady === "true") return;
    scroller.dataset.dragScrollReady = "true";
    let pointerId = null;
    let startX = 0;
    let startScrollLeft = 0;

    scroller.addEventListener("pointerdown", (event) => {
      if (event.target.closest("input, select, button, textarea")) return;
      pointerId = event.pointerId;
      startX = event.clientX;
      startScrollLeft = scroller.scrollLeft;
      scroller.setPointerCapture(pointerId);
    });

    scroller.addEventListener("pointermove", (event) => {
      if (pointerId !== event.pointerId) return;
      scroller.scrollLeft = startScrollLeft - (event.clientX - startX);
    });

    const stop = (event) => {
      if (pointerId !== event.pointerId) return;
      pointerId = null;
    };
    scroller.addEventListener("pointerup", stop);
    scroller.addEventListener("pointercancel", stop);
  }

  function getSheetPaymentAccount(row, manualDefault) {
    if (!row.paid) return null;
    if (row.rowPaymentAccountId) return row.rowPaymentAccountId;
    if (row.previousStatus === "paid") return null;
    const card = state.creditCards.find((item) => item.id === row.cardId);
    if (card?.autopay_account_id && !getAutopayAccount(card)) {
      throw new Error("自動扣繳帳戶已停用，請在最右欄選擇實際扣款帳戶。");
    }
    return card?.autopay_account_id || manualDefault || null;
  }

  async function addStatementSheetBills(event) {
    event.preventDefault();
    const rows = getStatementSheetRows();
    if (!rows.length) {
      showToast("先填一列帳單再儲存");
      return;
    }

    const manualDefault = $("statementSheetPaymentAccount").value;
    for (const row of rows) {
      if (!row.cardId) throw new Error("每一列都要選銀行");
      if (row.amount <= 0) throw new Error("帳單金額要大於 0");
      if (row.paid && row.paidAt > today()) throw new Error("繳款日期不能晚於今天");
      row.paymentAccountId = getSheetPaymentAccount(row, manualDefault);
    }
    let savedCount = 0;
    for (const row of rows) {
      const statementDate = row.statementDate || `${getStatementSheetMonth()}-01`;
      const noteAmountText = row.noteAmount > 0 ? ` / 備註金額 ${money(row.noteAmount)}` : "";
      const title = `${row.note || "信用卡帳單"}${noteAmountText}`;
      const chargePayload = {
        card_id: row.cardId,
        source_type: "opening_bill",
        title,
        charge_date: statementDate,
        due_date: row.dueDate || null,
        amount: row.amount,
        status: row.paid ? "paid" : "pending",
        paid_at: row.paid ? (row.paidAt || today()) : null,
        payment_account_id: row.paymentAccountId
      };

      if (row.chargeId) {
        const { data, error } = await client
          .from("credit_card_charges")
          .update(chargePayload)
          .eq("id", row.chargeId)
          .eq("user_id", state.user.id)
          .eq("status", row.previousStatus)
          .select("id").maybeSingle();
        if (error) throw error;
        if (!data) throw new Error("帳單已變更，請重新帶入帳單再確認。");
        row.row.dataset.sheetStatus = chargePayload.status;
        renderSheetPaymentOptions(row.row, chargePayload.payment_account_id);

        if (row.transactionId) {
          const txError = await client
            .from("transactions")
            .update({
              date: statementDate,
              title,
              amount: row.amount,
              gross_amount: row.amount,
              credit_card_id: row.cardId
            })
            .eq("id", row.transactionId)
            .eq("user_id", state.user.id);
          if (txError.error) throw txError.error;
        }
        savedCount += 1;
        continue;
      }

      const tx = await insertTransaction({
        kind: "opening_card_bill",
        date: statementDate,
        title,
        amount: row.amount,
        gross_amount: row.amount,
        payment_method: "credit_card",
        credit_card_id: row.cardId
      }, false);
      const saved = await insertCardCharge({
        ...chargePayload,
        transaction_id: tx.id
      });
      setStatementSheetRow(row.row, saved);
      savedCount += 1;
    }

    showToast(`已儲存 ${savedCount} 筆帳單`);
    await refresh();
    loadStatementSheetBills();
  }

  function runWish(event) {
    event.preventDefault();
    const amount = toNumber($("wishAmount").value);
    const title = $("wishTitle").value.trim() || "這筆購物";
    const summary = calculateSummary(amount);
    const canBuy = summary.safeToSpend >= 0;
    const result = $("wishResult");
    result.hidden = false;
    result.innerHTML = `
      <p class="eyebrow">${escapeHtml(title)}</p>
      <span>${canBuy ? "買下後仍高於底線" : "買下後會低於底線"}</span>
      <strong>${money(Math.abs(summary.safeToSpend))}</strong>
      <p>${canBuy ? `這筆刷下去後，還比你設定的底線多 ${money(summary.safeToSpend)}。` : `這筆刷下去後，會比你設定的底線少 ${money(Math.abs(summary.safeToSpend))}。`}</p>
      <button class="primary-button full-width" type="button" id="buyNowButton">記為信用卡支出</button>
    `;
    $("buyNowButton").addEventListener("click", async () => {
      const cardId = requireCard("expenseCardSelect");
      const tx = await insertTransaction({
        kind: "expense",
        date: today(),
        title,
        amount,
        gross_amount: amount,
        payment_method: "credit_card",
        credit_card_id: cardId,
        account_id: null
      }, false);
      await insertCardCharge({
        card_id: cardId,
        transaction_id: tx.id,
        source_type: "general",
        title: tx.title,
        charge_date: tx.date,
        due_date: getCardDueDate(cardId, tx.date),
        amount
      });
      $("wishForm").reset();
      result.hidden = true;
      showToast("這筆支出已記下");
      await refresh();
    });
  }

  function resetCreditCardForm() {
    const form = $("cardForm");
    form.reset();
    delete form.dataset.editCardId;
    $("cardSubmitButton").textContent = "新增信用卡";
    $("cancelCardEdit").hidden = true;
    const summary = form.closest("details")?.querySelector("summary");
    if (summary) summary.textContent = "新增信用卡";
  }

  function editCreditCard(id) {
    const card = state.creditCards.find((item) => item.id === id);
    if (!card) return;
    const form = $("cardForm");
    form.dataset.editCardId = id;
    $("cardName").value = card.name;
    $("cardClosingDay").value = card.closing_day;
    $("cardPaymentDay").value = card.payment_day;
    $("cardAutopayAccount").value = card.autopay_account_id || "";
    $("cardSubmitButton").textContent = "儲存修改";
    $("cancelCardEdit").hidden = false;
    const details = form.closest("details");
    if (details) {
      details.open = true;
      details.querySelector("summary").textContent = "編輯信用卡";
    }
    form.scrollIntoView({ block: "center" });
    $("cardClosingDay").focus();
  }

  async function addCreditCard(event) {
    event.preventDefault();
    const id = event.target.dataset.editCardId;
    const values = {
      name: $("cardName").value.trim(),
      closing_day: toNumber($("cardClosingDay").value),
      payment_day: toNumber($("cardPaymentDay").value)
    };
    if (!values.name || ![values.closing_day, values.payment_day].every((day) =>
      Number.isInteger(day) && day >= 1 && day <= 31
    )) throw new Error("請填寫卡片名稱，結帳日與繳款日須為 1～31 的整數。");
    const previous = state.creditCards.find((card) => card.id === id);
    const autopayId = $("cardAutopayAccount").value || null;
    if (autopayId && !state.accounts.some((account) => account.id === autopayId &&
      account.type === "bank" && account.is_active !== false)) throw new Error("請選擇有效的銀行帳戶");
    // Older databases can still create and edit manual cards.
    if (autopayId || previous?.autopay_account_id) values.autopay_account_id = autopayId;
    const { error } = id
      ? await client.from("credit_cards").update(values)
        .eq("id", id).eq("user_id", state.user.id).select("id").single()
      : await client.from("credit_cards").insert({ ...values, user_id: state.user.id, is_active: true });
    if (error?.code === "PGRST204" && autopayId) throw new Error("尚未啟用自動扣繳設定，請先更新資料庫。");
    if (error) throw error;
    resetCreditCardForm();
    showToast(id ? "信用卡已更新" : "信用卡已新增");
    await refresh();
  }

  async function toggleCreditCard(id) {
    const card = state.creditCards.find((item) => item.id === id);
    if (!card) return;
    const { error } = await client
      .from("credit_cards")
      .update({ is_active: !card.is_active })
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;
    showToast(card.is_active ? "信用卡已停用" : "信用卡已啟用");
    await refresh();
  }

  async function deleteCreditCard(id) {
    if (!window.confirm("確定刪除這張信用卡？相關刷卡明細與分期計畫也會一起刪除。")) return;
    const { error } = await client
      .from("credit_cards")
      .delete()
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;
    showToast("信用卡已刪除");
    await refresh();
  }

  async function addOpeningBill(event) {
    event.preventDefault();
    const amount = toNumber($("openingBillAmount").value);
    const cardId = requireCard("openingBillCardSelect");
    const title = "期初信用卡帳單";
    const date = $("openingBillDate").value;
    const tx = await insertTransaction({
      kind: "opening_card_bill",
      date,
      title,
      amount,
      gross_amount: amount,
      payment_method: "credit_card",
      credit_card_id: cardId
    }, false);
    await insertCardCharge({
      card_id: cardId,
      transaction_id: tx.id,
      source_type: "opening_bill",
      title,
      charge_date: date,
      due_date: $("openingBillDueDate").value || null,
      amount
    });
    event.target.reset();
    setDefaultDates();
    fillOpeningBillDatesFromCard();
    showToast("期初帳單已新增");
    await refresh();
  }

  async function addOpeningBill(event) {
    event.preventDefault();
    const amount = toNumber($("openingBillAmount").value);
    const cardId = requireCard("openingBillCardSelect");
    const title = "實際信用卡帳單";
    const date = $("openingBillDate").value;
    const tx = await insertTransaction({
      kind: "opening_card_bill",
      date,
      title,
      amount,
      gross_amount: amount,
      payment_method: "credit_card",
      credit_card_id: cardId
    }, false);
    await insertCardCharge({
      card_id: cardId,
      transaction_id: tx.id,
      source_type: "opening_bill",
      title,
      charge_date: date,
      due_date: $("openingBillDueDate").value || null,
      amount
    });
    event.target.reset();
    setDefaultDates();
    fillOpeningBillDatesFromCard();
    showToast("實際帳單已新增");
    await refresh();
  }

  async function addInstallment(event) {
    event.preventDefault();
    const cardId = requireCard("installmentCardSelect");
    const planPayload = {
      user_id: state.user.id,
      card_id: cardId,
      title: $("installmentTitle").value.trim(),
      purchase_date: today(),
      total_amount: toNumber($("installmentTotal").value),
      installment_count: toNumber($("installmentCount").value),
      first_due_date: $("installmentFirstDate").value,
      fee_total: toNumber($("installmentFee").value),
      is_active: true
    };
    const { data, error } = await client
      .from("installment_plans")
      .insert(planPayload)
      .select()
      .single();
    if (error) throw error;

    state.installmentPlans = [data, ...state.installmentPlans];
    await generateDueInstallments();
    event.target.reset();
    setDefaultDates();
    showToast("分期已新增");
    await refresh();
  }

  async function addCardFee(event) {
    event.preventDefault();
    const amount = toNumber($("cardFeeAmount").value);
    const cardId = requireCard("cardFeeCardSelect");
    const title = $("cardFeeTitle").value.trim() || "信用卡費用／利息";
    const date = $("cardFeeDate").value;
    const tx = await insertTransaction({
      kind: "card_fee",
      date,
      title,
      amount,
      gross_amount: amount,
      payment_method: "credit_card",
      credit_card_id: cardId
    }, false);
    await insertCardCharge({
      card_id: cardId,
      transaction_id: tx.id,
      source_type: "fee",
      title,
      charge_date: date,
      due_date: $("cardFeeDueDate").value,
      amount
    });
    event.target.reset();
    setDefaultDates();
    showToast("費用／利息已新增");
    await refresh();
  }

  async function addAccount(event) {
    event.preventDefault();
    const { error } = await client.from("accounts").insert({
      user_id: state.user.id,
      name: $("accountName").value.trim(),
      type: $("accountType").value,
      opening_balance: toNumber($("accountOpeningBalance").value),
      balance_date: $("accountBalanceDate").value,
      is_active: true
    });
    if (error) throw error;
    event.target.reset();
    $("accountOpeningBalance").value = 0;
    $("accountBalanceDate").value = today();
    showToast("帳戶已新增");
    await refresh();
  }

  async function editAccount(id) {
    const account = state.accounts.find((item) => item.id === id);
    if (!account) return;

    const name = window.prompt("帳戶名稱", account.name);
    if (name === null) return;
    const openingText = window.prompt("這天的餘額", account.opening_balance);
    if (openingText === null) return;
    const balanceDate = window.prompt("餘額日期（YYYY-MM-DD）", account.balance_date || today());
    if (balanceDate === null) return;
    const type = window.prompt("類型：bank / wallet / cash / other", account.type || "bank");
    if (type === null) return;

    const openingBalance = toNumber(openingText);
    const normalizedBalanceDate = balanceDate.trim();
    const normalizedType = type.trim();
    if (openingBalance < 0) throw new Error("餘額不能小於 0");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(normalizedBalanceDate)) {
      throw new Error("餘額日期請使用 YYYY-MM-DD 格式");
    }
    if (!["bank", "wallet", "cash", "other"].includes(normalizedType)) {
      throw new Error("類型只能是 bank、wallet、cash、other");
    }

    const { error } = await client
      .from("accounts")
      .update({
        name: name.trim() || account.name,
        opening_balance: openingBalance,
        balance_date: normalizedBalanceDate,
        type: normalizedType
      })
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;
    showToast("帳戶已更新");
    await refresh();
  }

  async function deleteAccount(id) {
    if (state.creditCards.some((card) => card.autopay_account_id === id)) {
      throw new Error("此帳戶已設定卡費自動扣繳，請先在「管理信用卡」更換扣款帳戶。");
    }
    if (!window.confirm("確定刪除這個帳戶？相關轉帳會一起刪除，原本連到這個帳戶的紀錄會改成未指定帳戶。")) return;
    const { error } = await client
      .from("accounts")
      .delete()
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;
    showToast("帳戶已刪除");
    await refresh();
  }

  async function addTransfer(event) {
    event.preventDefault();
    const fromId = $("transferFromSelect").value;
    const toId = $("transferToSelect").value;
    if (!fromId || !toId) throw new Error("請先新增來源與目的帳戶");
    if (fromId === toId) throw new Error("來源與目的帳戶不能相同");

    const { error } = await client.from("account_transfers").insert({
      user_id: state.user.id,
      cycle_id: state.cycle.id,
      from_account_id: fromId,
      to_account_id: toId,
      date: $("transferDate").value,
      title: $("transferTitle").value.trim() || "轉帳／儲值",
      amount: toNumber($("transferAmount").value)
    });
    if (error) throw error;
    event.target.reset();
    setDefaultDates();
    showToast("轉帳／儲值已新增");
    await refresh();
  }

  async function deleteTransfer(id) {
    if (!window.confirm("確定要刪除這筆轉帳／儲值嗎？")) return;
    const { error } = await client
      .from("account_transfers")
      .delete()
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;
    showToast("轉帳／儲值已刪除");
    await refresh();
  }

  async function deleteIncome(id) {
    if (!window.confirm("確定要刪除這筆收入嗎？")) return;
    const { error } = await client
      .from("income_records")
      .delete()
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;
    showToast("收入已刪除");
    await refresh();
  }

  async function copyMotherRequest() {
    const text = $("motherRequestMessage").value;
    if (!text) return;
    await navigator.clipboard.writeText(text);
    showToast("已複製給媽媽的訊息");
  }

  function buildAdvanceRequestMessage() {
    const split = getAdvanceSplitFromForm();
    const text = formatAdvanceRequestMessage(split.receivableRows);
    $("advanceRequestMessage").value = text;
    if (!text) showToast("請先填別人的餐點明細");
    return text;
  }

  async function copyAdvanceRequest() {
    const text = $("advanceRequestMessage").value || buildAdvanceRequestMessage();
    if (!text) return;
    await navigator.clipboard.writeText(text);
    showToast("已複製請款訊息");
  }

  async function editTransaction(id) {
    const row = state.transactions.find((item) => item.id === id);
    if (!row) return;
    ensureEditPaymentFields();
    renderCardOptions();
    renderAccountOptions();
    $("editId").value = row.id;
    $("editAmount").value = row.amount;
    $("editAmount").readOnly = !!row.invoice_data && row.kind === "expense";
    $("editAmount").min = row.invoice_data ? "0" : "1";
    $("editDate").value = row.date;
    if (row.invoice_data) $("editTitle").removeAttribute("maxlength");
    else $("editTitle").maxLength = 80;
    $("editTitle").value = row.title || "";
    $("editPaymentMethod").value = row.payment_method === "cash" && row.account_id
      ? "account"
      : (row.payment_method || "cash");
    $("editPaymentMethod").disabled = !!row.invoice_data && Number(row.gross_amount) === 0;
    if (row.credit_card_id && $("editCardSelect")) $("editCardSelect").value = row.credit_card_id;
    if ($("editAccountSelect")) $("editAccountSelect").value = row.account_id || "";
    toggleCardFields();
    $("editDialog").showModal();
  }

  async function saveEdit(event) {
    event.preventDefault();
    const id = $("editId").value;
    const existing = state.transactions.find((item) => item.id === id);
    const amount = toNumber($("editAmount").value);
    const { error } = await client
      .from("transactions")
      .update({
        amount,
        gross_amount: existing?.kind === "advance"
          ? Math.max(toNumber(existing.gross_amount), amount)
          : amount,
        date: $("editDate").value,
        title: $("editTitle").value.trim() || "一般支出"
      })
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;
    if (existing?.payment_method === "credit_card" && existing.kind === "expense") {
      const chargeError = await client
        .from("credit_card_charges")
        .update({ amount, title: $("editTitle").value.trim() || "一般支出" })
        .eq("transaction_id", id)
        .eq("user_id", state.user.id);
      if (chargeError.error) throw chargeError.error;
    }
    $("editDialog").close();
    showToast("紀錄已更新");
    await refresh();
  }

  async function saveEdit(event) {
    event.preventDefault();
    const id = $("editId").value;
    const existing = state.transactions.find((item) => item.id === id);
    if (!existing) return;

    const amount = toNumber($("editAmount").value);
    const date = $("editDate").value;
    const title = $("editTitle").value.trim() || (existing.kind === "advance" ? "代墊" : "一般消費");
    const paymentMode = $("editPaymentMethod")?.value || existing.payment_method || "cash";
    const paymentMethod = paymentMode === "account" ? "cash" : paymentMode;
    const cardId = paymentMode === "credit_card" ? requireCard("editCardSelect") : null;
    const accountId = paymentMode === "account" ? optionalAccount("editAccountSelect") : null;
    const grossAmount = existing.kind === "advance" ? Math.max(toNumber(existing.gross_amount), amount) : amount;

    const { error } = await client
      .from("transactions")
      .update({
        amount,
        gross_amount: grossAmount,
        date,
        title,
        payment_method: paymentMethod,
        credit_card_id: cardId,
        account_id: accountId
      })
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;

    if (existing.kind === "expense" || existing.kind === "advance") {
      if (paymentMethod === "credit_card" && grossAmount > 0) {
        const chargeAmount = existing.kind === "advance" ? grossAmount : amount;
        const sourceType = existing.kind === "advance" ? "advance" : "general";
        const existingCharge = state.cardCharges.find((charge) => charge.transaction_id === id);
        if (existingCharge) {
          const chargeError = await client
            .from("credit_card_charges")
            .update({
              card_id: cardId,
              source_type: sourceType,
              amount: chargeAmount,
              title,
              charge_date: date,
              due_date: getCardDueDate(cardId, date)
            })
            .eq("transaction_id", id)
            .eq("user_id", state.user.id);
          if (chargeError.error) throw chargeError.error;
        } else {
          await insertCardCharge({
            card_id: cardId,
            transaction_id: id,
            source_type: sourceType,
            title,
            charge_date: date,
            due_date: getCardDueDate(cardId, date),
            amount: chargeAmount
          });
        }
      } else if (paymentMethod !== "credit_card") {
        const chargeDelete = await client
          .from("credit_card_charges")
          .delete()
          .eq("transaction_id", id)
          .eq("user_id", state.user.id);
        if (chargeDelete.error) throw chargeDelete.error;
      }
    }

    $("editDialog").close();
    showToast("紀錄已更新");
    await refresh();
  }

  async function deleteTransaction(id) {
    if (!window.confirm("確定刪除這筆紀錄？相關待收款也會一起刪除。")) return;
    const chargeDelete = await client
      .from("credit_card_charges")
      .delete()
      .eq("transaction_id", id)
      .eq("user_id", state.user.id);
    if (chargeDelete.error) throw chargeDelete.error;
    const { error } = await client
      .from("transactions")
      .delete()
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;
    showToast("紀錄已刪除");
    await refresh();
  }

  async function markReceived(id) {
    const { error } = await client
      .from("reimbursements")
      .update({ status: "received", received_at: today() })
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;
    showToast("待收款已結清");
    await refresh();
  }

  async function deleteReimbursement(id) {
    if (!window.confirm("確定刪除這筆待收款？")) return;
    const { error } = await client
      .from("reimbursements")
      .delete()
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;
    showToast("待收款已刪除");
    await refresh();
  }

  function choosePaymentAccount() {
    const accounts = state.accounts.filter((account) => account.is_active !== false);
    if (!accounts.length) throw new Error("請先新增一個付款帳戶");
    if (accounts.length === 1) return accounts[0].id;

    const options = accounts
      .map((account, index) => `${index + 1}. ${account.name}`)
      .join("\n");
    const answer = window.prompt(`這筆卡費從哪個帳戶扣款？\n${options}`);
    if (answer === null) return null;

    const index = Number(answer.trim()) - 1;
    if (!Number.isInteger(index) || !accounts[index]) {
      throw new Error("請輸入付款帳戶前面的編號");
    }
    return accounts[index].id;
  }

  async function markCardChargePaid(id) {
    const row = state.cardCharges.find((item) => item.id === id);
    if (!row) throw new Error("找不到這筆帳單，請重新整理後再試");
    if (row.status !== "pending") return;
    const autopay = getPendingAutopay(row);
    if (autopay) {
      const card = state.creditCards.find((item) => item.id === row.card_id);
      $("autopayForm").dataset.chargeId = row.id;
      $("autopayBill").textContent = `${cardDisplayName(card)} · ${money(row.amount)}${row.due_date ? ` · ${row.due_date} 到期` : ""}`;
      $("autopayPaidAccount").innerHTML = state.accounts
        .filter((account) => account.is_active !== false)
        .map((account) => `<option value="${account.id}">${escapeHtml(account.name)}</option>`).join("");
      $("autopayPaidAccount").value = autopay.id;
      $("autopayPaidDate").max = today();
      $("autopayPaidDate").value = today();
      $("autopayError").hidden = true;
      $("autopayDialog").showModal();
      return;
    }
    const paymentAccountId = choosePaymentAccount();
    if (!paymentAccountId) return;
    await recordCardPayment(row, paymentAccountId, today());
  }

  async function confirmAutopay(event) {
    event.preventDefault();
    const row = state.cardCharges.find((item) => item.id === event.target.dataset.chargeId);
    try {
      if (!row || !getPendingAutopay(row)) throw new Error("帳單已變更，請重新整理後再確認。");
      await recordCardPayment(row, $("autopayPaidAccount").value, $("autopayPaidDate").value);
    } catch (error) {
      if (!$("autopayDialog").open) throw error;
      $("autopayError").textContent = error.message || "儲存失敗，請重試。";
      $("autopayError").hidden = false;
    }
  }

  async function recordCardPayment(row, paymentAccountId, paidAt) {
    if (!state.accounts.some((a) => a.id === paymentAccountId && a.is_active !== false)) {
      throw new Error("請選擇有效的扣款帳戶。");
    }
    if (!paidAt || paidAt > today()) throw new Error("請填寫實際扣款日，不能晚於今天。");
    const { data, error } = await client
      .from("credit_card_charges")
      .update({ status: "paid", paid_at: paidAt, payment_account_id: paymentAccountId })
      .eq("id", row.id)
      .eq("user_id", state.user.id)
      .eq("status", "pending")
      .select("id, status, paid_at, payment_account_id")
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error("這筆帳單已更新，請重新整理後核對繳款紀錄。");

    Object.assign(row, data);
    const balanceRow = state.accountBalanceCardCharges.find((item) => item.id === row.id);
    if (balanceRow) Object.assign(balanceRow, data);
    const sheetRow = [...$("statementSheetRows").rows].find((item) => item.dataset.sheetChargeId === row.id);
    if (sheetRow) {
      sheetRow.dataset.sheetStatus = data.status;
      sheetRow.querySelector("[data-sheet-paid]").checked = true;
      sheetRow.querySelector("[data-sheet-paid-date]").value = data.paid_at;
      renderSheetPaymentOptions(sheetRow, data.payment_account_id);
    }
    if ($("autopayDialog").open) $("autopayDialog").close();
    renderDashboard();
    showToast(`已記錄 ${money(row.amount)} 卡費，移至已繳紀錄`);
    await refresh();
  }

  async function editCardCharge(id) {
    const row = state.cardCharges.find((item) => item.id === id);
    if (!row) return;
    const title = window.prompt("明細名稱", row.title);
    if (title === null) return;
    const amountText = window.prompt("金額", row.amount);
    if (amountText === null) return;
    const dueDate = window.prompt("繳款日（YYYY-MM-DD，可留空）", row.due_date || "");
    if (dueDate === null) return;
    const amount = toNumber(amountText);
    if (amount <= 0) throw new Error("金額必須大於 0");

    const { error } = await client
      .from("credit_card_charges")
      .update({ title: title.trim() || row.title, amount, due_date: dueDate.trim() || null })
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;

    if (row.transaction_id && ["general", "opening_bill", "installment", "fee"].includes(row.source_type)) {
      const txError = await client
        .from("transactions")
        .update({ title: title.trim() || row.title, amount, gross_amount: amount })
        .eq("id", row.transaction_id)
        .eq("user_id", state.user.id);
      if (txError.error) throw txError.error;
    }

    showToast("信用卡明細已更新");
    await refresh();
  }

  async function deleteCardCharge(id) {
    const row = state.cardCharges.find((item) => item.id === id);
    if (!row) return;
    if (!window.confirm("確定刪除這筆信用卡明細？若是期初帳單或本期分期，對應支出也會刪除。")) return;
    const { error } = await client
      .from("credit_card_charges")
      .delete()
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;

    if (row.transaction_id && ["opening_bill", "installment", "fee"].includes(row.source_type)) {
      const txError = await client
        .from("transactions")
        .delete()
        .eq("id", row.transaction_id)
        .eq("user_id", state.user.id);
      if (txError.error) throw txError.error;
    }

    showToast("信用卡明細已刪除");
    await refresh();
  }

  async function deleteInstallment(id) {
    if (!window.confirm("確定刪除這個分期計畫？本期已產生的分期明細也會一起刪除。")) return;
    const relatedCharges = state.cardCharges.filter((charge) => charge.installment_plan_id === id);
    for (const charge of relatedCharges) {
      if (charge.transaction_id) {
        const txError = await client
          .from("transactions")
          .delete()
          .eq("id", charge.transaction_id)
          .eq("user_id", state.user.id);
        if (txError.error) throw txError.error;
      }
    }
    const { error } = await client
      .from("installment_plans")
      .delete()
      .eq("id", id)
      .eq("user_id", state.user.id);
    if (error) throw error;
    showToast("分期計畫已刪除");
    await refresh();
  }

  async function closeCycle() {
    if (!state.cycle) return;
    if (!window.confirm("要結束目前週期並開始新的發薪週期嗎？")) return;
    const { error } = await client
      .from("budget_cycles")
      .update({
        is_closed: true,
        expected_pay_date: today(),
        closed_at: new Date().toISOString()
      })
      .eq("id", state.cycle.id)
      .eq("user_id", state.user.id);
    if (error) throw error;
    state.cycle = null;
    showToast("已結束本期");
    await refresh();
  }

  function renderHistory() {
    const list = $("historyList");
    if (!list) return;

    const kindLabels = {
      expense: "一般消費",
      advance: "代墊",
      installment: "分期",
      opening_card_bill: "信用卡帳單",
      card_fee: "費用／利息"
    };
    const months = new Set([
      ...state.historyTransactions.map((row) => String(row.date || "").slice(0, 7)),
      ...state.historyIncomeRecords.map((row) => String(row.date || "").slice(0, 7)),
      ...state.historyCycles.map((row) => String(row.start_date || "").slice(0, 7))
    ].filter((month) => /^\d{4}-\d{2}$/.test(month)));
    const sortedMonths = [...months].sort((a, b) => b.localeCompare(a));
    if (!sortedMonths.length) {
      list.innerHTML = '<p class="empty-state">還沒有過去的紀錄。</p>';
      return;
    }

    list.innerHTML = sortedMonths.map((month) => {
      const transactions = state.historyTransactions
        .filter((row) => String(row.date || "").startsWith(month))
        .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      const incomeRecords = state.historyIncomeRecords.filter((row) => String(row.date || "").startsWith(month));
      const cycleIncome = state.historyCycles
        .filter((cycle) => String(cycle.start_date || "").startsWith(month))
        .reduce((sum, cycle) => sum + toNumber(cycle.salary_income) + toNumber(cycle.mother_support), 0);
      const income = cycleIncome
        + incomeRecords.reduce((sum, row) => sum + toNumber(row.amount), 0);
      const purchases = transactions.filter(row => row.kind !== "opening_card_bill");
      const spent = purchases.reduce((sum, row) => sum + toNumber(row.amount), 0);
      const receivedManual = state.historyReimbursements
        .filter((row) => row.status === "received" && !row.transaction_id && String(row.received_at || "").startsWith(month))
        .reduce((sum, row) => sum + toNumber(row.amount), 0);
      const balance = income + receivedManual - spent;
      const typeTotals = purchases.reduce((totals, row) => {
        totals[row.kind] = (totals[row.kind] || 0) + toNumber(row.amount);
        return totals;
      }, {});
      const typeRows = Object.entries(typeTotals)
        .filter(([, amount]) => amount > 0)
        .map(([kind, amount]) => `
          <div class="statement-detail-row">
            <span>${kindLabels[kind] || "其他"}</span>
            <strong>${money(amount)}</strong>
          </div>
        `).join("");
      const transactionRows = transactions.map((row) => `
        <div class="statement-detail-row">
          <span>${row.date || "未填日期"} · ${kindLabels[row.kind] || "其他"} · ${escapeHtml(row.title || "未命名")}</span>
          <strong>${money(row.amount)}</strong>
        </div>
      `).join("");

      return `
        <article class="record-item">
          <div>
            <p class="record-title">${month.replace("-", " 年 ")} 月</p>
            <p class="record-meta">${purchases.length} 筆消費 · 信用卡帳單不重複計入</p>
            <div class="history-summary">
              <span>當月收入<strong>${money(income)}</strong></span>
              <span>當月支出<strong>${money(spent)}</strong></span>
              <span>當月結餘<strong>${money(balance)}</strong></span>
            </div>
            <details class="statement-details">
              <summary>查看類型與明細</summary>
              <div class="statement-detail-list">
                ${typeRows || '<p class="record-meta">這個月沒有支出。</p>'}
                ${transactionRows ? `<div class="statement-detail-row statement-difference-row"><span>全部消費明細</span><strong>${transactions.length} 筆</strong></div>${transactionRows}` : ""}
              </div>
            </details>
          </div>
        </article>
      `;
    }).join("");
  }

  async function toggleHistory() {
    const list = $("historyList");
    const button = $("historyButton");
    if (!list || !button) return;

    if (!list.hidden) {
      list.hidden = true;
      button.textContent = "查看歷史";
      return;
    }

    button.disabled = true;
    button.textContent = "讀取中…";
    try {
      if (!state.historyLoaded) {
        const [cycles, transactions, incomeRecords, reimbursements] = await Promise.all([
          client.from("budget_cycles").select("*").eq("user_id", state.user.id).order("start_date", { ascending: false }),
          ledgerRows("transactions"),
          client.from("income_records").select("*").eq("user_id", state.user.id),
          client.from("reimbursements").select("*").eq("user_id", state.user.id)
        ]);
        [cycles, transactions, incomeRecords, reimbursements].forEach((result) => {
          if (result.error) throw result.error;
        });
        state.historyCycles = cycles.data || [];
        state.historyTransactions = transactions.data || [];
        state.historyIncomeRecords = incomeRecords.data || [];
        state.historyReimbursements = reimbursements.data || [];
        state.historyLoaded = true;
      }
      renderHistory();
      list.hidden = false;
      button.textContent = "收起歷史";
    } finally {
      button.disabled = false;
      if (list.hidden) button.textContent = "查看歷史";
    }
  }

  async function downloadBackup() {
    const [cycles, transactions, reimbursements, settings, creditCards, cardCharges, installmentPlans, accounts, accountTransfers, incomeRecords, subscriptions] = await Promise.all([
      client.from("budget_cycles").select("*").eq("user_id", state.user.id),
      ledgerRows("transactions"),
      client.from("reimbursements").select("*").eq("user_id", state.user.id),
      client.from("user_settings").select("*").eq("user_id", state.user.id),
      client.from("credit_cards").select("*").eq("user_id", state.user.id),
      ledgerRows("credit_card_charges"),
      client.from("installment_plans").select("*").eq("user_id", state.user.id),
      client.from("accounts").select("*").eq("user_id", state.user.id),
      client.from("account_transfers").select("*").eq("user_id", state.user.id),
      client.from("income_records").select("*").eq("user_id", state.user.id),
      client.from("monthly_subscriptions").select("*").eq("user_id", state.user.id)
    ]);
    [cycles, transactions, reimbursements, settings, creditCards, cardCharges, installmentPlans, accounts, accountTransfers, incomeRecords, subscriptions].forEach((result) => {
      if (result.error) throw result.error;
    });
    const blob = new Blob([JSON.stringify({
      exported_at: new Date().toISOString(),
      budget_cycles: cycles.data,
      transactions: transactions.data,
      reimbursements: reimbursements.data,
      user_settings: settings.data,
      credit_cards: creditCards.data,
      credit_card_charges: cardCharges.data,
      installment_plans: installmentPlans.data,
      accounts: accounts.data,
      account_transfers: accountTransfers.data,
      income_records: incomeRecords.data,
      monthly_subscriptions: subscriptions.data
    }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `left-backup-${today()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function restoreBackup(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    const backup = JSON.parse(await file.text());
    if (!window.confirm("還原會新增備份中的資料，請確認這是自己的備份檔。")) return;

    const rewrite = (rows) => (rows || []).map((row) => {
      const copy = { ...row, user_id: state.user.id };
      delete copy.created_at;
      delete copy.updated_at;
      return copy;
    });

    for (const table of ["budget_cycles", "accounts", "credit_cards", "installment_plans", "monthly_subscriptions", "transactions", "reimbursements", "credit_card_charges", "account_transfers", "income_records", "user_settings"]) {
      const rows = rewrite(backup[table]);
      if (!rows.length) continue;
      const { error } = await client.from(table).upsert(rows);
      if (error) throw error;
    }
    showToast("備份已還原");
    await refresh();
  }

  function setDefaultDates() {
    ["expenseDate", "incomeDate", "advanceDate", "openingBillDate", "installmentFirstDate", "cardFeeDate", "cardFeeDueDate", "transferDate", "accountBalanceDate"].forEach((id) => {
      const input = $(id);
      if (input) input.value = today();
    });
  }

  function setLabelText(controlId, text) {
    const label = $(controlId)?.closest("label");
    if (!label || !label.firstChild) return;
    label.firstChild.textContent = `\n            ${text}\n            `;
  }

  function wrapPanelForm(formId, label) {
    const form = $(formId);
    if (!form || form.closest(".panel-disclosure")) return;
    const details = document.createElement("details");
    details.className = "panel-disclosure";
    const summary = document.createElement("summary");
    summary.textContent = label;
    form.before(details);
    form.classList.remove("sub-form");
    details.append(summary, form);
  }

  function wrapPanelElement(elementId, label) {
    const element = $(elementId);
    if (!element || element.closest(".panel-disclosure")) return;
    const details = document.createElement("details");
    details.className = "panel-disclosure";
    const summary = document.createElement("summary");
    summary.textContent = label;
    element.before(details);
    details.append(summary, element);
  }

  function applyCopyOverrides() {
    ensureSubscriptionPanel();
    organizeDashboardSections();
    wrapPanelElement("cardList", "管理信用卡");
    wrapPanelForm("cardForm", "新增信用卡");
    wrapPanelForm("openingBillForm", "輸入實際帳單");
    wrapPanelForm("cardFeeForm", "新增費用或利息");
    wrapPanelForm("accountForm", "新增帳戶");
    wrapPanelForm("transferForm", "轉帳或儲值");
    const heroEyebrow = $("heroCard")?.querySelector(".eyebrow");
    if (heroEyebrow) heroEyebrow.textContent = "目前狀況";
    setLabelText("openingBillAmount", "實際帳單金額");
    setLabelText("openingBillDate", "帳單日");
    setLabelText("openingBillCardSelect", "信用卡");
    setLabelText("openingBillDueDate", "繳款日");
    const billReminderTitle = $("billReminderList")?.closest(".list-section")?.querySelector("h2");
    if (billReminderTitle) billReminderTitle.textContent = "帳單提醒";
    const billReminderDetail = $("billReminderList")?.closest(".list-section")?.querySelector(".section-title span");
    if (billReminderDetail) billReminderDetail.textContent = "只提醒已輸入的實際帳單";
    const cardChargeTitle = $("cardChargeList")?.closest(".list-section")?.querySelector("h2");
    if (cardChargeTitle) cardChargeTitle.textContent = "信用卡帳單";
    const cardDueMetric = $("cardDueAmount")?.closest(".metric-card");
    if (cardDueMetric && !$("cardDueDetail")) {
      const detail = document.createElement("small");
      detail.id = "cardDueDetail";
      detail.className = "metric-detail";
      cardDueMetric.appendChild(detail);
    }
    const openingButton = $("openingBillForm")?.querySelector("button[type=\"submit\"]");
    if (openingButton) openingButton.textContent = "新增實際帳單";
    const helper = $("openingBillForm")?.querySelector(".helper-text");
    if (helper) helper.textContent = "收到帳單後，填入帳單總額，就能和目前記下的刷卡金額核對。";
    if ($("subscriptionDay") && !$("subscriptionDay").value) {
      $("subscriptionDay").value = new Date().getDate();
    }
    if ($("subscriptionMonth") && !$("subscriptionMonth").value) {
      $("subscriptionMonth").value = new Date().getMonth() + 1;
    }
    ensureEditPaymentFields();
  }

  function organizeDashboardSections() {
    const recordSection = $("recordList")?.closest(".list-section");
    if (recordSection) {
      recordSection.id = "recentActivitySection";
      const title = recordSection.querySelector("h2");
      if (title) title.textContent = "最近動態";
      const detail = recordSection.querySelector(".section-title span");
      if (detail) detail.textContent = "最新 3 筆";
    }

    const reimbursementSection = $("reimbursementList")?.closest(".list-section");
    const reminderSection = $("billReminderList")?.closest(".list-section");
    if (reimbursementSection) {
      reimbursementSection.id = "reimbursementPanel";
      reimbursementSection.classList.add("work-panel");
      const title = reimbursementSection.querySelector("h2");
      if (title) title.textContent = "待收款明細";
      const detail = reimbursementSection.querySelector(".section-title span");
      if (detail) detail.textContent = "收到錢後會結清，不會再算一次收入";
    }
    if (reminderSection && $("cardPanel") && !reminderSection.closest("#cardPanel")) {
      $("cardPanel").appendChild(reminderSection);
    }

    const cardChargeSection = $("cardChargeList")?.closest(".list-section");
    if (cardChargeSection && $("cardPanel") && !cardChargeSection.closest("#cardPanel")) {
      $("cardPanel").appendChild(cardChargeSection);
    }

    const installmentSection = $("installmentList")?.closest(".list-section");
    if (installmentSection && $("installmentPanel") && !installmentSection.closest("#installmentPanel")) {
      $("installmentPanel").appendChild(installmentSection);
    }
  }

  function ensureEditPaymentFields() {
    if ($("editPaymentMethod")) return;
    const titleInput = $("editTitle");
    const titleLabel = titleInput?.closest("label");
    if (!titleLabel) return;

    const paymentLabel = document.createElement("label");
    paymentLabel.innerHTML = `
      付款方式
      <select id="editPaymentMethod">
        <option value="unknown">付款方式未知</option>
        <option value="cash">現金</option>
        <option value="account">帳戶／轉帳</option>
        <option value="credit_card">信用卡</option>
      </select>
    `;
    const cardLabel = document.createElement("label");
    cardLabel.id = "editCardLabel";
    cardLabel.innerHTML = `
      信用卡
      <select id="editCardSelect"></select>
    `;
    const accountLabel = document.createElement("label");
    accountLabel.id = "editAccountLabel";
    accountLabel.innerHTML = `
      扣款帳戶
      <select id="editAccountSelect"></select>
    `;

    titleLabel.after(paymentLabel, cardLabel, accountLabel);
    $("editPaymentMethod").addEventListener("change", toggleCardFields);
  }

  function ensureSubscriptionPanel() {
    if ($("subscriptionPanel")) return;
    const menu = document.querySelector(".app-menu-list");
    const installmentButton = menu?.querySelector('[data-panel="installmentPanel"]');
    const accountButton = menu?.querySelector('[data-panel="accountPanel"]');
    const button = document.createElement("button");
    button.className = "tab-button";
    button.type = "button";
    button.dataset.panel = "subscriptionPanel";
    button.innerHTML = "<strong>固定扣款</strong><span>管理訂閱和定期費用</span>";
    menu?.insertBefore(button, accountButton || installmentButton?.nextSibling || null);

    const panel = document.createElement("section");
    panel.className = "work-panel";
    panel.id = "subscriptionPanel";
    panel.innerHTML = `
      <form id="subscriptionForm" class="form-grid">
        <label>
          金額
          <input id="subscriptionAmount" type="number" min="1" step="1" inputmode="numeric" required>
        </label>
        <label>
          繳費頻率
          <select id="subscriptionBillingCycle">
            <option value="monthly">月繳</option>
            <option value="quarterly">每 3 個月</option>
            <option value="yearly">年繳</option>
          </select>
        </label>
        <label id="subscriptionMonthLabel" hidden>
          扣款月份（每 3 個月請填其中一次的月份）
          <input id="subscriptionMonth" type="number" min="1" max="12" step="1" inputmode="numeric">
        </label>
        <label>
          扣款日
          <input id="subscriptionDay" type="number" min="1" max="31" step="1" inputmode="numeric" required>
        </label>
        <label class="full-width">
          名稱
          <input id="subscriptionTitle" type="text" maxlength="80" placeholder="Netflix、iCloud、手機費" required>
        </label>
        <label>
          付款方式
          <select id="subscriptionPaymentMethod">
            <option value="cash">帳戶／現金</option>
            <option value="credit_card">信用卡</option>
          </select>
        </label>
        <label id="subscriptionCardLabel">
          信用卡
          <select id="subscriptionCardSelect"></select>
        </label>
        <label id="subscriptionAccountLabel">
          扣款帳戶
          <select id="subscriptionAccountSelect"></select>
        </label>
        <button class="primary-button full-width" type="submit">新增固定扣款</button>
        <p class="helper-text full-width">啟用的項目會先算進固定扣款。取消或暫停後，按「停用」就好。</p>
      </form>
      <div class="inline-list" id="subscriptionList"></div>
    `;
    const installmentPanel = $("installmentPanel");
    installmentPanel?.after(panel);
  }

  async function applyInvoicePayment(txRows, { method, cardId = null, accountId = null }) {
    if (!["cash", "account", "credit_card"].includes(method)) return;
    if (method === "credit_card" && !cardId) throw new Error("請選擇信用卡");
    if (method === "account" && !accountId) throw new Error("請選擇扣款帳戶");
    const dbMethod = method === "account" ? "cash" : method;
    for (const tx of txRows) {
      const amount = toNumber(tx.amount);
      const grossAmount = tx.kind === "advance"
        ? Math.max(toNumber(tx.gross_amount), amount)
        : amount;
      const { error } = await client
        .from("transactions")
        .update({
          payment_method: dbMethod,
          credit_card_id: method === "credit_card" ? cardId : null,
          account_id: method === "account" ? (accountId || null) : null
        })
        .eq("id", tx.id)
        .eq("user_id", state.user.id);
      if (error) throw error;
      if (method === "credit_card" && grossAmount > 0) {
        const sourceType = tx.kind === "advance" ? "advance" : "general";
        const chargeTitle = tx.title || (tx.kind === "advance" ? "代墊" : "電子發票");
        const existing = state.cardCharges.find((charge) => charge.transaction_id === tx.id);
        if (existing) {
          const { error: chargeError } = await client
            .from("credit_card_charges")
            .update({
              card_id: cardId,
              source_type: sourceType,
              amount: grossAmount,
              title: chargeTitle,
              charge_date: tx.date,
              due_date: getCardDueDate(cardId, tx.date)
            })
            .eq("transaction_id", tx.id)
            .eq("user_id", state.user.id);
          if (chargeError) throw chargeError;
        } else {
          const { error: chargeError } = await client.from("credit_card_charges").insert({
            user_id: state.user.id,
            cycle_id: tx.cycle_id || state.cycle?.id,
            card_id: cardId,
            transaction_id: tx.id,
            source_type: sourceType,
            title: chargeTitle,
            charge_date: tx.date,
            due_date: getCardDueDate(cardId, tx.date),
            amount: grossAmount,
            status: "pending"
          });
          if (chargeError) throw chargeError;
        }
      } else if (dbMethod === "cash") {
        const { error: deleteError } = await client
          .from("credit_card_charges")
          .delete()
          .eq("transaction_id", tx.id)
          .eq("user_id", state.user.id);
        if (deleteError) throw deleteError;
      }
    }
  }

  let invoiceView;
  function wireEvents() {
    invoiceView = window.LeftInvoiceUI({
      state, client, $, money, escapeHtml, currentMonth, refresh, ledgerRows, cardDisplayName, applyInvoicePayment
    });
    function getAuthCredentials() {
      const email = $("emailInput").value.trim();
      const password = $("passwordInput").value;
      return { email, password };
    }

    async function signInWithPassword() {
      const { email, password } = getAuthCredentials();
      if (state.passwordRecovery) {
        try {
          await ensureRecoverySession();
        } catch (error) {
          state.passwordRecovery = false;
          $("authEmailLabel").hidden = false;
          $("emailInput").required = true;
          $("passwordInput").autocomplete = "current-password";
          $("signInButton").textContent = "登入";
          $("resetPasswordButton").hidden = false;
          $("authMessage").textContent = error.message;
          return;
        }
        const { error } = await client.auth.updateUser({ password });
        if (error) {
          $("authMessage").textContent = `無法更新密碼：${error.message}`;
          return;
        }
        state.passwordRecovery = false;
        $("authMessage").textContent = "密碼已更新，正在登入…";
        window.history.replaceState({}, "", `${window.location.pathname}${window.location.search}`);
        await refresh();
        return;
      }

      const { data, error } = await client.auth.signInWithPassword({
        email,
        password
      });

      if (error) {
        $("authMessage").textContent = error.message === "Invalid login credentials"
          ? "登入失敗：Email 或密碼不正確。忘記密碼可以按下方重新設定。"
          : `登入失敗：${error.message}`;
        return;
      }

      state.user = data.user;
      $("signOutButton").hidden = false;
      $("changePasswordButton").hidden = false;
      $("authMessage").textContent = "登入成功。";
      await refresh();
    }

    async function signUpWithPassword() {
      const { email, password } = getAuthCredentials();
      const { data, error } = await client.auth.signUp({
        email,
        password
      });

      if (error) {
        $("authMessage").textContent = `建立帳號失敗：${error.message}`;
        return;
      }

      if (!data.session) {
        $("authMessage").textContent = "帳號已建立，請先到信箱完成確認，再回來用密碼登入。";
        return;
      }

      state.user = data.user;
      $("signOutButton").hidden = false;
      $("changePasswordButton").hidden = false;
      $("authMessage").textContent = "帳號已建立並登入成功。";
      await refresh();
    }

    $("authForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      await signInWithPassword();
    });

    $("signUpButton").addEventListener("click", wrap(signUpWithPassword));

    $("resetPasswordButton").addEventListener("click", wrap(async () => {
      const email = $("emailInput").value.trim();
      if (!email) {
        $("authMessage").textContent = "請先輸入你的 Email。";
        $("emailInput").focus();
        return;
      }
      const redirectTo = `${window.location.origin}${window.location.pathname}`;
      const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) throw error;
      $("authMessage").textContent = "重設密碼信已寄出，請到信箱點連結後設定新密碼。";
    }));

    $("changePasswordButton").addEventListener("click", () => {
      $("appMenuBackdrop").hidden = true;
      enterPasswordRecoveryMode();
    });

    $("signOutButton").addEventListener("click", async () => {
      await client.auth.signOut();
      window.location.reload();
    });

    $("cycleForm").addEventListener("submit", wrap(createCycle));
    $("expenseForm").addEventListener("submit", wrap(addExpense));
    $("incomeForm").addEventListener("submit", wrap(addIncome));
    $("subscriptionForm").addEventListener("submit", wrap(addSubscription));
    $("advanceForm").addEventListener("submit", wrap(addAdvance));
    $("reimbursementForm").addEventListener("submit", wrap(addManualReimbursement));
    $("wishForm").addEventListener("submit", runWish);
    $("wishPurchaseList").addEventListener("click", wrap(async (event) => {
      const editId = event.target.closest("[data-edit-wish]")?.dataset.editWish;
      const deleteId = event.target.closest("[data-delete-wish]")?.dataset.deleteWish;
      if (editId) await editTransaction(editId);
      else if (deleteId) await deleteTransaction(deleteId);
    }));
    $("cardForm").addEventListener("submit", wrap(addCreditCard));
    $("cancelCardEdit").addEventListener("click", resetCreditCardForm);
    $("statementSheetForm")?.addEventListener("submit", wrap(addStatementSheetBills));
    $("statementSheetRows").addEventListener("change", (event) => {
      if (!event.target.matches("[data-sheet-card], [data-sheet-paid]")) return;
      const row = event.target.closest("tr");
      const selected = event.target.matches("[data-sheet-card]") ? "" : row.querySelector("[data-sheet-payment-account]").value;
      renderSheetPaymentOptions(row, selected);
    });
    $("autopayForm").addEventListener("submit", wrap(confirmAutopay));
    $("cancelAutopay").addEventListener("click", () => $("autopayDialog").close());
    $("showAutopayBills").addEventListener("click", showPendingStatements);
    $("autopayFunding").addEventListener("click", (event) => {
      const accountId = event.target.closest("[data-fund-account]")?.dataset.fundAccount;
      if (accountId) prepareFundingTransfer(accountId);
    });
    enableStatementSheetDragScroll();
    $("statementMonthTabs")?.addEventListener("click", (event) => {
      const month = event.target.closest("[data-statement-month]")?.dataset.statementMonth;
      if (month) setStatementSheetMonth(month);
    });
    $("loadStatementSheetButton")?.addEventListener("click", loadStatementSheetBills);
    $("addStatementSheetRowButton")?.addEventListener("click", addStatementSheetRow);
    $("statementSheetRows")?.addEventListener("input", (event) => {
      if (event.target.matches("[data-sheet-amount], [data-sheet-note-amount]")) {
        updateStatementSheetTotals();
      }
    });
    $("openingBillForm").addEventListener("submit", wrap(addOpeningBill));
    $("installmentForm").addEventListener("submit", wrap(addInstallment));
    $("cardFeeForm").addEventListener("submit", wrap(addCardFee));
    $("accountForm").addEventListener("submit", wrap(addAccount));
    $("transferForm").addEventListener("submit", wrap(addTransfer));
    $("editForm").addEventListener("submit", wrap(saveEdit));
    $("cancelEditButton").addEventListener("click", () => $("editDialog").close());
    $("backupButton").addEventListener("click", wrap(downloadBackup));
    $("historyButton").addEventListener("click", wrap(toggleHistory));
    $("enableNotificationsButton").addEventListener("click", wrap(enablePushNotifications));
    $("attentionList").addEventListener("click", (event) => {
      const type = event.target.closest("[data-attention-type]")?.dataset.attentionType;
      if (type === "card") showPendingStatements();
      if (type === "reimbursement") showReimbursementDetails();
    });
    $("copyMotherRequestButton").addEventListener("click", wrap(copyMotherRequest));
    $("buildAdvanceRequestButton").addEventListener("click", wrap(buildAdvanceRequestMessage));
    $("copyAdvanceRequestButton").addEventListener("click", wrap(copyAdvanceRequest));
    ["advanceGross", "advancePersonal", "advanceShared", "advancePeople", "advanceOwn", "advanceMeals"].forEach((id) => {
      $(id).addEventListener("input", () => {
        try {
          $("advanceRequestMessage").value = formatAdvanceRequestMessage(getAdvanceSplitFromForm().receivableRows);
        } catch {
          $("advanceRequestMessage").value = "";
        }
      });
    });
    $("restoreInput").addEventListener("change", wrap(restoreBackup));
    document.querySelectorAll("[data-expense-note]").forEach((button) => {
      button.addEventListener("click", () => {
        const input = $("expenseTitle");
        input.value = button.dataset.expenseNote || "";
        input.focus();
      });
    });
    $("expensePaymentMethod").addEventListener("change", toggleCardFields);
    $("advancePaymentMethod").addEventListener("change", toggleCardFields);
    $("subscriptionPaymentMethod").addEventListener("change", toggleCardFields);
    $("subscriptionBillingCycle").addEventListener("change", toggleCardFields);
    $("openingBillCardSelect").addEventListener("change", fillOpeningBillDatesFromCard);
    makeMetricClickable("pendingAmount", "查看待收款明細", showReimbursementDetails);
    makeMetricClickable("spentAmount", "查看本月支出與發票明細", () => {
      invoiceView.showMonth();
      openDetailView("invoicePanel", "匯入電子發票");
    });
    makeMetricClickable("dailyAllowance", "查看收入明細", showIncomeDetails);
    makeMetricClickable("cardDueAmount", "查看未出帳信用卡明細", showPendingCardEstimateDetails);
    makeMetricClickable("futureInstallmentAmount", "查看分期細項", showInstallmentDetails);

    const closeAppMenu = () => {
      $("appMenuBackdrop").hidden = true;
    };

    ["openAppMenuButton", "detailAppMenuButton"].forEach((id) => {
      $(id).addEventListener("click", () => {
        $("appMenuBackdrop").hidden = false;
      });
    });
    $("closeAppMenuButton").addEventListener("click", closeAppMenu);
    $("appMenuBackdrop").addEventListener("click", (event) => {
      if (event.target === $("appMenuBackdrop")) closeAppMenu();
    });

    document.querySelectorAll(".tab-button[data-panel]").forEach((button) => {
      button.addEventListener("click", () => {
        const title = button.querySelector("strong")?.textContent.trim() || button.textContent.trim();
        openDetailView(button.dataset.panel, title);
        closeAppMenu();
      });
    });

    document.querySelectorAll(".panel-disclosure").forEach((disclosure) => {
      disclosure.addEventListener("toggle", () => {
        if (!disclosure.open) return;
        disclosure.parentElement?.querySelectorAll(":scope > .panel-disclosure").forEach((item) => {
          if (item !== disclosure) item.open = false;
        });
      });
    });

    $("detailBackButton").addEventListener("click", () => {
      if (detailHistoryActive) {
        window.history.back();
      } else {
        closeDetailView();
      }
    });

    window.addEventListener("popstate", () => {
      if (!detailHistoryActive) return;
      detailHistoryActive = false;
      closeDetailView();
    });

    $("recordList").addEventListener("click", wrap(async (event) => {
      const editId = event.target.dataset.edit;
      const deleteId = event.target.dataset.delete;
      if (editId) await editTransaction(editId);
      if (deleteId) await deleteTransaction(deleteId);
    }));

    $("allRecordList").addEventListener("click", wrap(async (event) => {
      if (event.target.closest("[data-record-batch]")) return;
      if (event.target.closest("[data-load-more-records]")) {
        state.recordBatch.limit = Math.max(30, Number(state.recordBatch.limit || 30)) + 30;
        renderTransactions();
        return;
      }
      if (event.target.closest("[data-show-all-months]")) {
        const monthSelect = $("recordMonthFilter");
        if (monthSelect) monthSelect.value = "all";
        state.recordBatch.limit = 30;
        renderTransactions();
        return;
      }
      const editId = event.target.closest("[data-edit]")?.dataset.edit;
      const deleteId = event.target.closest("[data-delete]")?.dataset.delete;
      const deleteIncomeId = event.target.closest("[data-delete-income]")?.dataset.deleteIncome;
      const receivedId = event.target.closest("[data-received]")?.dataset.received;
      const deleteReimbursementId = event.target.closest("[data-delete-reimbursement]")?.dataset.deleteReimbursement;
      const deleteTransferId = event.target.closest("[data-delete-transfer]")?.dataset.deleteTransfer;
      if (editId) await editTransaction(editId);
      else if (deleteId) await deleteTransaction(deleteId);
      else if (deleteIncomeId) await deleteIncome(deleteIncomeId);
      else if (receivedId) await markReceived(receivedId);
      else if (deleteReimbursementId) await deleteReimbursement(deleteReimbursementId);
      else if (deleteTransferId) await deleteTransfer(deleteTransferId);
      else if (state.recordBatch.active) {
        const card = event.target.closest("[data-record-batch-item]");
        if (!card || event.target.closest("button, a, input, select, label")) return;
        const id = card.dataset.recordBatchItem;
        const checkbox = card.querySelector("[data-record-batch]");
        const nextChecked = !state.recordBatch.selectedIds.has(id);
        if (nextChecked) state.recordBatch.selectedIds.add(id);
        else state.recordBatch.selectedIds.delete(id);
        if (checkbox) checkbox.checked = nextChecked;
        card.classList.toggle("is-batch-selected", nextChecked);
        updateRecordBatchUI();
      }
    }));
    $("allRecordList").addEventListener("change", (event) => {
      const box = event.target.closest("[data-record-batch]");
      if (!box) return;
      const id = box.dataset.recordBatch;
      if (box.checked) state.recordBatch.selectedIds.add(id);
      else state.recordBatch.selectedIds.delete(id);
      box.closest("[data-record-batch-item]")?.classList.toggle("is-batch-selected", box.checked);
      updateRecordBatchUI();
    });
    $("recordSearch").addEventListener("input", () => {
      state.recordBatch.limit = 30;
      renderTransactions();
    });
    $("recordMonthFilter")?.addEventListener("change", () => {
      state.recordBatch.limit = 30;
      state.recordBatch.selectedIds.clear();
      renderTransactions();
      if ($("recordTypeFilter")?.value === "unknown_payment" && state.recordBatch.editableRows.length) {
        state.recordBatch.active = true;
        state.recordBatch.auto = true;
        state.recordBatch.editableRows.forEach((row) => state.recordBatch.selectedIds.add(row.id));
        renderTransactions();
      }
    });
    $("recordTypeFilter").addEventListener("change", () => {
      state.recordBatch.limit = 30;
      const value = $("recordTypeFilter").value;
      if (value === "unknown_payment") {
        state.recordBatch.active = true;
        state.recordBatch.auto = true;
        state.recordBatch.selectedIds.clear();
        renderTransactions();
        state.recordBatch.editableRows.forEach((row) => state.recordBatch.selectedIds.add(row.id));
        renderTransactions();
        return;
      }
      if (state.recordBatch.auto) {
        state.recordBatch.active = false;
        state.recordBatch.auto = false;
        state.recordBatch.selectedIds.clear();
      }
      renderTransactions();
    });
    $("recordBatchToggle")?.addEventListener("click", () => {
      const nextActive = !state.recordBatch.active;
      state.recordBatch.active = nextActive;
      state.recordBatch.auto = false;
      state.recordBatch.selectedIds.clear();
      if (nextActive && $("recordTypeFilter")?.value === "unknown_payment") {
        state.recordBatch.editableRows.forEach((row) => state.recordBatch.selectedIds.add(row.id));
      }
      renderTransactions();
    });
    $("recordBatchMethod")?.addEventListener("change", () => {
      syncRecordBatchMethodFields();
      const msg = $("recordBatchMessage");
      if (msg) {
        msg.textContent = "";
        msg.hidden = true;
      }
    });
    const setAllRecordBatchSelected = (checked) => {
      state.recordBatch.editableRows.forEach((row) => {
        if (checked) state.recordBatch.selectedIds.add(row.id);
        else state.recordBatch.selectedIds.delete(row.id);
      });
      $("allRecordList")?.querySelectorAll("[data-record-batch]").forEach((box) => {
        box.checked = checked;
        box.closest("[data-record-batch-item]")?.classList.toggle("is-batch-selected", checked);
      });
      updateRecordBatchUI();
    };
    $("recordBatchSelectAll")?.addEventListener("click", () => setAllRecordBatchSelected(true));
    $("recordBatchClearAll")?.addEventListener("click", () => setAllRecordBatchSelected(false));
    $("recordBatchApply")?.addEventListener("click", wrap(async () => {
      const msg = $("recordBatchMessage");
      const showBatchError = (text) => {
        if (!msg) return;
        msg.textContent = text;
        msg.hidden = !text;
      };
      showBatchError("");
      const method = $("recordBatchMethod")?.value || "credit_card";
      const cardId = method === "credit_card" ? ($("recordBatchCard")?.value || null) : null;
      const accountId = method === "account" ? ($("recordBatchAccount")?.value || null) : null;
      if (method === "credit_card" && !cardId) {
        showBatchError("請先到「信用卡與帳單」建立信用卡，才能指定為信用卡付款。");
        return;
      }
      if (method === "account" && !accountId) {
        showBatchError("請先到「帳戶」建立帳戶，或改選「現金」。");
        return;
      }
      const targets = state.recordBatch.editableRows.filter((row) => state.recordBatch.selectedIds.has(row.id));
      if (!targets.length) return;
      const applyBtn = $("recordBatchApply");
      applyBtn.disabled = true;
      applyBtn.textContent = "更新中…";
      try {
        await applyInvoicePayment(targets, { method, cardId, accountId });
        state.recordBatch.selectedIds.clear();
        if ($("recordTypeFilter")?.value !== "unknown_payment") {
          state.recordBatch.active = false;
          state.recordBatch.auto = false;
        }
        showToast(`已更新 ${targets.length} 筆付款方式`);
        await refresh();
      } catch (error) {
        showBatchError(error?.message || "無法更新付款方式");
        updateRecordBatchUI();
      }
    }));
    $("recordSubAutoBox")?.addEventListener("click", wrap(async (event) => {
      const btn = event.target.closest("#recordSubAutoApply");
      if (!btn || btn.disabled) return;
      const matches = state.recordBatch.subMatches || [];
      if (!matches.length) return;
      btn.disabled = true;
      btn.textContent = "套用中…";
      try {
        for (const match of matches) {
          await applyInvoicePayment([match.transaction], match.payment);
        }
        state.recordBatch.selectedIds.clear();
        showToast(`已依固定扣款套用 ${matches.length} 筆付款方式`);
        await refresh();
      } catch (error) {
        btn.disabled = false;
        btn.textContent = `一鍵套用固定扣款付款方式（${matches.length} 筆）`;
        showToast(error?.message || "無法自動套用付款方式");
      }
    }));

    $("reimbursementList").addEventListener("click", wrap(async (event) => {
      const receivedId = event.target.dataset.received;
      const deleteId = event.target.dataset.deleteReimbursement;
      if (receivedId) await markReceived(receivedId);
      if (deleteId) await deleteReimbursement(deleteId);
    }));

    $("cardChargeList").addEventListener("click", wrap(async (event) => {
      const tab = event.target.closest("button[data-card-statement-tab]")?.dataset.cardStatementTab;
      const paidButton = event.target.closest("[data-pay-card-charge]");
      const paidId = paidButton?.dataset.payCardCharge;
      const editId = event.target.closest("[data-edit-card-charge]")?.dataset.editCardCharge;
      const deleteId = event.target.closest("[data-delete-card-charge]")?.dataset.deleteCardCharge;
      if (tab) {
        $("cardChargeList").dataset.cardStatementTab = tab;
        renderCardCharges();
        return;
      }
      if (paidId) {
        const originalText = paidButton.textContent;
        paidButton.disabled = true;
        paidButton.textContent = "處理中…";
        try {
          await markCardChargePaid(paidId);
        } finally {
          if (paidButton.isConnected) {
            paidButton.disabled = false;
            paidButton.textContent = originalText;
          }
        }
      }
      if (editId) await editCardCharge(editId);
      if (deleteId) await deleteCardCharge(deleteId);
    }));

    $("billReminderList").addEventListener("click", wrap(async (event) => {
      const paidButton = event.target.closest("[data-pay-card-charge]");
      const paidId = paidButton?.dataset.payCardCharge;
      if (paidId) {
        const originalText = paidButton.textContent;
        paidButton.disabled = true;
        paidButton.textContent = "處理中…";
        try {
          await markCardChargePaid(paidId);
        } finally {
          if (paidButton.isConnected) {
            paidButton.disabled = false;
            paidButton.textContent = originalText;
          }
        }
      }
    }));

    $("cardList").addEventListener("click", wrap(async (event) => {
      const editId = event.target.closest("[data-edit-card]")?.dataset.editCard;
      if (editId) editCreditCard(editId);
      const toggleId = event.target.dataset.toggleCard;
      const deleteId = event.target.dataset.deleteCard;
      if (toggleId) await toggleCreditCard(toggleId);
      if (deleteId) await deleteCreditCard(deleteId);
    }));

    $("accountList").addEventListener("click", wrap(async (event) => {
      const editId = event.target.dataset.editAccount;
      const deleteId = event.target.dataset.deleteAccount;
      if (editId) await editAccount(editId);
      if (deleteId) await deleteAccount(deleteId);
    }));

    $("installmentList").addEventListener("click", wrap(async (event) => {
      const deleteId = event.target.dataset.deleteInstallment;
      if (deleteId) await deleteInstallment(deleteId);
    }));

    $("transferList").addEventListener("click", wrap(async (event) => {
      const deleteId = event.target.dataset.deleteTransfer;
      if (deleteId) await deleteTransfer(deleteId);
    }));

    $("incomeList").addEventListener("click", wrap(async (event) => {
      const deleteId = event.target.dataset.deleteIncome;
      if (deleteId) await deleteIncome(deleteId);
    }));

    $("subscriptionList").addEventListener("click", wrap(async (event) => {
      const toggleId = event.target.dataset.toggleSubscription;
      const deleteId = event.target.dataset.deleteSubscription;
      if (toggleId) await toggleSubscription(toggleId);
      if (deleteId) await deleteSubscription(deleteId);
    }));
  }

  function wrap(fn) {
    return async function wrapped(event) {
      const form = event?.target instanceof HTMLFormElement ? event.target : null;
      const submitter = event?.submitter || form?.querySelector("button[type=\"submit\"]");
      if (form?.dataset.submitting === "true") return;
      try {
        if (form) form.dataset.submitting = "true";
        if (submitter) submitter.disabled = true;
        await fn(event);
        if (submitter) submitter.disabled = false;
        if (form) delete form.dataset.submitting;
      } catch (error) {
        console.error(error);
        if (submitter) submitter.disabled = false;
        if (form) delete form.dataset.submitting;
        showToast(error.message || "操作失敗，請稍後再試");
      }
    };
  }

  setDefaultDates();
  applyCopyOverrides();
  registerServiceWorker();
  wireEvents();
  initAuth().catch((error) => {
    console.error(error);
    $("bootTitle").textContent = "Left. 暫時無法載入";
    $("bootText").textContent = error.message || "請按下方按鈕重新載入。";
    $("bootReloadButton").hidden = false;
    setVisible("bootPanel", true);
    showToast("初始化失敗，請檢查 Supabase 設定");
  });
})();
