import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import calculator from '../site/settlement.js';

const { settlement, workload, vbytes } = calculator;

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

test('one exchange settles the same deposits and withdrawals four ways', () => {
    for (const [n, single, batch, payjoin, joined, combined] of [
        [50, 13370, 11732, 19490, 6300, 11690],
        [100, 26740, 23422, 38980, 12490, 23380],
        [250, 66850, 58492, 97450, 31062, 58450],
        [500, 133700, 116946, 194900, 62014, 116900]
    ]) {
        const { deposits, withdrawals, rows } = workload(n);
        assert.equal(deposits, n);
        assert.equal(withdrawals, n * 4 / 5);
        assert.deepEqual(Object.values(rows).map(r => r.size), [single, batch, payjoin, joined]);
        assert.deepEqual(Object.values(rows).map(r => r.tx), [n + withdrawals, n + 1, n + withdrawals, 1]);
        assert.equal(rows.single.size, (n + withdrawals) * vbytes(1, 2) + (n - withdrawals) * 68);
        assert.equal(rows.batch.size, n * 141 + vbytes(n, withdrawals + 1));
        assert.equal(rows.joined.size, vbytes(n + 1, n + withdrawals + 1));
        assert.equal(rows.payjoin.size - rows.single.size, (n + withdrawals) * 68);
        const optimized = workload(n, false, true).rows;
        assert.deepEqual(optimized.payjoin, {
            incoming: n - withdrawals, outgoing: 0, both: withdrawals, mixes: 0, tx: n, size: combined
        });
        assert.deepEqual(optimized, { ...rows, payjoin: optimized.payjoin });
    }
});

test('each extra mix covers ten depositors and does not change the shared transaction', () => {
    for (const n of [50, 100, 250, 500]) {
        for (const reuse of [false, true]) {
            const base = workload(n, false, reuse).rows;
            const { privacy, rows } = workload(n, true, reuse);
            assert.equal(privacy, n / 10);
            assert.deepEqual(rows.joined, base.joined);
            for (const key of ['single', 'batch', 'payjoin']) {
                const row = rows[key];
                assert.equal(row.tx, base[key].tx + privacy);
                assert.equal(row.size, base[key].size + privacy * 1001);
                assert.equal(row.incoming + row.outgoing + row.both + row.mixes, row.tx);
            }
        }
    }
});

test('both Bitcoin count fields expand past 252 and sizes round up per transaction', () => {
    assert.equal(vbytes(252, 252), 24959);
    assert.equal(vbytes(253, 252), 25029);
    assert.equal(vbytes(252, 253), 24992);
    assert.equal(vbytes(253, 253), 25062);
    for (const n of [0, -1, 75, 1000, NaN]) assert.throws(() => workload(n), RangeError);
});

test('the offline comparison shows transactions and block space for the default workload', () => {
    const { rows } = workload(500);
    const number = n => n.toLocaleString('en-US');
    for (const [method, r] of Object.entries(rows)) {
        const row = html.split(`data-route="${method}">`)[1].split('</article>')[0];
        assert.ok(row.includes(`>${number(r.tx)}<`));
        assert.ok(row.includes(`>${number(r.size)} vB<`));
        if (method === 'joined') assert.match(row, /501 inputs · 901 outputs/);
    }
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
    assert.equal(new Set(ids).size, ids.length);
    assert.match(html, /500 deposits\./);
    assert.match(html, /400 withdrawals\./);
    assert.ok(html.includes(`${rows.single.tx - rows.joined.tx} fewer transactions`));
    const saving = (100 * (1 - rows.joined.size / rows.single.size)).toFixed(1);
    assert.ok(html.includes(`${saving}% less block space`));
});
