import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const html = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
const rounds = JSON.parse(html.match(/<script type="application\/json" id="round-data">([\s\S]+?)<\/script>/)[1]);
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
