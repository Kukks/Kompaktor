(() => {
    'use strict';
    const sum = numbers => numbers.reduce((a, b) => a + b, 0);
    function vbytes(inputs, outputs) {
        const countBytes = count => count < 253 ? 1 : 3;
        const overhead = 8.5 + countBytes(inputs) + countBytes(outputs);
        return Math.ceil(overhead + 68 * inputs + 31 * outputs);
    }

    const volumes = { exchange: [50, 100, 250, 500], processor: [1, 10, 20, 40] };

    function businessRound(kind, n) {
        if (!Object.hasOwn(volumes, kind) || !volumes[kind].includes(n)) throw new RangeError('Unknown workload');
        const processor = kind === 'processor';
        const wallets = processor ? n : 1;
        const receipts = processor ? 20 * n : n;
        const payouts = processor ? 2 * n : 4 * n / 5;
        const received = receipts * (processor ? 100000 : 1000000);
        const paid = payouts * (processor ? 850000 : 1125000);
        const outputs = payouts + wallets;
        const batches = wallets * vbytes(receipts / wallets, outputs / wallets);
        const joined = vbytes(receipts + wallets, receipts + outputs);
        const customerShare = receipts * (68 + 31);
        return {
            wallets, receipts, payouts, received, paid, passed: Math.min(received, paid),
            business: {
                batch: { tx: wallets, inputs: receipts, outputs, size: batches },
                joined: { tx: 1, inputs: wallets, outputs, size: joined - customerShare }
            },
            total: {
                batch: { tx: receipts + wallets, inputs: 2 * receipts, outputs: 2 * receipts + outputs,
                    size: receipts * vbytes(1, 2) + batches },
                joined: { tx: 1, inputs: receipts + wallets, outputs: receipts + outputs, size: joined }
            }
        };
    }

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
        module.exports = { businessRound, settlement, vbytes };
        return;
    }

    const get = id => document.getElementById(id);
    const set = (id, value) => get(id).textContent = value;
    const format = value => value.toLocaleString('en-US', { maximumFractionDigits: 8 });
    const btc = sats => format(sats / 1e8) + ' BTC';
    const rate = get('rate');
    const river = get('river');
    let kind = 'exchange', volume = 3, method = 'joined', scope = 'business', round;

    function price() {
        const { batch, joined } = round[scope];
        const diff = batch.size - joined.size;
        const unit = rate.value + ' sat/vB';
        set('rate-label', unit);
        rate.style.setProperty('--pos', 100 * (rate.valueAsNumber - 1) / 99 + '%');
        rate.setAttribute('aria-valuetext', rate.value + ' sats per virtual byte');
        set('percent', (100 * diff / batch.size).toFixed(1) + '%');
        set('saving', format(diff * rate.valueAsNumber) + ' sats');
        set('difference', format(diff) + ' vB at ' + unit);
        for (const [type, cost] of Object.entries(round[scope])) {
            const row = document.querySelector('.cost-row.' + type);
            row.querySelector('.tx-count').textContent = format(cost.tx);
            const inputs = row.querySelector('.input-count');
            inputs.textContent = format(cost.inputs);
            inputs.toggleAttribute('data-one', cost.inputs === 1);
            row.querySelector('.vbytes').textContent = format(cost.size) + ' vB';
            row.querySelector('.mining-cost').textContent = format(cost.size * rate.valueAsNumber) + ' sats';
            row.querySelector('.weight-track span').style.width = 100 * cost.size / batch.size + '%';
        }
    }

    function compare() {
        const { total, payouts, wallets, receipts } = round;
        const owner = kind === 'exchange' ? 'exchange' : 'merchant';
        set('vs', 'less in ' + (scope === 'total' ? 'total' : owner) + ' mining fees');
        get('scope').querySelector('button').textContent = kind === 'exchange' ? 'Exchange fees' : 'Merchant fees';
        if (scope === 'total') {
            set('footprint', 'Including customers, ' + format(total.batch.tx) + ' transactions become one. ' +
                'The CoinJoin still has ' + format(total.joined.inputs) + ' inputs and ' + format(total.joined.outputs) +
                ' outputs, including customer change.');
        } else {
            const who = kind === 'exchange' ? 'The exchange signs' : wallets === 1 ? 'The merchant signs' : 'The merchants sign';
            set('footprint', who + ' ' + (wallets === 1 ? 'one input' : wallets + ' inputs') +
                ' instead of spending ' + receipts + ' individual coins. Recipients still get ' + payouts +
                ' outputs and each business wallet keeps one balance output.');
        }
        price();
    }

    function renderFlow() {
        const { receipts, received, paid, passed, wallets } = round;
        const joined = method === 'joined';
        const exchange = kind === 'exchange';
        const retained = btc(received - paid);
        const owner = exchange ? 'The exchange keeps ' : wallets === 1 ? 'The merchant keeps ' : 'The merchants keep ';
        set('intermediate', joined ? 0 : receipts);
        set('coin-label', exchange ? 'deposit coins to spend' : 'coins to spend again');
        set('through-share', joined ? Math.round(100 * passed / received) + '% cut-through.' : receipts + ' intermediate coins.');
        set('through-story', joined
            ? btc(passed) + (exchange ? ' goes straight to customers. ' : ' goes straight to suppliers and contractors. ') +
                owner + retained + ' before fees.'
            : 'Each dot is a coin created by a customer payment and spent again in a later payout batch.');
        river.closest('.flows').classList.toggle('batching', !joined);
        if (!running || !visible) split = joined ? 0 : 1;
        draw();
    }

    function update() {
        const exchange = kind === 'exchange';
        const levels = volumes[kind];
        round = businessRound(kind, levels[volume]);
        const { receipts, payouts, wallets, received, paid } = round;
        const shops = wallets === 1 ? '1 merchant' : wallets + ' merchants';
        set('scale-label', exchange ? 'Deposits' : 'Merchants');
        get('scale').querySelectorAll('button').forEach((b, i) => b.textContent = levels[i]);
        set('scenario', exchange ? 'One exchange · One round' : shops + ' · One round');
        set('orders', receipts + (exchange ? ' deposits.' : ' sales.'));
        set('payouts', payouts + (exchange ? ' withdrawals.' : ' payouts.'));
        set('workload', exchange
            ? 'Customers deposit ' + btc(received) + ' while others withdraw ' + btc(paid) +
                '. Private payment credentials let the exchange fund withdrawals before the CoinJoin closes.'
            : 'A payment processor coordinates ' + (wallets === 1 ? 'one merchant wallet' : wallets + ' merchant wallets') +
                '. Each merchant takes 20 customer payments and pays a supplier and a contractor in the same CoinJoin.');
        set('measurement', exchange
            ? 'Each deposit averages 0.01 BTC and each withdrawal averages 0.01125 BTC. All ' + receipts +
                ' customers pay interactively. Each withdrawal gets its own Bitcoin output.'
            : 'Each merchant receives 20 interactive payments averaging 100,000 sats and makes two payouts averaging ' +
                '850,000 sats. Each merchant signs for its own funds and retains 300,000 sats before fees.');
        set('incoming', exchange ? 'Customer deposits' : 'Customer payments');
        set('outgoing', exchange ? 'Withdrawals' : 'Merchant payouts');
        set('received', btc(received));
        set('paid', btc(paid));
        set('net-amount', btc(received - paid));
        prepare();
        renderFlow();
        compare();
    }

    const ctx = river.getContext('2d');
    const motion = get('stream-motion');
    const { sin, cos, PI } = Math;
    let lanes = [], time = 0, last = 0, frame = 0, visible = false, running = !get('water').classList.contains('still');

    let split = 0;

    function prepare() {
        lanes = [];
        for (const [side, amount] of [[-1, round.receipts], [1, round.payouts]]) {
            const count = Math.min(20, amount);
            for (let i = 0; i < count; i++) {
                lanes.push({ side, slot: (i + .5) / count, strength: .42 + Math.sqrt(amount / count) * .075,
                    phase: i * 2.4 + side });
            }
        }
        lanes.push({ side: 0, strength: .65, phase: 1 });
    }

    function coins(mid, center, width, height) {
        const n = round.receipts;
        const cols = Math.ceil(Math.sqrt(n * width / height));
        const rows = Math.ceil(n / cols);
        const step = Math.min(width / cols, height / rows, 17);
        ctx.fillStyle = '#ffc081';
        for (let i = 0; i < n; i++) {
            const x = mid + (i % cols - (cols - 1) / 2) * step * split;
            const y = center + (Math.floor(i / cols) - (rows - 1) / 2) * step * split;
            ctx.globalAlpha = split * (.78 + .22 * sin(time * 2.5 - i * .12));
            ctx.beginPath();
            ctx.arc(x, y, step * .32 * split, 0, 2 * PI);
            ctx.fill();
        }
    }

    function draw() {
        if (!ctx || !river.clientWidth || !round) return;
        const w = river.clientWidth, h = river.clientHeight, mid = w / 2;
        const width = Math.min(w * .32, 208), height = h * .48;
        const reach = mid - 5, gap = split * (width / 2 + 8);
        const center = h * .38;
        const scale = Math.min(2, devicePixelRatio || 1);
        if (river.width !== Math.round(w * scale) || river.height !== Math.round(h * scale)) {
            river.width = Math.round(w * scale);
            river.height = Math.round(h * scale);
        }
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.clearRect(0, 0, w, h);
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        if (split) coins(mid, center, width, height);
        for (const { side, slot, strength, phase } of lanes) {
            const color = side < 0 ? '#65baff' : side > 0 ? '#56efc2' : '#ffae57';
            const count = side ? 72 : 54;
            const path = [];
            for (let i = 0; i <= count; i++) {
                const f = i / count, u = side < 0 ? 1 - f : f;
                const ease = u * u * (3 - 2 * u);
                const wave = sin(PI * u) * sin(10 * u + phase + time * .84);
                const x = side ? mid + side * (gap + (reach - gap) * u) : mid + wave * (6 - 4 * split);
                const start = center + split * (side ? (slot - .5) * height : height / 2 + 6);
                const y = side ? start + (h * slot - start) * ease + h * wave * .037 : start + (h - 60 - start) * u;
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
            for (let p = 0; p < (side ? 82 : 68) * strength; p++) {
                const f = (p * .618 + time * (.29 + .06 * sin(p * 4.77))) % 1;
                const i = f * count | 0, t = f * count - i;
                const [a, b] = path[i], [c, d] = path[i + 1];
                const off = (3 + 2.8 * cos(p)) * sin(p * 133 + phase + time * 1.4) * sin(f * PI);
                const x = a + t * (c - a), y = b + t * (d - b);
                ctx.fillRect(x + (side ? 0 : off), y + (side ? off : 0), p % 6 ? 1.5 : 3.2, 1.22);
            }
            const [x, y] = path[side < 0 ? 0 : count];
            ctx.beginPath();
            ctx.arc(x, y, 2.8, 0, 2 * PI);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
    }

    function tick(now) {
        const dt = last ? Math.min(.08, (now - last) / 1000) : 0;
        time += dt;
        const target = method === 'batch' ? 1 : 0;
        split += (target - split) * (1 - Math.exp(-dt * 10));
        if (Math.abs(target - split) < .001) split = target;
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
        else {
            split = method === 'batch' ? 1 : 0;
            draw();
        }
    }

    motion.onclick = () => get('motion').click();
    document.addEventListener('flowmotion', e => { running = e.detail; schedule(); });
    document.addEventListener('visibilitychange', schedule);
    new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; schedule(); }).observe(river);
    new ResizeObserver(draw).observe(river);

    function bind(id, change) {
        const buttons = get(id).querySelectorAll('button');
        buttons.forEach((button, i) => button.onclick = () => {
            buttons.forEach(b => b.setAttribute('aria-pressed', b === button));
            change(button.value, i);
        });
    }

    bind('business', value => { kind = value; update(); });
    bind('scale', (_, index) => { volume = index; update(); });
    bind('method', value => { method = value; renderFlow(); });
    bind('scope', value => { scope = value; compare(); });
    rate.oninput = price;
    document.querySelectorAll('.cost-controls, .flow-controls, .payment-river').forEach(el => el.hidden = false);
    update();
    schedule();
})();
