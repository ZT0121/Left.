const { test } = require("node:test");
const assert = require("node:assert/strict");
const I = require("../js/invoices");
const B = require("../js/budget");

const stamp = "2026-05-04T16:30:12";
const line = (amount = 120, name = "便當", overrides = {}) => Object.assign(
  ["測試載具","20260408","AB00000001",amount,"開立已確認","否","00123456","測試商行","","",1,amount,amount,name],
  overrides
).join(",");
const parse = (...rows) => I.parse(["\uFEFF" + I.fields, ...rows].join("\r\n"));
const plan = (...rows) => I.preview(parse(...rows), [], stamp);

test("BOM, multiline quotes, duplicated goods, discount and footer", () => {
  const food = line(100, '"便當, ""大""\n份"');
  const p = parse(food, "", line(75,"牙膏"), food, line(-12,"折扣",{10:-1,11:12}),
    "合計,263", "捐贈或作廢之發票說明", "注意：本功能所下載之資料");
  assert.equal(p.issues.length,0);
  const [e] = I.preview(p,[],stamp);
  assert.equal(e.inv.items.length,4);
  assert.equal(e.amount,263);
  assert.equal(e.inv.items[0].name,'便當, "大"\n份');
  assert.deepEqual(I.split(e.inv.items,263),{餐飲:191,日用品:72});
  assert.equal(e.type,"new");
  assert.throws(()=>parse(',"broken'));
  assert.throws(()=>I.parse("abc,def"));
  assert.equal(I.fileStamp("demo_20260504163012 (1).csv"),stamp);
  assert.equal(I.fileStamp("demo_20260231163012.csv"),"");
});
test("identity normalization, missing components, invalid dates, conflicting rows", () => {
  const [e] = plan(line(70,"便當",{1:"2026/04/08",2:"ａｂ-00000001"}),line(80));
  assert.equal(e.inv.key,"AB00000001|2026-04-08|00123456");
  assert.equal(e.amount,150);
  for (const fields of [{1:"20260230"},{2:"AB0000000*"},{6:""},{1:""},{2:""}]) {
    const [missing] = plan(line(10,"餐費",fields));
    assert.equal(missing.type,"pending");
    assert.equal(I.operation(missing),null);
  }
  for (const fields of [{1:"20260409"},{6:"11111111"},{4:"作廢"},{7:"別家"}]) {
    assert.ok(plan(line(),line(100,"便當",fields)).every(r => r.type === "pending"));
  }
  assert.equal(plan("broken")[0].type,"invalid");
  assert.equal(plan(line(10,"便當",{12:"?"}))[0].type,"invalid");
  assert.equal(plan(line(10,"便當",{12:11}))[0].type,"pending");
  assert.equal(plan(line(10,"便當",{12:"",3:""}))[0].type,"pending");
  assert.equal(plan(line(10,"便當",{3:60}),line(50,"牙膏",{3:60}))[0].amount,60);
});
test("allowances and suspicious status require review, unknown categories do not", () => {
  const [flag] = plan(line(100,"餐費",{5:"是"}));
  assert.equal(I.operation(flag),null);
  const [allowance] = plan(line(100,"餐費",{5:15}),line(50,"牙膏",{5:15}));
  assert.equal(allowance.amount,135);
  assert.deepEqual(I.split(allowance.inv.items,135),{餐飲:90,日用品:45});
  assert.equal(plan(line(100,"餐費",{4:"待作廢"}))[0].type,"pending");
  assert.equal(plan(line(100,"餐費",{4:"作廢已確認"}))[0].amount,0);
  const [unclassified] = plan(line(55,"Z0"));
  assert.equal(unclassified.type,"new");
  assert.equal(I.operation(unclassified).action,"insert");
  assert.deepEqual(I.split(unclassified.inv.items,55),{未分類:55});
});
test("manual match is opt-in, including gross advance and nearby merchant, excluding bills", () => {
  const rows = ["advance","opening_card_bill","expense"].map((kind,i)=>({
    kind, id:String(i), date:i ? "2026-04-09":"2026-04-08", title:"測試商行",
    amount:kind==="advance"?40:120,gross_amount:120, payment_method:"credit_card"
  }));
  const [e] = I.preview(parse(line()),rows,stamp);
  assert.deepEqual(e.matches.map(m=>m.id),["0","2"]);
  assert.equal(I.operation(e),null);
  e.choice = "skip";
  assert.equal(I.operation(e),null);
  e.choice = "new";
  assert.equal(I.operation(e).action,"insert");
  e.choice = "0";
  const link = I.operation(e);
  assert.equal(link.action,"link");
  const tx = { ...rows[0], invoice_data:link.invoice };
  const monthly = I.monthly([tx,rows[1]],"2026-04");
  assert.equal(monthly.total,40);
  assert.deepEqual(monthly.totals,{餐飲:40});
});
test("preserve classifications across reordered, updated or older snapshots and retries", () => {
  const a = line(), b = line(50,"牙膏");
  const [e] = plan(a,b);
  e.inv.items[0].category = "其他";
  const saved = [{id:"one",updated_at:"v1",invoice_data:I.operation(e).invoice}];
  const [same] = I.preview(parse(b,a),saved,stamp);
  assert.equal(same.type,"existing");
  assert.equal(I.operation(same),null);
  const newer = "2026-05-05T00:00:00";
  assert.equal(I.operation(I.preview(parse(a,b),saved,newer)[0]).action,"touch");
  const changed = parse(b,line(110));
  const [update] = I.preview(changed,saved,newer);
  assert.equal(I.operation(update),null);
  update.confirmed = true;
  assert.equal(I.operation(update).invoice.items[1].category,"其他");
  for(const s of ["",stamp,"2026-05-01T12:00:00"]) assert.equal(I.operation(I.preview(changed,saved,s)[0]),null);
});
test("month and budget use actual purchases once, unknown payment leaves cash and card alone", () => {
  const [e] = plan(line());
  const cycle = {start_date:"2026-04-01",expected_pay_date:"2026-05-01",salary_income:1000};
  const invoice = {date:"2026-04-08",amount:120,kind:"expense",payment_method:"unknown",invoice_data:e.inv};
  const transactions = [invoice,{kind:"opening_card_bill",amount:120,date:"2026-04-10"}];
  const balance = B.calculateAccountBalances({accounts:[{id:"a",opening_balance:1000}],transactions});
  assert.equal(balance[0].balance,1000);
  const result = B.summarizeBudget({cycle,transactions,accountBalances:balance});
  assert.equal(result.spent,120);
  assert.equal(result.projected,880);
  assert.equal(result.cardDue,0);
  assert.equal(I.monthly(transactions,"2026-04").unknown,120);
  invoice.payment_method = "credit_card";
  assert.equal(B.summarizeBudget({cycle,transactions,cardCharges:[{amount:120,source_type:"opening_bill",status:"paid"}]}).spent,120);
  assert.equal(I.monthly(transactions,"2026-04").total,120);
});

