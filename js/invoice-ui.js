"use strict";
window.LeftInvoiceUI = function ({
  state, client, $, money, escapeHtml: esc, currentMonth, refresh, ledgerRows, cardDisplayName, applyInvoicePayment
}) {
  const I = window.LeftInvoices;
  const labels = { new: "新增", existing: "已存在", pending: "待確認", changed: "異動", invalid: "無法解析" };
  const file = $("invoiceFile"), fileLabel = $("invoiceFileLabel"), stamp = $("invoiceStamp");
  const preview = $("invoicePreview"), rows = $("invoiceRows"), summary = $("invoiceSummary");
  const confirm = $("invoiceConfirm"), month = $("invoiceMonth"), stats = $("invoiceStats");
  const message = $("invoiceMessage");
  const importMethod = $("invoiceImportPaymentMethod");
  const importCardLabel = $("invoiceImportCardLabel"), importCardSelect = $("invoiceImportCardSelect");
  const importAccountLabel = $("invoiceImportAccountLabel"), importAccountSelect = $("invoiceImportAccountSelect");
  let entries = [], parsed, ledger, owner, busy = false;
  const price = n => n == null ? "金額未明" : Number.isInteger(n) ? money(n) : "$" + n;
  const line = (name, value) => `<div class="invoice-line"><span>${esc(name)}</span><strong>${esc(value)}</strong></div>`;
  const badge = (type, text) => `<span class="invoice-badge invoice-badge-${esc(type)}">${esc(text)}</span>`;
  const range = r => r.from ? r.from + " ～ " + r.to : "無有效日期";
  const outcome = r => `新增 ${r.added}、連結 ${r.linked}、更新 ${r.changed}、已存在 ${r.existing}、略過 ${r.skipped}`;

  function activeCards() {
    return (state.creditCards || []).filter(c => c.is_active !== false);
  }

  function activeAccounts() {
    return (state.accounts || []).filter(a => a.is_active !== false);
  }

  function cardOptions(selected = "") {
    const cards = activeCards();
    if (!cards.length) return '<option value="">尚未建立信用卡</option>';
    return cards.map(c => `<option value="${esc(c.id)}" ${c.id === selected ? "selected" : ""}>${esc(cardDisplayName ? cardDisplayName(c) : c.name)}</option>`).join("");
  }

  function accountOptions(selected = "") {
    const accounts = activeAccounts();
    if (!accounts.length) return '<option value="">尚未建立帳戶</option>';
    return accounts.map(a =>
      `<option value="${esc(a.id)}" ${a.id === selected ? "selected" : ""}>${esc(a.name)}</option>`).join("");
  }

  function syncImportPaymentControls() {
    if (!importMethod) return;
    const prevCard = importCardSelect?.value || "";
    const prevAccount = importAccountSelect?.value || "";
    if (importCardSelect) importCardSelect.innerHTML = cardOptions(prevCard);
    if (importAccountSelect) importAccountSelect.innerHTML = accountOptions(prevAccount);
    const mode = importMethod.value;
    if (importCardLabel) importCardLabel.hidden = mode !== "credit_card";
    if (importAccountLabel) importAccountLabel.hidden = mode !== "account";
  }

  function paymentTag(t) {
    if (t.payment_method === "unknown") return badge("pending", "付款方式未知");
    if (t.payment_method === "credit_card") {
      const card = (state.creditCards || []).find(c => c.id === t.credit_card_id);
      return badge("existing", card ? (cardDisplayName ? cardDisplayName(card) : card.name) : "信用卡");
    }
    const account = (state.accounts || []).find(a => a.id === t.account_id);
    return badge("existing", account ? account.name : "現金");
  }

  function detail(inv) {
    return inv.items.map(i => `
      <div class="invoice-line">
        <span>${esc(i.name || "品名未提供")}${i.quantity != null ? " × " + esc(String(i.quantity)) : ""}
          ${i.price != null ? " · 單價 " + esc(String(i.price)) : ""} · ${esc(String(i.amount ?? "—"))} 元</span>
        ${i.amount < 0 ? "折抵" : ""}
      </div>`).join("") +
      (inv.amount !== null && inv.total > inv.amount && !inv.voided ? line("折讓", money(inv.total - inv.amount)) : "");
  }

  function paymentTargetName(payment) {
    if (!payment) return "";
    if (payment.method === "credit_card") {
      const card = (state.creditCards || []).find(c => c.id === payment.cardId);
      return card ? (cardDisplayName ? cardDisplayName(card) : card.name) : "信用卡";
    }
    if (payment.method === "account") {
      const account = (state.accounts || []).find(a => a.id === payment.accountId);
      return account ? account.name : "帳戶";
    }
    return "現金";
  }

  function renderStats() {
    const { invoices, total, unknown } = I.monthly(state.accountBalanceTransactions, month.value || currentMonth());
    const unknownInvoices = invoices.filter(t => t.payment_method === "unknown" && Number(t.amount) > 0);
    const subMatches = window.LeftBudget?.matchSubscriptionsToUnknownTransactions
      ? window.LeftBudget.matchSubscriptionsToUnknownTransactions(state.subscriptions, unknownInvoices, state.accountBalanceTransactions)
      : [];
    const subAutoBox = subMatches.length ? `
      <div class="invoice-batch-box" data-sub-auto-box>
        <div class="invoice-batch-header">
          <strong>偵測到 ${subMatches.length} 筆符合固定扣款</strong>
        </div>
        ${subMatches.map(m => `<p class="record-meta">${esc(m.transaction.date)} · ${money(m.transaction.amount)} → ${esc(paymentTargetName(m.payment))}（對應：${esc(m.subscription.title || "固定扣款")}）</p>`).join("")}
        <button type="button" class="primary-button full-width" data-batch-auto-sub>一鍵套用固定扣款付款方式（${subMatches.length} 筆）</button>
      </div>` : "";
    const batchBox = unknownInvoices.length ? `
      <div class="invoice-batch-box" data-batch-box>
        <div class="invoice-batch-header">
          <strong>批次指定付款方式（${unknownInvoices.length} 筆未知）</strong>
          <div class="batch-select-actions">
            <button type="button" class="secondary-button batch-select-button" data-batch-select-all disabled>全選</button>
            <button type="button" class="secondary-button batch-select-button" data-batch-clear-all>取消全選</button>
          </div>
        </div>
        <div class="form-grid">
          <label class="full-width">付款方式
            <select data-batch-method>
              <option value="credit_card">信用卡</option>
              <option value="cash">現金</option>
              <option value="account">帳戶／轉帳</option>
            </select>
          </label>
          <label class="full-width" data-batch-card-wrap>刷哪張信用卡
            <select data-batch-card>${cardOptions()}</select>
          </label>
          <label class="full-width" data-batch-account-wrap hidden>扣款帳戶
            <select data-batch-account>${accountOptions()}</select>
          </label>
        </div>
        <button type="button" class="primary-button full-width" data-batch-apply>套用至已勾選（${unknownInvoices.length} 筆）</button>
      </div>` : "";
    stats.innerHTML = line("當月總支出", money(total)) +
      `<p class="record-meta">按記帳日統計，代墊只計自己負擔的部分。</p>
      ${unknown ? `<p class="record-meta">含付款方式未知 ${money(unknown)}，已計入支出，尚未扣帳戶或增加卡費。</p>` : ""}
      ${subAutoBox}
      ${batchBox}
      <h3>本月發票 · ${invoices.length} 張</h3>` +
      invoices.map(t => {
        const inv = t.invoice_data;
        const canBatch = t.payment_method === "unknown" && Number(t.amount) > 0;
        return `<details class="invoice-card" data-saved="${esc(t.id)}"><summary>
          ${canBatch ? `<input type="checkbox" class="invoice-batch-check" data-batch-tx="${esc(t.id)}" checked aria-label="選取 ${esc(t.title)}">` : ""}
          ${inv.voided ? badge("invalid", "已作廢") : paymentTag(t)}
          <span class="invoice-card-title">${esc(t.title)}</span>
          <strong class="invoice-card-amount">${price(inv.amount)}</strong>
        </summary>
          <p class="record-meta">${esc(inv.date)} · ${esc(inv.seller)} · ${esc(inv.number)} · ${esc(inv.status)} · 入帳 ${money(t.amount)}</p>
          ${detail(inv)}
        </details>`;
      }).join("");
  }

  function updateBatchButton() {
    const btn = stats.querySelector("[data-batch-apply]");
    if (!btn) return;
    const boxes = [...stats.querySelectorAll("[data-batch-tx]")];
    const checked = boxes.filter(b => b.checked).length;
    btn.textContent = `套用至已勾選（${checked} 筆）`;
    btn.disabled = checked === 0;
    const selectAllBtn = stats.querySelector("[data-batch-select-all]");
    const clearAllBtn = stats.querySelector("[data-batch-clear-all]");
    if (selectAllBtn) selectAllBtn.disabled = boxes.length === 0 || checked === boxes.length;
    if (clearAllBtn) clearAllBtn.disabled = checked === 0;
  }

  function reset() {
    preview.hidden = true;
    rows.replaceChildren();
    summary.replaceChildren();
    entries = [];
    parsed = ledger = null;
    message.textContent = "";
    if (fileLabel) fileLabel.textContent = "選擇財政部電子發票明細 CSV";
  }

  function render() {
    if (owner !== state.user.id) {
      reset();
      owner = state.user.id;
      month.value = currentMonth();
    }
    syncImportPaymentControls();
    const last = state.settings?.last_invoice_import;
    $("invoiceLast").textContent = last
      ? "上次成功匯入 " + new Date(last.at).toLocaleString("zh-TW") + " · " + range(last) + " · " + outcome(last)
      : "尚無匯入紀錄";
    renderStats();
  }

  function card(e, n) {
    const inv = e.inv;
    if (e.reason) {
      return `<div class="invoice-card invoice-card-warning">${badge(e.type, labels[e.type])}<span>${esc(e.reason)}</span><strong>${price(e.amount)}</strong></div>`;
    }
    const old = e.row?.invoice_data;
    const preserve = e.row && (e.row.kind !== "expense" || Number(e.row.gross_amount) !== old.amount);
    return `<details class="invoice-card" data-entry="${n}">
      <summary>${badge(e.type, labels[e.type])}<span class="invoice-card-title" data-note>${esc(e.title)}</span><strong class="invoice-card-amount">${price(inv.amount)}</strong><small></small></summary>
      <p class="record-meta">${esc(inv.date)} · ${esc(inv.seller)} · ${esc(inv.number)} · ${esc(inv.status)} · 折讓 ${esc(inv.allowance)}</p>
      ${e.needsNet ? `<label>請核對折讓後實付額（原總額 ${money(inv.total)}）
        <input type="number" min="0" max="${inv.total}" step="1" data-net value="${inv.amount ?? ""}"></label>` : ""}
      ${e.plan ? `<p class="invoice-warning">與分期「${esc(e.plan.title)}」總額相同。如果已分期記帳，請略過，避免整筆再計一次。</p>` : ""}
      ${e.matches.length || e.plan ? `<label>可能已記帳，請選擇處理方式<select data-choice>
        <option value="">尚未決定</option>
        ${e.matches.map(t => `<option value="${esc(t.id)}">連結 ${esc(t.date)} · ${esc(t.title)} · ${money(t.gross_amount)}</option>`).join("")}
        <option value="new">另行新增</option><option value="skip">略過</option>
      </select></label>` : ""}
      ${e.type === "changed" ? `<label class="invoice-check"><input type="checkbox" data-change>
        確認異動（原為 ${esc(old.status)} ${money(old.amount)}）${preserve ? "，只更新發票，保留原分攤或手動金額" : "，同步更新消費金額"}</label>` : ""}
      ${detail(inv)}
    </details>`;
  }

  function updateSummary() {
    const operations = entries.map(I.operation);
    const targets = operations.filter(o => o?.action === "link").map(o => o.id);
    const duplicate = new Set(targets).size !== targets.length;
    const changes = operations.filter(o => o && o.action !== "touch").length;
    summary.innerHTML = `<p class="record-meta">發票日期 ${esc(range(parsed))}</p>` +
      Object.entries(labels).map(([key, name]) => {
        const set = entries.filter(e => e.type === key);
        const amount = set.reduce((sum, e) => sum + (e.amount ?? 0), 0);
        const missing = set.filter(e => e.amount == null).length;
        return line(name + " · " + set.length + " 筆", money(amount) + (missing ? " ＋ " + missing + " 筆未明" : ""));
      }).join("") +
      (duplicate ? '<p class="invoice-warning">同一筆手動消費不能連結多張發票。</p>' : "") +
      (!stamp.value ? '<p class="invoice-warning">請補上匯出時間，才能確認新舊順序。</p>' : "");
    rows.querySelectorAll("[data-entry]").forEach(el => {
      const n = el.dataset.entry;
      const e = entries[n], action = operations[n]?.action;
      el.querySelector("small").textContent = e.type === "existing" ? "" :
        action ? { insert: "將新增", link: "將連結", update: "將更新" }[action] :
          e.choice === "skip" ? "略過" : (e.matches.length || e.plan) && !e.choice ? "請選配對" :
            e.needsNet && e.amount == null ? "請核對金額" : "待確認";
    });
    confirm.textContent = changes ? "確認匯入 " + changes + " 筆" : "確認比對結果（無新增）";
    confirm.disabled = duplicate || !stamp.value || (!changes && !entries.some(e => e.type === "existing"));
  }

  function plan() {
    if (!parsed) return;
    const time = stamp.value.length === 16 ? stamp.value + ":00" : stamp.value;
    entries = I.preview(parsed, ledger, time, state.installmentPlans);
    entries.sort((a,b) => ["changed","pending","invalid","new","existing"].indexOf(a.type) -
      ["changed","pending","invalid","new","existing"].indexOf(b.type));
    rows.innerHTML = entries.map(card).join("");
    preview.hidden = false;
    updateSummary();
  }

  async function run(work) {
    if (busy) return;
    busy = true;
    file.disabled = preview.inert = stats.inert = true;
    const user = owner;
    try {
      await work(user);
    } catch (err) {
      message.textContent = err?.message || "無法確認寫入結果，請重新整理後再選檔比對。重試不會重複入帳。";
    } finally {
      busy = false;
      file.disabled = preview.inert = stats.inert = false;
    }
  }

  file.addEventListener("change", () => run(async user => {
    const selected = file.files[0];
    file.value = "";
    reset();
    if (!selected) return;
    if (fileLabel) fileLabel.textContent = "已選擇：" + selected.name;
    message.textContent = "正在核對發票與帳本…";
    try {
      parsed = I.parse(new TextDecoder("utf-8", { fatal: true }).decode(await selected.arrayBuffer()));
      stamp.value = I.fileStamp(selected.name);
      stamp.readOnly = !!stamp.value;
    } catch {
      message.textContent = "無法解析檔案。請選擇財政部原始 UTF-8 明細 CSV，檢查欄名與引號。未寫入帳本。";
      return;
    }
    const result = await ledgerRows("transactions");
    if (result.error || user !== state.user?.id) {
      message.textContent = "無法讀取帳本，未寫入資料。";
      return;
    }
    ledger = result.data;
    message.textContent = "";
    syncImportPaymentControls();
    plan();
  }));
  stamp.addEventListener("change", plan);
  month.addEventListener("change", renderStats);
  importMethod?.addEventListener("change", syncImportPaymentControls);
  rows.addEventListener("change", ({ target }) => {
    const el = target.closest("[data-entry]");
    if (!el) return;
    const n = el.dataset.entry, e = entries[n];
    if (target.hasAttribute("data-choice")) {
      e.choice = target.value;
      el.querySelector("[data-note]").textContent = e.matches.find(t => t.id === e.choice)?.title || e.title;
    }
    if (target.hasAttribute("data-change")) e.confirmed = target.checked;
    if (target.hasAttribute("data-net")) {
      e.amount = e.inv.amount = target.value && target.validity.valid ? Number(target.value) : null;
      e.choice = "";
      e.confirmed = false;
      if (!e.row) {
        e.matches = I.candidates(e.inv, ledger);
        e.plan = state.installmentPlans.find(p => Number(p.total_amount) === e.amount);
      }
      el.outerHTML = card(e, n).replace("<details ", "<details open ");
    }
    updateSummary();
  });

  stats.addEventListener("click", (event) => {
    if (event.target.matches("[data-batch-tx]")) {
      event.stopPropagation();
      return;
    }
    if (event.target.matches("[data-batch-select-all]")) {
      stats.querySelectorAll("[data-batch-tx]").forEach(box => { box.checked = true; });
      updateBatchButton();
      return;
    }
    if (event.target.matches("[data-batch-clear-all]")) {
      stats.querySelectorAll("[data-batch-tx]").forEach(box => { box.checked = false; });
      updateBatchButton();
      return;
    }
    if (event.target.matches("[data-batch-auto-sub]")) {
      run(async user => {
        if (user !== state.user?.id || !applyInvoicePayment || !window.LeftBudget?.matchSubscriptionsToUnknownTransactions) return;
        const { invoices } = I.monthly(state.accountBalanceTransactions, month.value || currentMonth());
        const unknownInvoices = invoices.filter(t => t.payment_method === "unknown" && Number(t.amount) > 0);
        const subMatches = window.LeftBudget.matchSubscriptionsToUnknownTransactions(
          state.subscriptions, unknownInvoices, state.accountBalanceTransactions
        );
        if (!subMatches.length) return;
        message.textContent = `正在依固定扣款套用 ${subMatches.length} 筆付款方式…`;
        for (const match of subMatches) {
          await applyInvoicePayment([match.transaction], match.payment);
        }
        await refresh();
        message.textContent = `已依固定扣款自動指定 ${subMatches.length} 筆發票的付款方式。`;
      });
      return;
    }
    if (!event.target.matches("[data-batch-apply]")) return;
    run(async user => {
      if (user !== state.user?.id || !applyInvoicePayment) return;
      const method = stats.querySelector("[data-batch-method]")?.value;
      const cardId = stats.querySelector("[data-batch-card]")?.value || null;
      const accountId = stats.querySelector("[data-batch-account]")?.value || null;
      if (method === "credit_card" && !cardId) {
        message.textContent = "請先到「信用卡與帳單」建立信用卡，才能指定為信用卡付款。";
        return;
      }
      if (method === "account" && !accountId) {
        message.textContent = "請先到「帳戶」建立帳戶，或改選「現金」。";
        return;
      }
      const ids = new Set([...stats.querySelectorAll("[data-batch-tx]:checked")].map(el => el.dataset.batchTx));
      const targets = state.accountBalanceTransactions.filter(t => ids.has(t.id));
      if (!targets.length) return;
      message.textContent = `正在批次指定 ${targets.length} 筆付款方式…`;
      await applyInvoicePayment(targets, { method, cardId, accountId });
      await refresh();
      message.textContent = `已批次更新 ${targets.length} 筆發票的付款方式。`;
    });
  });

  stats.addEventListener("change", ({ target }) => {
    if (target.matches("[data-batch-method]")) {
      const mode = target.value;
      const cardWrap = stats.querySelector("[data-batch-card-wrap]");
      const accWrap = stats.querySelector("[data-batch-account-wrap]");
      if (cardWrap) cardWrap.hidden = mode !== "credit_card";
      if (accWrap) accWrap.hidden = mode !== "account";
    }
    if (target.matches("[data-batch-tx]")) updateBatchButton();
  });

  confirm.addEventListener("click", () => run(async user => {
    if (user !== state.user?.id || confirm.disabled) return;
    const method = importMethod?.value || "unknown";
    const cardId = importCardSelect?.value || null;
    const accountId = importAccountSelect?.value || null;
    if (method === "credit_card" && !cardId) {
      message.textContent = "請先建立信用卡，或將預設付款方式改為「保持付款方式未知」。";
      return;
    }
    if (method === "account" && !accountId) {
      message.textContent = "請先建立帳戶，或將預設付款方式改為「現金」。";
      return;
    }
    const ops = entries.map(I.operation).filter(Boolean);
    const insertedKeys = new Set(ops.filter(o => o.action === "insert" && o.invoice.amount > 0).map(o => o.invoice.key));
    const existing = entries.filter(e => e.type === "existing").length;
    const skipped = entries.length - existing - ops.filter(o => o.action !== "touch").length;
    const report = { from: parsed.from, to: parsed.to, existing, skipped };
    message.textContent = "正在匯入…";
    const { data, error } = await client.rpc("import_invoices", { p_operations: ops, p_report: report });
    if (error || !data?.at) {
      message.textContent = "匯入未完成。請確認已套用資料庫更新，重新選檔比對後再試。";
      return;
    }
    let paymentNote = "";
    if (insertedKeys.size && applyInvoicePayment) {
      const latest = await ledgerRows("transactions");
      if (!latest.error && latest.data) {
        const targets = latest.data.filter(t => t.invoice_data && insertedKeys.has(t.invoice_data.key) && t.payment_method === "unknown");
        if (method !== "unknown" && targets.length) {
          message.textContent = "正在套用預設付款方式…";
          await applyInvoicePayment(targets, { method, cardId, accountId });
          paymentNote = `，已套用付款方式 ${targets.length} 筆`;
        } else if (method === "unknown" && targets.length && window.LeftBudget?.matchSubscriptionsToUnknownTransactions) {
          const subMatches = window.LeftBudget.matchSubscriptionsToUnknownTransactions(
            state.subscriptions, targets, latest.data
          );
          if (subMatches.length) {
            message.textContent = "正在依固定扣款自動指定付款方式…";
            for (const match of subMatches) {
              await applyInvoicePayment([match.transaction], match.payment);
            }
            paymentNote = `，已依固定扣款自動指定 ${subMatches.length} 筆`;
          }
        }
      }
    }
    month.value = parsed.to.slice(0, 7);
    reset();
    try {
      await refresh();
      message.textContent = "比對完成 · " + outcome(data) + paymentNote + (skipped ? "。略過項目可重新選檔處理。" : "");
    } catch {
      message.textContent = "資料庫已寫入，但畫面更新失敗，請重新整理。";
    }
  }));

  function showMonth() {
    month.value = currentMonth();
    renderStats();
  }
  return { render, showMonth };
};
