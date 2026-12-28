const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const I = require("../js/invoices");
let PGlite;
try { ({ PGlite } = require("@electric-sql/pglite")); }
catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }

test("invoice migration, access, replay, manual links and rollback", { skip: !PGlite }, async () => {
  const db = new PGlite();
  try {
    await db.exec("create role authenticated; create role service_role; create role anon; create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql as $$select current_setting('test.uid')::uuid$$; grant usage on schema auth to authenticated;");
    const full = fs.readFileSync("schema.sql", "utf8").replace("create extension if not exists pgcrypto;", "");
    const migration = fs.readFileSync("supabase/migrations/20261228053004_invoice_import.sql", "utf8").trim();
    const rounding = fs.readFileSync("supabase/migrations/20261228082500_invoice_rounding.sql", "utf8").trim();
    assert.ok(full.trim().endsWith(rounding.replace(/^--.*\r?\n/, "").trim()));
    await db.exec(full.split("-- Electronic invoices")[0]);
    const u = "11111111-1111-1111-1111-111111111111", other = "22222222-2222-2222-2222-222222222222";
    await db.exec("insert into auth.users values ('" + u + "'),('" + other + "'); insert into public.user_settings(user_id) select id from auth.users; insert into public.budget_cycles(id,user_id,start_date,expected_pay_date,salary_income) select id,id,'2026-01-01','2026-12-31',1000 from auth.users; insert into public.transactions(user_id,cycle_id,kind,title,date,amount,gross_amount) values ('" + u + "','" + u + "','expense','保留手寫備註','2026-02-08',300,300)");
    await db.exec(migration);
    await db.exec(rounding);
    await db.exec(rounding);
    await db.exec("set role authenticated; set test.uid = '" + u + "'");
    const read = async () => (await db.query("select *,updated_at::text as updated_at from public.transactions order by amount")).rows;
    const write = async ops => (await db.query("select public.import_invoices($1::jsonb,'{}') as report", [JSON.stringify(ops)])).rows[0].report;
    const make = (n, amount, status = "開立已確認") =>
      ["","20260208","AB0000000" + n,amount,status,"否","00000001","測試店","","",1,amount,amount,"便當"].join(",");
    const plan = (records, rows, day = 1) => I.preview(I.parse([I.fields, ...records].join("\n")), rows, "2026-03-0" + day + "T12:00:00");
    const file = [make(1,100),make(2,145).replace("便當","商品甲"),
      make(2,65).replace("便當","商品乙"),make(2,-10).replace("便當","折價")];
    const first = plan(file, await read()).map(I.operation);
    assert.equal((await write(first)).added, 2);
    assert.equal((await read())[0].payment_method, "unknown");
    assert.equal((await read())[1].title, "商品甲、商品乙");
    assert.equal(+(await read())[1].amount, 200);
    assert.equal((await write(plan(file,await read()).map(I.operation).filter(Boolean))).added, 0);
    await assert.rejects(write(first));
    const overlap = plan([file[0], make(3,300),make(4,400)],await read(),2);
    overlap[1].choice = overlap[1].matches[0].id;
    const report = await write(overlap.map(I.operation));
    assert.equal(report.added, 1);
    assert.equal(report.linked, 1);
    const saved = await read();
    assert.equal(saved.length, 4);
    assert.equal(saved[2].title, "保留手寫備註");
    assert.equal(saved[2].payment_method, "cash");
    const update = plan([make(1,100,"作廢已確認")],saved,3)[0];
    update.confirmed = true;
    const op = I.operation(update);
    assert.equal((await write([op])).changed, 1);
    const stale = {...op, expected:(await read())[0].updated_at, invoice:first[0].invoice};
    const insert = I.operation(plan([make(5,500)],[],4)[0]);
    await assert.rejects(write([insert, stale]));
    const final = await read();
    assert.equal(final.length,4);
    assert.equal(+final[0].amount,0);
    const edited = final[1];
    await db.query("update public.transactions set title='自訂備註' where id=$1",[edited.id]);
    const edit = plan([make(2,190)],await read(),4)[0];
    assert.equal(edit.title,"自訂備註");
    edit.confirmed = true;
    await write([I.operation(edit)]);
    assert.equal((await read())[1].title,"自訂備註");
    // A subsequent card selection creates an estimate. Corrections can
    // change that estimate, never the separate, settled bank statement.
    const tx = saved[2].id;
    await db.exec("insert into public.credit_cards (id,user_id,name,closing_day,payment_day) values ('" + u + "','" + u + "','測試卡',10,22)");
    await db.query("update public.transactions set payment_method='credit_card', credit_card_id=$1 where id=$2",[u,tx]);
    await db.query("insert into public.credit_card_charges (user_id, cycle_id, card_id,transaction_id,source_type,title,charge_date,amount,status) values ($1,$1,$1,$2,'general','測試','2026-02-08',300,'pending'),($1,$1,$1,null,'opening_bill','測試帳單','2026-02-10',300,'paid')",[u,tx]);
    const charges = async () => (await db.query("select amount::int from public.credit_card_charges order by amount")).rows.map(c => c.amount);
    const corrected = make(3,300).replace(",否,",",50,");
    const revision = plan([corrected],await read(),5)[0];
    revision.confirmed = true;
    assert.equal((await write([I.operation(revision)])).changed,1);
    assert.deepEqual(await charges(),[250,300]);
    assert.equal((await read()).find(t=>t.id===tx).title,"保留手寫備註");
    const cancel = plan([make(3,300,"作廢")],await read(),6)[0];
    cancel.confirmed = true;
    await write([I.operation(cancel)]);
    assert.deepEqual(await charges(),[300]);
    assert.equal(+(await read()).find(t=>t.id===tx).amount,0);
    await db.exec("set test.uid = '" + other + "'");
    assert.equal((await read()).length,0);
    await assert.rejects(write([op]));
    assert.equal((await write(first)).added,2);
    await db.exec("set role anon");
    await assert.rejects(write([]));
  } finally { await db.close(); }
});