test("partial identity cannot leave a truncated invoice and whole-plan matches require a choice", () => {
  const partial = plan(line(), line(75, "牙膏", {2:""}));
  assert.ok(partial.every(e=>!I.operation(e)));
  const [full] = I.preview(parse(line()), [], stamp, [{title:"測試分期",total_amount:120}]);
  assert.equal(full.type,"pending");
  assert.equal(I.operation(full),null);
  full.choice="new";
  assert.equal(I.operation(full).action,"insert");
});
test("one note and one net expense per invoice, even without any category", () => {
  const entries = plan(line(60,"商品甲",{10:2,11:30}),line(40,"商品乙"),line(40,"商品乙"),
    line(-15,"活動優惠"),line(0,"贈品"));
  assert.equal(entries.length,1);
  const [entry] = entries;
  assert.equal(entry.type,"new");
  const {invoice} = I.operation(entry);
  assert.equal(invoice.amount,125);
  assert.equal(invoice.note,"商品甲 × 2、商品乙、商品乙、贈品");
  assert.equal(entry.title,invoice.note);
  assert.equal(invoice.items.length,5);
  assert.equal(invoice.items[3].amount,-15);
  assert.equal(plan(line(35,""))[0].title,"測試商行");
  assert.equal(I.operation(plan(line(-30,"退費"))[0]),null);
});
test("only unambiguous user choices are proposed for the same seller and product", () => {
  const [first] = plan(line(80,"商品甲"));
  Object.assign(first.inv.items[0],{category:"交通",manual:true});
  const later = parse(line(80,"商品甲",{2:"AB00000002"}));
  const history = [{invoice_data:first.inv}];
  assert.equal(I.preview(later,history,stamp)[0].inv.items[0].category,"交通");
  const [second] = plan(line(80,"商品甲",{2:"AB00000003"}));
  Object.assign(second.inv.items[0],{category:"日用品",manual:true});
  history.push({invoice_data:second.inv});
  assert.equal(I.preview(later,history,stamp)[0].inv.items[0].category,"");
  assert.equal(I.preview(parse(line(80,"商品甲",{6:"11111111"})),history,stamp)[0].type,"pending");
  assert.equal(I.preview(parse(line(80,"商品甲",{2:"AB00000004",6:"11111111"})),history,stamp)[0].inv.items[0].category,"");
});
