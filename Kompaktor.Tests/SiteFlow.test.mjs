import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import settlement from '../site/settlement.js';

const html = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
const dataset = id => JSON.parse(html.split(`<script type="application/json" id="${id}">`)[1].split('</script>')[0]);
const rounds = dataset('round-data');
const market = dataset('merchant-data');
const sum = values => values.reduce((a, b) => a + b, 0);

test('the replay balances the recorded inputs, outputs and mining fees', () => {
    assert.deepEqual(rounds.map(r => [r.id, r.inputs.length, r.outputs.length, r.fee]), [
        [1, 3, 3, 650], [2, 4, 4, 892], [3, 6, 3, 976]
    ]);
    for (const { inputs, outputs, fee } of rounds) {
        const values = inputs.map(i => i.value);
        assert.ok([...values, ...outputs].every(n => Number.isSafeInteger(n) && n > 0));
        assert.equal(sum(values), sum(outputs) + fee);
    }
    const panel = html.split('id="mixing"')[1].split('id="payments"')[0];
    const middle = rounds[1];
    for (const n of [sum(middle.outputs), sum(middle.outputs) + middle.fee, middle.fee, middle.outputs[3]])
        assert.ok(panel.includes(n.toLocaleString('en-US')));
});

test('each connected output is spent once, at its recorded input index', () => {
    const spends = new Map();
    for (const { id, inputs } of rounds) {
        for (const [vin, { from, vout, value }] of inputs.entries()) {
            if (from === undefined) continue;
            const prevout = from + ':' + vout;
            assert.ok(from < id && !spends.has(prevout));
            assert.equal(rounds[from - 1].outputs[vout], value);
            spends.set(prevout, id + ':' + vin);
        }
    }
    assert.deepEqual(Object.fromEntries(spends), {
        '1:0': '2:0', '1:2': '2:2', '1:1': '3:2', '2:0': '3:0', '2:1': '3:1'
    });
});

test('merchant payments and change reconcile with the three confirmed transactions', () => {
    for (const [n, invoices, gross, matched, fee, outputs, weight] of [
        [4, 12, 766000, 682000, 800, 4, 1622],
        [6, 30, 1621000, 1409000, 1200, 6, 2412],
        [12, 132, 8070000, 7510000, 3020, 22, 6022]
    ]) {
        const run = settlement(market, n);
        const tx = market.rounds.find(r => r.inputs.length === n);
        assert.equal(tx.weight, weight);
        assert.deepEqual([run.payments, run.gross, run.matched, run.fee, run.outputs], [invoices, gross, matched, fee, outputs]);
        assert.equal(sum(tx.balances), sum(tx.outputs));
        assert.equal(sum(run.merchants.map(m => m.fee)), fee);
        assert.equal(sum(run.merchants.map(m => m.net)), 0);
        for (const [i, merchant] of run.merchants.entries()) {
            assert.equal(merchant.sent[i], 0);
            assert.equal(merchant.sent.filter(v => Number.isSafeInteger(v) && v > 0).length, n - 1);
            assert.equal(merchant.received[i], 0);
            assert.ok([200, 262, 324].includes(merchant.fee));
            assert.equal(merchant.matched, Math.min(merchant.paid, merchant.income));
            merchant.sent.forEach((v, j) => assert.equal(v, run.merchants[j].received[i]));
        }
    }
});

test('each alternative rounds up per transaction and uses the same merchant invoices', () => {
    for (const [n, sizes] of [[4, [1692, 812, 542, 406]], [6, [4230, 1590, 999, 603]], [12, [18612, 5412, 3114, 1506]]]) {
        const { single, batched, paired, joined } = settlement(market, n).costs;
        const methods = [single, batched, paired, joined];
        assert.deepEqual(methods.map(m => m.size), sizes);
        assert.deepEqual(methods.map(m => m.count), [n * (n - 1), n, n / 2, 1]);
        assert.deepEqual(methods.map(m => m.outputs), [2 * n * (n - 1), n * n, n * n / 2, n === 12 ? 22 : n]);
    }
});

test('the offline example quotes the measured 12-merchant round against ordinary batches', () => {
    const run = settlement(market, 12);
    const { batched, joined } = run.costs;
    const saved = batched.size - joined.size;
    const number = n => n.toLocaleString('en-US');
    const check = (id, value) => assert.ok(html.includes(`id="${id}">${value}<`), id);
    check('orders', run.payments);
    check('through-share', (100 * run.matched / run.gross).toFixed(1) + '%');
    check('percent', (100 * saved / batched.size).toFixed(1) + '%');
    check('saving', number(10 * saved) + ' sats');
    const merchant = run.merchants[0];
    check('received', number(merchant.income) + ' sats');
    check('paid', number(merchant.paid) + ' sats');
    check('passed', number(merchant.matched));
});
