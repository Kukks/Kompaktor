(() => {
    'use strict';
    const sum = numbers => numbers.reduce((a, b) => a + b, 0);
    const vbytes = (inputs, outputs) => Math.ceil(10.5 + 68 * inputs + 31 * outputs);

    function settlement(data, n) {
        const { inputs, outputs, balances, weight } = data.rounds.find(r => r.inputs.length === n);
        const merchants = inputs.map((opening, i) => {
            const sent = data.invoices[i].slice(0, n);
            const received = data.invoices.slice(0, n).map(row => row[i]);
            const paid = sum(sent), income = sum(received);
            const net = income - paid;
            const closing = balances[i];
            return { sent, received, paid, income, net, opening, closing, matched: Math.min(income, paid),
                fee: opening + net - closing };
        });
        const payments = n * (n - 1);
        const costs = {
            single: { count: payments, outputs: payments * 2, size: payments * vbytes(1, 2) },
            batched: { count: n, outputs: n * n, size: n * vbytes(1, n) },
            paired: { count: n / 2, outputs: n * n / 2, size: n / 2 * vbytes(2, n) },
            joined: { count: 1, outputs: outputs.length, size: Math.ceil(weight / 4) }
        };
        return { merchants, payments, costs, fee: sum(inputs) - sum(outputs), outputs: outputs.length,
            matched: sum(merchants.map(m => m.matched)), gross: sum(merchants.map(m => m.paid)) };
    }

    if (typeof module !== 'undefined') {
        module.exports = settlement;
        return;
    }

    const get = id => document.getElementById(id);
    const set = (id, value) => get(id).textContent = value;
    const format = value => value.toLocaleString('en-US');
    const sats = n => format(n) + ' sats';
    const letter = index => String.fromCharCode(65 + index);
    const data = JSON.parse(get('merchant-data').textContent);
    const chart = document.querySelector('.costs');
    const options = document.querySelectorAll('.volume-switch button');
    const picker = get('shop');
    const rate = get('rate');
    const river = get('river');
    let round;

    function price() {
        const method = chart.querySelector(':checked');
        const { count, outputs, size: baseline } = round.costs[method.value];
        const description = { single: 'Paying separately', batched: 'A batch per merchant', paired: 'Pairing up' };
        set('workload', 'Each merchant paid all ' + (round.merchants.length - 1) + ' others once. ' +
            description[method.value] + ' would create ' + outputs + ' outputs across ' + count +
            ' transactions. The test CoinJoin created ' + round.outputs + ' outputs.');
        const saved = baseline - round.costs.joined.size;
        const unit = rate.value + ' sat/vB';
        set('rate-label', unit);
        rate.style.setProperty('--pos', 100 * (rate.valueAsNumber - 1) / 99 + '%');
        rate.setAttribute('aria-valuetext', rate.value + ' sats per virtual byte');
        set('vs', method.parentElement.querySelector('.cost-name').textContent.toLowerCase());
        set('percent', (saved / baseline * 100).toFixed(1) + '%');
        set('saving', sats(saved * rate.valueAsNumber));
        set('difference', format(saved) + ' vB at ' + unit);
        for (const [type, cost] of Object.entries(round.costs))
            chart.querySelector('.' + type + ' .mining-cost').textContent = sats(cost.size * rate.valueAsNumber);
    }

    function choose(n) {
        round = settlement(data, n);
        options.forEach(b => b.setAttribute('aria-pressed', Number(b.textContent) === n));
        set('orders', round.payments);
        for (const [type, { count, size }] of Object.entries(round.costs)) {
            const row = chart.querySelector('.' + type);
            row.querySelector('.tx-count').textContent = count;
            row.querySelector('.vbytes').textContent = format(size) + ' vB';
            row.querySelector('input')?.setAttribute('aria-label', row.querySelector('.cost-name').textContent +
                ', ' + count + ' transactions, ' + format(size) + ' virtual bytes');
            const bar = row.querySelector('.weight-track span');
            bar.style.width = 100 * size / round.costs.single.size + '%';
            bar.replaceChildren(...Array.from({ length: count }, () => document.createElement('i')));
        }
        set('measurement', 'Bitcoin Core confirmed this test transaction with ' + n + ' inputs and ' + round.outputs +
            ' outputs. Its measured size was ' + format(round.costs.joined.size) + ' vB and its actual fee was ' +
            format(round.fee) + ' test sats.');
        set('through-share', (100 * round.matched / round.gross).toFixed(1) + '%');
        set('through-total', 'Of the ' + sats(round.gross) + ' merchants received, ' + format(round.matched) +
            ' matched outgoing payments in the same round. Choose a merchant to see how.');
        const keep = picker.selectedIndex;
        picker.replaceChildren(...round.merchants.map((_, i) => new Option('Merchant ' + letter(i), i)));
        price();
        inspect(keep >= 0 && keep < n ? keep : 0);
    }

    function invoices(list, amounts) {
        const items = amounts.flatMap((amount, i) => {
            if (!amount) return [];
            const item = document.createElement('li');
            const name = document.createElement('span');
            name.textContent = letter(i);
            item.append(name, format(amount));
            item.setAttribute('aria-label', 'Merchant ' + letter(i) + ', ' + sats(amount));
            return [item];
        });
        list.replaceChildren(...items);
    }

    function inspect(index) {
        const n = round.merchants.length;
        picker.selectedIndex = (index + n) % n;
        const account = round.merchants[picker.selectedIndex];
        set('incoming', n - 1 + ' received');
        set('outgoing', n - 1 + ' paid');
        set('received', sats(account.income));
        set('paid', sats(account.paid));
        set('passed', format(account.matched));
        set('net-amount', sats(Math.abs(account.net)));
        set('net-way', account.net > 0 ? 'to balance' : 'from balance');
        const delta = account.net > 0 ? ' more than it paid.' : ' less than it paid.';
        set('ledger', 'Merchant ' + letter(picker.selectedIndex) + ' received ' + sats(Math.abs(account.net)) + delta +
            ' After ' + sats(account.fee) + ' in mining fees, its balance went from ' + sats(account.opening) +
            ' to ' + sats(account.closing) + '.');
        invoices(get('receipts'), account.received);
        invoices(get('payouts'), account.sent);
        prepare(account);
    }

    const ctx = river.getContext('2d');
    const motion = get('stream-motion');
    const { sin, cos, PI } = Math;
    let lanes = [], time = 0, last = 0, frame = 0, visible = false, running = !get('water').classList.contains('still');

    function prepare(account) {
        lanes = [];
        for (const side of [-1, 1]) {
            const amounts = (side === -1 ? account.received : account.sent).filter(Boolean);
            amounts.forEach((v, i) => lanes.push({ side, slot: (i + .5) / amounts.length,
                strength: Math.sqrt(v / 115000), phase: i * 2.4 + side }));
        }
        if (account.net) lanes.push({ side: 0, strength: Math.sqrt(Math.abs(account.net) / 290000),
            reverse: account.net < 0, phase: 1 });
        draw();
    }

    function draw() {
        if (!ctx || !river.clientWidth) return;
        const w = river.clientWidth, h = river.clientHeight, mid = w / 2;
        const gutter = get('receipts').offsetWidth + 4;
        const reach = mid - gutter;
        const scale = Math.min(2, devicePixelRatio || 1);
        if (river.width !== Math.round(w * scale) || river.height !== Math.round(h * scale)) {
            river.width = Math.round(w * scale);
            river.height = Math.round(h * scale);
        }
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.clearRect(0, 0, w, h);
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        for (const { side, slot, strength, phase, reverse } of lanes) {
            const color = side < 0 ? '#65baff' : side > 0 ? '#56efc2' : '#ffae57';
            const count = side ? 72 : 54;
            const path = [];
            for (let i = 0; i <= count; i++) {
                const f = i / count, u = side < 0 || reverse ? 1 - f : f;
                const ease = u * u * (3 - 2 * u);
                const wave = sin(PI * u) * sin(10 * u + phase + time * .84);
                const x = side ? mid + side * reach * u : mid + wave * 6;
                const y = side ? h * (.48 + (slot - .48) * ease + wave * .036) : h * .48 + (h * .52 - 66) * u;
                path.push([x, y]);
            }
            ctx.beginPath();
            for (const [x, y] of path) ctx.lineTo(x, y);
            ctx.strokeStyle = ctx.fillStyle = color;
            for (const [alpha, weight] of [[.055, 13], [.13, 5], [.66, .95]]) {
                ctx.globalAlpha = alpha;
                ctx.lineWidth = (.45 + strength) * weight;
                ctx.stroke();
            }
            ctx.globalAlpha = .85;
            for (let p = 0; p < (side ? 152 : 68) * strength; p++) {
                const f = (p * .618 + time * (.29 + .06 * sin(p * 4.77))) % 1;
                const i = f * count | 0, t = f * count - i;
                const [a, b] = path[i], [c, d] = path[i + 1];
                const off = (3 + 2.8 * cos(p)) * sin(p * 133 + phase + time * 1.4) * sin(f * PI);
                const x = a + t * (c - a), y = b + t * (d - b);
                ctx.fillRect(x + (side ? 0 : off), y + (side ? off : 0), p % 6 ? 1.5 : 3.2, 1.22);
            }
            const [x, y] = path[side < 0 || reverse ? 0 : count];
            ctx.beginPath();
            ctx.arc(x, y, 2.8, 0, 2 * PI);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
    }

    function tick(now) {
        if (last) time += Math.min(.08, (now - last) / 1000);
        last = now;
        draw();
        frame = requestAnimationFrame(tick);
    }

    function schedule() {
        cancelAnimationFrame(frame);
        last = 0;
        motion.setAttribute('aria-label', running ? 'Pause payment flow' : 'Play payment flow');
        motion.querySelector('use').setAttribute('href', running ? '#pause' : '#play');
        if (running && visible && !document.hidden) frame = requestAnimationFrame(tick);
    }

    motion.onclick = () => get('motion').click();
    document.addEventListener('flowmotion', e => { running = e.detail; schedule(); });
    document.addEventListener('visibilitychange', schedule);
    new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; schedule(); }).observe(river);
    new ResizeObserver(draw).observe(river);
    options.forEach(button => button.onclick = () => choose(Number(button.textContent)));
    rate.oninput = chart.onchange = price;
    picker.onchange = () => inspect(picker.selectedIndex);
    get('prev-shop').onclick = () => inspect(picker.selectedIndex - 1);
    get('next-shop').onclick = () => inspect(picker.selectedIndex + 1);
    document.querySelectorAll('.cost-controls, .merchant-nav, .cost-row input, .net-value').forEach(el => el.hidden = false);
    choose(12);
    schedule();
})();
