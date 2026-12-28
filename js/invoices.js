(function (root) {
  "use strict";
  const fields = "載具自訂名稱 發票日期 發票號碼 發票金額 發票狀態 折讓 賣方統一編號 賣方名稱 賣方地址 買方統編 消費明細_數量 消費明細_單價 消費明細_金額 消費明細_品名".split(" ");
  const categories = ["餐飲", "交通", "日用品", "醫療", "通訊", "娛樂", "服飾", "教育", "居家", "其他"];
  const clean = s => String(s ?? "").normalize("NFKC").trim();
  const id = s => clean(s).replace(/[\s-]/g, "").toUpperCase();
  const sum = items => items.reduce((n, i) => n + i.amount, 0);

  function dateOf(value) {
    const m = clean(value).match(/^(\d{4})[-/]?(\d\d)[-/]?(\d\d)$/);
    if (!m) return "";
    const date = m.slice(1).join("-");
    const time = Date.parse(date);
    return Number.isFinite(time) && new Date(time).toISOString().startsWith(date) ? date : "";
  }

  function fileStamp(name) {
    const m = name.match(/(?:^|_)(\d{8})([01]\d|2[0-3])([0-5]\d)([0-5]\d)(?: \(\d+\))?\.csv$/i);
    return m && dateOf(m[1]) ? dateOf(m[1]) + "T" + m.slice(2).join(":") : "";
  }

  function numeric(s) {
    const text = clean(s);
    if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) return null;
    const n = Number(text.replace(/,/g, ""));
    return Math.abs(n) < 1e12 ? n : null;
  }

  // Quoted fields may contain commas, CRLF or doubled quotes. Never guess where
  // an unterminated field ends, as that could post part of an invoice.
  function records(text) {
    const rows = [];
    let row = [], field = "", quoted = false, closed = false;
    for (let i = 0; i <= text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { field += ch; i++; }
        else if (ch === '"') { quoted = false; closed = true; }
        else if (ch === undefined) throw Error("引號未結束");
        else field += ch;
      } else if (ch === "," || ch === "\n" || ch === "\r" || ch === undefined) {
        row.push(field.trim());
        field = "";
        closed = false;
        if (ch !== ",") {
          if (row.some(Boolean)) rows.push(row);
          row = [];
          if (ch === "\r" && text[i + 1] === "\n") i++;
        }
      } else if (ch === '"' && !field.trim() && !closed) {
        quoted = true;
        field = "";
      } else if (closed && !/\s/.test(ch) || ch === '"') throw Error("欄位格式錯誤");
      else field += ch;
    }
    return rows;
  }

  function suggest(name, seller) {
    const rules = [
      [/便當|飯糰|咖啡|鮮奶|奶茶|紅茶|麵包|蛋糕|三明治|漢堡|拉麵|礦泉水|豆漿|雞排|餅乾|午餐|晚餐|早餐|炒飯|水餃|牛肉麵|果汁|餐費/, "餐飲"],
      [/停車費|汽油|柴油|車票|車資|通行費|計程車/, "交通"],
      [/衛生紙|牙膏|洗衣精|洗髮|沐浴|垃圾袋|洗碗精|牙刷/, "日用品"],
      [/診療費|掛號費|藥品|藥費/, "醫療"],
      [/電信費|通話費|網路費|行動月租/, "通訊"],
      [/電影票|遊戲點數/, "娛樂"],
      [/教科書|學費/, "教育"]
    ];
    const hits = rules.filter(([re]) => re.test(name));
    if (hits.length) return hits.length === 1 ? hits[0][1] : "";
    if (/餐廳|餐飲|早餐店|小吃店|麥當勞|便當店|飲料店/.test(seller)) return "餐飲";
    if (/停車場|台灣高速鐵路|計程車/.test(seller)) return "交通";
    return "";
  }

  function parse(text) {
    const rows = records(text.replace(/^\uFEFF/, ""));
    const start = rows.findIndex(row => fields.every(k => row.includes(k)));
    if (start < 0 || rows[start].length !== fields.length) throw Error("欄位不符");
    const indices = fields.map(k => rows[start].indexOf(k));
    const groups = new Map(), issues = [], dates = [], conflicts = new Set();
    const identities = new Map(), incomplete = [];
    for (const [index, row] of rows.entries()) {
      if (index <= start || row.every((v, i) => v === rows[start][i])) continue;
      const first = row.find(Boolean);
      const summary = /^(?:總計|合計|小計|總共)(?:$|[\s:：\d])/.test(first);
      const footer = row.length === 1 && /^(捐贈或作廢之|注意[:：]?本功能|※|說明[:：])/.test(first);
      if (footer || (summary && !dateOf(row[indices[1]]))) continue;
      const [, d, no, value, rawStatus, rawAllowance, tax, seller, , , qty, price, detail, name] = indices.map(i => row[i] || "");
      const number = id(no), date = dateOf(d), sellerId = id(tax);
      const key = [number, date, sellerId].join("|");
      const amount = numeric(detail), billed = numeric(value);
      if (date) dates.push(date);
      if (row.length !== fields.length || ![d, no, tax, value, detail, name].some(Boolean)) {
        issues.push({ type: "invalid", reason: "第 " + (index + 1) + " 列格式不符", amount: amount ?? billed });
        if (number) conflicts.add(number);
        if (date || sellerId) incomplete.push({ date, sellerId, number });
        continue;
      }
      if (!/^[A-Z]{2}\d{8}$/.test(number) || !date || !/^\d{8}$/.test(sellerId)) {
        issues.push({ type: "pending", reason: "第 " + (index + 1) + " 列缺少完整發票號碼、日期或賣方統編", amount: amount ?? billed });
        if (number) conflicts.add(number);
        incomplete.push({ date, sellerId, number });
        continue;
      }
      if (identities.has(number) && identities.get(number) !== key) conflicts.add(number);
      identities.set(number, key);
      const status = clean(rawStatus), allowance = clean(rawAllowance);
      if (!groups.has(key)) groups.set(key, { key, number, date, sellerId, seller, status, allowance, items: [], billed: [] });
      const g = groups.get(key);
      if (g.seller !== seller || g.status !== status || g.allowance !== allowance) conflicts.add(number);
      if (detail && amount === null || value && billed === null || qty && numeric(qty) === null || price && numeric(price) === null) g.invalid = true;
      g.billed.push(billed);
      g.items.push({ name, quantity: numeric(qty), price: numeric(price), amount });
    }

    const invoices = [];
    for (const g of groups.values()) {
      const { billed, invalid, ...doc } = g;
      const { items, status, allowance, number } = doc;
      const voided = /^(?:已作廢|作廢(?:已確認)?|取消已確認)$/.test(status);
      const issued = /^(?:開立已確認|開立|正常|已開立)$/.test(status);
      const flag = /^(是|Y|有)$/i.test(allowance);
      const reduction = numeric(allowance);
      const discount = flag ? null : /^(否|N|無)$/i.test(allowance) ? 0 : reduction === null ? undefined : Math.abs(reduction);
      // The official export repeats LINE values in both money columns.
      // Also accept an unambiguous whole-invoice amount with matching detail.
      if (items.length === 1 && items[0].amount === null) items[0].amount = billed[0];
      const total = items.some(i => i.amount === null) ? null : sum(items);
      const lineValues = billed.every((n, i) => n === null || n === items[i].amount);
      const headerValues = billed.every(n => n === null || n === total);
      const amount = voided ? 0 : total === null || discount == null ? null : total - discount;
      let reason = "";
      if (conflicts.has(number)) reason = "同號發票的識別資料或狀態有衝突";
      else if (incomplete.some(i => (!i.date || i.date === g.date) && (!i.sellerId || i.sellerId === g.sellerId)
        && (!i.number || number.startsWith(i.number.replace(/[*＊X]+$/, ""))))) reason = "可能另有缺漏識別資料的明細";
      else if (!voided && !issued) reason = "發票狀態不明";
      else if (!voided && discount === undefined) reason = "折讓欄位不明";
      else if (!voided && (total === null || !Number.isSafeInteger(total) || total < 0 || total >= 1e12 ||
        !lineValues && !headerValues || amount !== null && (!Number.isInteger(amount) || amount < 0))) reason = "明細與發票金額無法核對";
      if (invalid || reason) {
        issues.push({ type: invalid ? "invalid" : "pending", reason: number + " · " + (reason || "數字格式錯誤"), amount: invalid ? null : amount });
        continue;
      }
      invoices.push({ ...doc, voided, total, amount });
    }
    dates.sort();
    return { invoices, issues, from: dates[0], to: dates.at(-1) };
  }

  // Allocate discounts and allowances proportionally using largest remainders.
  // The same calculation can apportion only the user's share of an advance.
  function split(items, amount) {
    const positive = items.filter(i => i.amount > 0);
    const base = sum(positive);
    if (!base || !amount) return {};
    const parts = positive.map(i => {
      const exact = amount * i.amount / base;
      return { category: i.category || "未分類", value: Math.floor(exact), fraction: exact % 1 };
    }).sort((a, b) => b.fraction - a.fraction);
    const left = amount - parts.reduce((s, p) => s + p.value, 0);
    const totals = {};
    parts.forEach((p, i) => {
      totals[p.category] = (totals[p.category] || 0) + p.value + Number(i < left);
    });
    return totals;
  }

  function monthly(rows, month) {
    const purchases = rows.filter(t => t.date?.startsWith(month) && t.kind !== "opening_card_bill");
    const invoices = purchases.filter(t => t.invoice_data);
    const totals = {};
    let total = 0, unknown = 0;
    for (const t of purchases) {
      total += Number(t.amount);
      if (t.payment_method === "unknown") unknown += Number(t.amount);
      const parts = t.invoice_data ? split(t.invoice_data.items, Number(t.amount)) : {};
      if (!Object.keys(parts).length && Number(t.amount)) parts[t.invoice_data ? "未分類" : "其他記帳"] = Number(t.amount);
      for (const [category, amount] of Object.entries(parts)) totals[category] = (totals[category] || 0) + amount;
    }
    return { invoices, totals, total, unknown };
  }

  // Keep the original signed lines in items. Only product names go into the
  // ledger note, so a reduction never looks like a separate purchase.
  function note(doc) {
    return doc.items.filter(i => i.amount != null && i.amount >= 0 && i.name)
      .map(i => i.name.replace(/[\r\n]+/g, " ") + (i.quantity > 1 ? " × " + i.quantity : ""))
      .join("、") || doc.seller || "電子發票";
  }

  function source(doc) {
    const lines = doc.items.map(i => JSON.stringify([i.name, i.quantity, i.price, i.amount])).sort();
    return JSON.stringify([doc.key, doc.seller, doc.status, doc.allowance, lines]);
  }

  function candidates(doc, rows) {
    const merchant = id(doc.seller).replace(/股份有限公司|有限公司/g, "");
    return rows.filter(r => {
      if (r.invoice_data || !["expense", "advance", "installment"].includes(r.kind)) return false;
      if (Number(r.gross_amount ?? r.amount) !== doc.amount) return false;
      const days = Math.abs(Date.parse(doc.date) - Date.parse(r.date)) / 86400000;
      const title = id(r.title);
      return days === 0 || days <= 3 && merchant.length >= 2 && title.length >= 2 &&
        (merchant.includes(title) || title.includes(merchant));
    });
  }

  function preview(parsed, rows, stamp, plans = []) {
    const known = new Map(), numbers = new Set(), learned = new Map();
    const productKey = (doc, item) => JSON.stringify([doc.sellerId, clean(item.name)]);
    for (const r of rows) {
      const doc = r.invoice_data;
      if (!doc) continue;
      known.set(doc.key, r);
      numbers.add(doc.number);
      if (doc.voided) continue;
      for (const item of doc.items) {
        if (!item.name || !item.manual || !item.category) continue;
        const key = productKey(doc, item);
        if (!learned.has(key)) learned.set(key, new Set());
        learned.get(key).add(item.category);
      }
    }
    const result = parsed.issues.slice();
    for (const doc of parsed.invoices) {
      const row = known.get(doc.key), old = row?.invoice_data;
      const same = old && old.key === doc.key && source(old) === source(doc);
      const newer = stamp && stamp > (old?.stamp || "");
      const inv = { ...doc, stamp, note: note(doc) };
      const keepNote = old && (old.linked || row.title !== old.note || row.kind !== "expense" ||
        Number(row.gross_amount) !== old.amount);
      const entry = { inv, row, title: keepNote ? row.title : inv.note, amount: doc.amount, matches: [], choice: "", type: "new" };
      result.push(entry);
      if (!row && numbers.has(doc.number)) {
        Object.assign(entry, { type: "pending", reason: "與既有發票日期或統編衝突" });
        continue;
      }
      if (same) {
        Object.assign(entry, { type: "existing", inv: old, title: row.title, amount: old.amount, watermark: newer ? stamp : "" });
        continue;
      }
      if (old && (!newer || !old.stamp || old.voided && !doc.voided)) {
        Object.assign(entry, { type: "pending", reason: "時間較舊、無法確認先後，或原發票已作廢，保留原紀錄" });
        continue;
      }
      // Match repeated lines by occurrence, preferring exact matches.
      const prior = old?.items.slice() || [];
      const previous = doc.items.map(i => {
        const n = prior.findIndex(j => i.name === j.name && i.amount === j.amount && i.quantity === j.quantity && i.price === j.price);
        return n < 0 ? null : prior.splice(n, 1)[0];
      });
      inv.items = doc.items.map((i, index) => {
        const n = prior.findIndex(j => j.name === i.name);
        const saved = previous[index] || (n >= 0 && prior.splice(n, 1)[0]);
        const past = learned.get(productKey(doc, i));
        const suggestion = past?.size === 1 ? [...past][0] : past ? "" : suggest(i.name, doc.seller);
        const category = saved ? saved.category : i.amount > 0 ? suggestion : "";
        return { ...i, category, manual: !!saved?.manual };
      });
      if (old) entry.type = "changed";
      else {
        entry.matches = candidates(inv, rows);
        entry.plan = plans.find(p => Number(p.total_amount) === inv.amount);
      }
      entry.needsNet = doc.amount === null;
      if (!old && (entry.needsNet || !stamp || entry.matches.length || entry.plan)) entry.type = "pending";
    }
    return result;
  }

  function needsCategory(inv) {
    return inv.amount !== 0 && inv.items.some(i => i.amount > 0 && !i.category);
  }

  function operation(entry) {
    const { type, inv, row, choice, matches, watermark } = entry;
    if (entry.reason || choice === "skip") return null;
    if (type === "existing" && !watermark) return null;
    if (type !== "existing" && (!inv.stamp || inv.amount === null)) return null;
    if (type === "changed" && !entry.confirmed) return null;
    let action = type === "changed" ? "update" : type === "existing" ? "touch" : "insert";
    let target = row;
    if ((matches.length || entry.plan) && choice !== "new") {
      target = matches.find(r => r.id === choice);
      if (!target) return null;
      action = "link";
    }
    return { action, id: target?.id, expected: target?.updated_at, invoice: {
      ...inv, stamp: watermark || inv.stamp, linked: action === "link" || !!row?.invoice_data?.linked
    } };
  }

  const api = { fields, categories, parse, preview, operation, split, monthly, candidates, needsCategory, fileStamp };
  if (typeof module !== "undefined") module.exports = api;
  else root.LeftInvoices = api;
})(globalThis);
