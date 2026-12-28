const fs = require('fs');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = fs.readFileSync('js/app.js', 'utf8');
const names = ['dateForMonthDay', 'isSubscriptionDueInMonth', 'getSubscriptionCardEstimateRows', 'getCardClosingDate', 'getCardDueDate', 'getAutopayAccount', 'getPendingAutopay', 'renderCardCharges'];
const functions = names.map(name => {
  const start = source.indexOf(`  function ${name}(`);
  const end = source.indexOf('\n  function ', start + 1);
  return source.slice(start, end);
}).join('\n');
const list = { dataset: {}, innerHTML: '' };
const context = {
  state: { creditCards: [{id: 'taishin', closing_day: 5, payment_day: 22}], subscriptions: [{ id:'fixed', title:'固定扣款', amount:500, charge_day:10, payment_method:'credit_card', credit_card_id:'taishin' }] },
  currentMonth: () => '2026-09',
  formatDate: d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`,
  parseLocalDate: s => new Date(`${s}T00:00:00`), toNumber: Number,
  $: () => list, cardDisplayName: () => '台新', money: String, escapeHtml: String,
  isActualStatement: () => false,
  getCardStatementRows: () => [ {id:'sept', row_type:'actual', status:'pending', amount:500}, {id:'paid', row_type:'actual', status:'paid', amount:600}, {row_type:'estimate', amount:700} ]
};
vm.createContext(context); vm.runInContext(functions,context);
const estimates = context.getSubscriptionCardEstimateRows();
assert.deepEqual(Array.from(estimates, r=>r.due_date).sort(), ['2026-09-22','2026-10-22']);
context.state.subscriptions[0].is_active=false;
assert.equal(context.getSubscriptionCardEstimateRows().length,0);
context.state.subscriptions[0].is_active=true;
context.state.subscriptions[0].billing_cycle='yearly'; context.state.subscriptions[0].charge_month=8;
assert.deepEqual(Array.from(context.getSubscriptionCardEstimateRows(),r=>r.due_date),['2026-09-22']);
context.renderCardCharges();
assert.ok(list.innerHTML.includes('data-pay-card-charge="sept"'));
assert.ok(!list.innerHTML.includes('data-edit-card-charge="paid"'));
assert.ok(list.innerHTML.includes('待繳</span>'));
list.dataset.cardStatementTab='paid'; context.renderCardCharges();
assert.ok(list.innerHTML.includes('data-edit-card-charge="paid"'));
assert.ok(!list.innerHTML.includes('data-pay-card-charge='));
assert.ok(list.innerHTML.includes('已繳清</span>'));
list.dataset.cardStatementTab='estimate'; context.renderCardCharges();
assert.ok(list.innerHTML.includes('預估</span>'));
assert.ok(!list.innerHTML.includes('data-pay-card-charge='));
console.log('statement rendering and cross-month subscription checks passed');

// Each card stays on its first unentered statement, advancing only on an actual bill.
const groupStart = source.indexOf('  function getEstimatedStatementGroups()');
const groupEnd = source.indexOf('\n  function ', groupStart + 1);
vm.runInContext(source.slice(groupStart, groupEnd), context);
context.isActualStatement = r => r.source_type === 'opening_bill';
context.isEstimatedCardCharge = r => r.source_type === 'subscription';
context.cardStatementKey = r => `${r.card_id}:${r.charge_date.slice(0,7)}`;
context.getEffectiveCardChargeDueDate = r => r.due_date;
context.uniqueCardEstimateItems = r => r;
context.getUpcomingInstallmentEstimateRows = () => [];
context.getSubscriptionCardEstimateRows = () => [
  {card_id:'taishin', charge_date:'2026-09-05', due_date:'2026-09-22', source_type:'subscription',amount:500},
  {card_id:'taishin', charge_date:'2026-10-05', due_date:'2026-10-22', source_type:'subscription',amount:500},
  {card_id:'ctbc', charge_date:'2026-09-18', due_date:'2026-10-03', source_type:'subscription',amount:700},
  {card_id:'ctbc', charge_date:'2026-10-18', due_date:'2026-11-03', source_type:'subscription',amount:700}
];
context.state.cardCharges = [];
assert.deepEqual(Array.from(context.getEstimatedStatementGroups(),r=>r.due_date),['2026-09-22','2026-10-03']);
context.state.cardCharges = [{card_id:'taishin',charge_date:'2026-09-05',due_date:'2026-09-22',source_type:'opening_bill',status:'pending'}];
assert.deepEqual(Array.from(context.getEstimatedStatementGroups(),r=>r.due_date),['2026-10-03','2026-10-22']);
context.state.cardCharges[0].status='paid';
assert.deepEqual(Array.from(context.getEstimatedStatementGroups(),r=>r.due_date),['2026-10-03','2026-10-22']);
console.log('one upcoming estimate per card checks passed');

// A list container stores the active tab too; only tab buttons may trigger a rerender.
const listenerStart = source.indexOf('    $("cardChargeList").addEventListener("click", wrap(async (event) => {');
const listenerEnd = source.indexOf('\n    }));', listenerStart) + '\n    }));'.length;
let onCardClick;
let rerenders = 0;
const clickContext = {
  $: () => ({dataset:{cardStatementTab:'estimate'}, addEventListener: (_, handler) => {onCardClick=handler;}}),
  wrap: fn => fn,
  renderCardCharges: () => {rerenders++;}
};
vm.createContext(clickContext);
vm.runInContext(source.slice(listenerStart, listenerEnd), clickContext);
(async () => {
  await onCardClick({target:{closest: selector => selector === '[data-card-statement-tab]' ? {dataset:{cardStatementTab:'estimate'}} : null}});
  assert.equal(rerenders,0,'Clicking a summary must not redraw the list');
  await onCardClick({target:{closest: selector => selector.includes('data-card-statement-tab') ? {dataset:{cardStatementTab:'paid'}} : null}});
  assert.equal(rerenders,1,'Clicking a tab button must switch tabs');
  console.log('statement disclosure click regression checks passed');
})().catch(error => {console.error(error);process.exitCode=1;});

// Posting dates determine the statement; its actual due date can vary each month.
{
  const names = ['getInstallmentStatementSchedule', 'getCardClosingDate', 'getCardDueDate'];
  const code = names.map(name => {
    const start = source.indexOf(`  function ${name}(`);
    return source.slice(start, source.indexOf('\n  function ', start + 1));
  }).join('\n');
  const testContext = {
    window: {LeftBudget: require('../js/budget.js')},
    state: {creditCards:[{id:'dbs',closing_day:6,payment_day:24}],cardCharges:[
      {card_id:'dbs',source_type:'opening_bill',charge_date:'2026-04-06',due_date:'2026-04-24'},
      {card_id:'dbs',source_type:'opening_bill',charge_date:'2026-09-03',due_date:'2026-09-21'}
    ]},
    isActualStatement:r=>r.source_type==='opening_bill',getCardStatementDate:r=>r.charge_date,
    parseLocalDate:context.parseLocalDate,formatDate:context.formatDate
  };
  vm.createContext(testContext);vm.runInContext(code,testContext);
  const schedule=testContext.getInstallmentStatementSchedule({card_id:'dbs',first_due_date:'2026-04-02',total_amount:13000,installment_count:6});
  assert.equal(schedule[0].charge_date,'2026-04-02');
  assert.equal(schedule[0].due_date,'2026-04-24');
  assert.equal(schedule[5].charge_date,'2026-09-02');
  assert.equal(schedule[5].due_date,'2026-09-21');
  assert.equal(schedule[5].amount+497,2663);
  assert.equal(schedule.length,6);
  console.log('installment posting dates and variable bill deadlines passed');
}

// Actual statement cutoffs override the configured day for every estimate source.
{
  const names = ['getCardClosingDate', 'getCardDueDate', 'getCardStatementDate',
    'shouldDeriveStatementDate', 'cardStatementKey', 'getEstimateItemsForActual',
    'getEstimateFor', 'getEstimatedStatementGroups', 'getEffectiveCardChargeDueDate'];
  const code = names.map(name => {
    const start = source.indexOf(`  function ${name}(`);
    return source.slice(start, source.indexOf('\n  function ', start + 1));
  }).join('\n');
  const actual = {card_id:'cube',source_type:'opening_bill',charge_date:'2026-09-10',due_date:'2026-09-26'};
  const charges = ['general','advance','subscription','installment'].flatMap(source_type =>
    ['2026-08-13','2026-09-09','2026-09-10','2026-09-11','2026-09-12'].map(charge_date =>
      ({card_id:'cube',source_type,charge_date,due_date:'2026-09-26',amount:100})));
  const ctx = {
    state:{creditCards:[{id:'cube',closing_day:15,payment_day:26}],cardCharges:[actual,...charges]},
    parseLocalDate:context.parseLocalDate,formatDate:context.formatDate,toNumber:Number,
    isActualStatement:r=>r.source_type==='opening_bill',
    isEstimatedCardCharge:r=>r.source_type!=='opening_bill',
    uniqueCardEstimateItems:r=>r,
    getSubscriptionCardEstimateRows:()=>[], getUpcomingInstallmentEstimateRows:()=>[]
  };
  vm.createContext(ctx);vm.runInContext(code,ctx);
  assert.equal(ctx.getCardClosingDate('cube','2026-09-12'),'2026-10-15');
  assert.equal(ctx.getCardDueDate('cube','2026-09-12'),'2026-10-26');
  assert.equal(ctx.getEstimateItemsForActual(actual).length,8);
  assert.equal(ctx.getEstimateFor('cube','2026-09-26'),800);
  const groups = ctx.getEstimatedStatementGroups();
  assert.equal(groups.length,1);
  assert.equal(groups[0].due_date,'2026-10-26');
  assert.equal(groups[0].amount,800);
  // A later actual cutoff also includes purchases after the usual closing day.
  ctx.state.creditCards[0].closing_day=5;
  assert.equal(ctx.getCardClosingDate('cube','2026-09-09'),'2026-09-10');
  assert.equal(ctx.getCardDueDate('cube','2026-09-09'),'2026-09-26');
  ctx.state.cardCharges=[];
  ctx.state.creditCards[0].closing_day=10;
  assert.equal(ctx.getCardClosingDate('cube','2026-12-12'),'2027-01-10');
  assert.equal(ctx.getCardDueDate('cube','2026-12-12'),'2027-01-26');
  ctx.state.creditCards[0].closing_day=31;
  assert.equal(ctx.getCardClosingDate('cube','2026-02-28'),'2026-02-28');
  console.log('actual statement cutoff and next-period estimate regression checks passed');
}

vm.runInContext(functions, context);
context.currentMonth = () => '2026-09';
context.state.creditCards = [{id:'taishin', closing_day:5, payment_day:22}];
context.state.subscriptions = [{id:'fixed', amount:500, charge_day:10, payment_method:'credit_card', credit_card_id:'taishin'}];
context.state.subscriptions[0].billing_cycle = 'quarterly';
context.state.subscriptions[0].charge_month = 11;
assert.deepEqual(Array.from(context.getSubscriptionCardEstimateRows(), r => r.due_date), ['2026-09-22']);
assert.equal(context.isSubscriptionDueInMonth(context.state.subscriptions[0], '2027-02'), true);
assert.equal(context.isSubscriptionDueInMonth(context.state.subscriptions[0], '2027-03'), false);
context.state.subscriptions[0].is_active = false;
assert.equal(context.getSubscriptionCardEstimateRows().length, 0);

// An expired salary cycle must not make August/September installments future again.
{
  const start = source.indexOf('  function renderInstallments()');
  const end = source.indexOf('\n  function ', start + 1);
  const plan = {id:'phone',title:'門號預繳',card_id:'dbs',total_amount:13000,installment_count:6,first_due_date:'2026-04-02'};
  const output = {innerHTML:''};
  const c = {
    state:{creditCards:[],installmentPlans:[plan],cardCharges:[],cycle:{expected_pay_date:'2026-07-31'}},
    $:()=>output, today:()=> '2026-09-17', toNumber:Number, money:String, escapeHtml:String, cardDisplayName:()=> '星展',
    getInstallmentStatementSchedule:p=>require('../js/budget.js').createInstallmentSchedule(p).map(item=>({...item,due_date:item.due_date.slice(0,8)+'25'}))
  };
  c.getCardClosingDate = (_, date) => date;
  c.getCardStatementDate = row => row.charge_date;
  c.isActualStatement = row => row.source_type === 'opening_bill';
  const helperStart = source.indexOf('  function getInstallmentPaymentState(');
  vm.createContext(c);vm.runInContext(source.slice(helperStart,start) + source.slice(start,end),c);c.renderInstallments();
  assert.ok(output.innerHTML.includes('第 6/6 期（最後一期）'));
  assert.ok(output.innerHTML.includes('本期分期 2166'));
  assert.ok(output.innerHTML.includes('後續未入帳（0 期）</span>0'));
  assert.ok(!output.innerHTML.includes('4332'));
  c.today=()=> '2026-08-17';c.renderInstallments();
  assert.ok(output.innerHTML.includes('後續未入帳（1 期）</span>2166'));
  console.log('installment progress ignores stale salary-cycle dates');
  c.today=()=> '2026-09-17';
  const schedule=c.getInstallmentStatementSchedule(plan);
  assert.equal(c.getInstallmentPaymentState(plan,schedule).label,'最後一期待繳');
  c.state.cardCharges=schedule.map(item=>({source_type:'opening_bill',card_id:'dbs',charge_date:item.charge_date,status:'paid'}));
  c.state.cardCharges[5].status='pending';
  assert.equal(c.getInstallmentPaymentState(plan,schedule).label,'最後一期待繳');
  c.state.cardCharges[5].status='paid';
  assert.equal(c.getInstallmentPaymentState(plan,schedule).settled,true);
  c.renderInstallments();
  assert.ok(output.innerHTML.includes('已結清分期（1 筆）'));
  assert.ok(!output.innerHTML.includes('<details class="panel-disclosure" open'));
  c.state.cardCharges.shift();
  assert.equal(c.getInstallmentPaymentState(plan,schedule).settled,true);
  c.state.cardCharges=[];
  c.today=()=> '2026-12-28';
  assert.equal(c.getInstallmentPaymentState(plan,schedule).settled,true);
  console.log('settled installments allow missing earlier history and matured plans');
}

// Credit-card subscription estimates deduplicate 1-to-1 against recorded charges in the same statement month.
{
  const subCtx = {
    state: {
      creditCards: [{ id: 'cathay', closing_day: 10, payment_day: 26 }],
      subscriptions: [
        { id: 's1', title: 'Netflix', amount: 390, charge_day: 15, payment_method: 'credit_card', credit_card_id: 'cathay', is_active: true },
        { id: 's2', title: 'Other 390', amount: 390, charge_day: 18, payment_method: 'credit_card', credit_card_id: 'cathay', is_active: true }
      ],
      cardCharges: [
        { source_type: 'general', card_id: 'cathay', charge_date: '2026-12-16', amount: 390, status: 'pending' }
      ]
    },
    currentMonth: () => '2026-12',
    formatDate: context.formatDate,
    parseLocalDate: context.parseLocalDate,
    toNumber: Number
  };
  vm.createContext(subCtx);
  vm.runInContext(functions, subCtx);
  const decRows = subCtx.getSubscriptionCardEstimateRows().filter(r => r.id.endsWith(':2026-12'));
  assert.equal(decRows.length, 1);
  assert.equal(decRows[0].id, 'subscription:s2:2026-12');
  // A second matching charge in the same statement month removes the second estimate too.
  subCtx.state.cardCharges.push({ source_type: 'general', card_id: 'cathay', charge_date: '2026-12-20', amount: 390, status: 'pending' });
  const decRowsAfter = subCtx.getSubscriptionCardEstimateRows().filter(r => r.id.endsWith(':2026-12'));
  assert.equal(decRowsAfter.length, 0);
  // Prior statement month (Nov -> closes 2026-12-10) is not affected by Dec 16/20 charges (close 2027-01-10).
  const novRows = subCtx.getSubscriptionCardEstimateRows().filter(r => r.id.endsWith(':2026-11'));
  assert.equal(novRows.length, 2);

  // Foreign-fee tolerance: 700 subscription matches a 690 invoice near charge_day, but not an unrelated 695 dinner far away.
  subCtx.state.subscriptions = [
    { id: 'fx', title: 'AI 訂閱', amount: 700, charge_day: 15, payment_method: 'credit_card', credit_card_id: 'cathay', is_active: true }
  ];
  subCtx.state.cardCharges = [
    { source_type: 'general', card_id: 'cathay', charge_date: '2026-12-25', title: '火鍋晚餐', amount: 695, status: 'pending' }
  ];
  assert.equal(subCtx.getSubscriptionCardEstimateRows().filter(r => r.id === 'subscription:fx:2026-12').length, 1);
  subCtx.state.cardCharges.push({ source_type: 'general', card_id: 'cathay', charge_date: '2026-12-16', title: '電子發票', amount: 690, status: 'pending' });
  assert.equal(subCtx.getSubscriptionCardEstimateRows().filter(r => r.id === 'subscription:fx:2026-12').length, 0);

  // Closing-day boundary: charge_day 9 on closing_day 10 card still matches a 690 invoice posted on Dec 11.
  subCtx.state.subscriptions = [
    { id: 'gpt', title: 'ChatGPT', amount: 700, charge_day: 9, payment_method: 'credit_card', credit_card_id: 'cathay', is_active: true }
  ];
  subCtx.state.cardCharges = [
    { source_type: 'general', card_id: 'cathay', charge_date: '2026-12-11', title: '電子發票', amount: 690, status: 'pending' }
  ];
  assert.equal(subCtx.getSubscriptionCardEstimateRows().filter(r => r.id === 'subscription:gpt:2026-12').length, 0);
  console.log('credit-card subscription deduplication checks passed');
}

