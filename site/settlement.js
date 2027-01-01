(() => {
    'use strict';
    const sum = numbers => numbers.reduce((a, b) => a + b, 0);
    function vbytes(inputs, outputs) {
        const countBytes = count => count < 253 ? 1 : 3;
        const overhead = 8.5 + countBytes(inputs) + countBytes(outputs);
        return Math.ceil(overhead + 68 * inputs + 31 * outputs);
    }

    function workload(deposits, mixFirst = false, reusePayjoins = false) {
        if (![50, 100, 250, 500].includes(deposits)) throw new RangeError('Choose a deposit volume');
        const withdrawals = deposits * 4 / 5;
        const privacy = mixFirst ? deposits / 10 : 0;
        const extra = deposits - withdrawals;
        const row = (incoming, outgoing, both, size, mixes = privacy) => ({
            incoming, outgoing, both, mixes,
            tx: incoming + outgoing + both + mixes,
            size: size + mixes * vbytes(10, 10)
        });
        function separate(recipientInputs) {
            const singles = deposits + withdrawals - extra;
            return singles * vbytes(1 + recipientInputs, 2) + extra * vbytes(2 + recipientInputs, 2);
        }
        return {
            deposits, withdrawals, privacy,
            rows: {
                single: row(deposits, withdrawals, 0, separate(0)),
                batch: row(deposits, 1, 0, deposits * vbytes(1, 2) + vbytes(deposits, withdrawals + 1)),
                payjoin: reusePayjoins
                    ? row(extra, 0, withdrawals, extra * vbytes(2, 2) + withdrawals * vbytes(2, 3))
                    : row(deposits, withdrawals, 0, separate(1)),
                joined: row(0, 0, 1, vbytes(deposits + 1, deposits + withdrawals + 1), 0)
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
        module.exports = { workload, settlement, vbytes };
        return;
    }

    const get = id => document.getElementById(id);
    const set = (id, value) => get(id).textContent = value;
    const format = value => value.toLocaleString('en-US');
    const mix = get('mix');
    const piggyback = get('piggyback');
    const river = get('river');
    const maps = document.querySelectorAll('.map');
    const colors = { incoming: '#86c3ff', outgoing: '#84f4d4', both: '#ffba79', mixes: '#c4a3ff' };
    let market, deposits = 500, method = 'joined', unit = 'tx';

    function surface(canvas) {
        const ctx = canvas.getContext('2d');
        if (!ctx || !canvas.clientWidth) return;
        const scale = Math.min(2, devicePixelRatio || 1);
        const width = Math.round(canvas.clientWidth * scale);
        const height = Math.round(canvas.clientHeight * scale);
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
        return ctx;
    }

    function drawMaps() {
        for (const canvas of maps) {
            const ctx = surface(canvas);
            if (!ctx) continue;
            const row = market.rows[canvas.closest('article').dataset.route];
            const step = Math.min(canvas.clientWidth / 95, canvas.clientHeight / 10);
            const size = Math.max(2, step * .72);
            const top = (canvas.clientHeight - step * 10) / 2;
            let index = 0;
            for (const key of ['mixes', 'incoming', 'outgoing', 'both']) {
                ctx.fillStyle = colors[key];
                for (let i = 0; i < row[key]; i++, index++) {
                    const x = Math.floor(index / 10) * step;
                    const y = top + index % 10 * step;
                    ctx.fillRect(x, y, size, size);
                }
            }
        }
    }

    const payjoinStory = get('pair-story').textContent;
    function update() {
        market = workload(deposits, mix.checked, piggyback.checked);
        const { withdrawals, privacy, rows } = market;
        const bySize = unit === 'size';
        get('routes').classList.toggle('by-size', bySize);
        get('unit-note').hidden = !bySize;
        document.querySelector('.key').hidden = bySize;
        set('orders', deposits + ' deposits.');
        set('payouts', withdrawals + ' withdrawals.');
        set('batch-story', deposits + ' deposits arrive separately. The exchange pays all ' + withdrawals + ' withdrawals in one batch.');
        set('pair-story', piggyback.checked
            ? withdrawals + ' deposits now include a withdrawal. The exchange still signs a separate Payjoin with each depositor.'
            : payjoinStory);
        set('shape', (deposits + 1) + ' inputs · ' + (deposits + withdrawals + 1) + ' outputs');
        get('mix-note').hidden = get('mix-key').hidden = !mix.checked;
        set('mix-note', 'Groups of 10 customers mix their coins before depositing. This adds ' + privacy +
            ' separate CoinJoins to the first three methods. Kompaktor combines mixing and payments in the same round.');
        const pairs = deposits - withdrawals;
        set('measurement', 'Each deposit spends one coin and returns change. For ' + withdrawals + ' separate withdrawals, ' +
            (withdrawals - pairs) + ' spend one deposit each and ' + pairs +
            ' spend two. Each withdrawal sends change back to the exchange. A batch returns change only once.');
        const largest = Math.max(...Object.values(rows).map(r => r.size));
        for (const [type, row] of Object.entries(rows)) {
            const article = document.querySelector('[data-route="' + type + '"]');
            const label = row.tx === 1 ? 'transaction' : 'transactions';
            article.querySelector('.count strong').textContent = format(row[unit]);
            article.querySelector('.count span').textContent = bySize ? 'vB' : label;
            article.querySelector('.count small').textContent = bySize ? format(row.tx) + ' ' + label : format(row.size) + ' vB';
            article.querySelector('.size-track div').style.width = 100 * row.size / largest + '%';
        }
        set('reduction', (rows.single.tx - rows.joined.tx) + ' fewer transactions');
        const saving = (100 * (1 - rows.joined.size / rows.single.size)).toFixed(1);
        set('saving', 'and ' + saving + '% less block space than separate payments' + (privacy ? ' with a separate mix.' : '.'));
        drawMaps();
    }

    const motion = get('stream-motion');
    const { sin, cos, PI } = Math;
    let time = 0, last = 0, frame = 0, split = 0, visible = false, running = !get('water').classList.contains('still');

    function draw() {
        const ctx = surface(river);
        if (!ctx) return;
        const w = river.clientWidth, h = river.clientHeight, mid = h / 2;
        const radius = Math.min(17, w * .056);
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        for (const side of [-1, 1]) {
            const count = side < 0 ? 12 : 8;
            const color = side < 0 ? colors.incoming : colors.outgoing;
            ctx.fillStyle = ctx.strokeStyle = color;
            for (let lane = 0; lane < count; lane++) {
                const group = lane < count / 2 ? -1 : 1;
                const band = lane % (count / 2) / (count / 2 - 1) - .5;
                const phase = lane * 2.4 + group;
                const path = [];
                ctx.beginPath();
                for (let i = 0; i <= 80; i++) {
                    const t = i / 80, u = side < 0 ? 1 - t : t;
                    const ease = u * u * (3 - 2 * u), swell = sin(PI * u);
                    const x = w * .47 + side * (radius * split + u * (w * (side < 0 ? .47 : .53) - radius * split - 5));
                    const fork = split * (1 - ease) * .19 + (side < 0 ? ease * .25 : 0);
                    const wave = band * .18 + sin(phase + 7 * u + time * .8) * .038 + cos(phase + time + u * 4) * .021;
                    const y = mid + h * group * fork + Math.min(h, w * .68) * swell * wave;
                    ctx.lineTo(x, y);
                    path.push([x, y]);
                }
                for (const [alpha, weight] of [[.035, 19], [.1, 6], [.42, 1]]) {
                    ctx.globalAlpha = alpha;
                    ctx.lineWidth = weight;
                    ctx.stroke();
                }
                ctx.globalAlpha = .86;
                for (let i = 0; i < (side < 0 ? 100 : 150); i++) {
                    const t = (i * .618 + time * (.29 + .06 * sin(i * 4.77))) % 1;
                    const j = Math.floor(t * 80), part = t * 80 - j;
                    const [x, y] = path[j], [nextX, nextY] = path[j + 1];
                    const jitter = 4 * sin(t * PI) * sin(i * 43 + phase + time);
                    ctx.fillRect(x + part * (nextX - x), y + part * (nextY - y) + jitter, i % 6 ? 1.5 : 3.2, 1.1);
                }
            }
        }
        ctx.globalCompositeOperation = 'source-over';
        if (split) {
            for (const group of [-1, 1]) {
                ctx.beginPath();
                ctx.arc(w * .47, mid + group * split * h * .19, radius * split, 0, 2 * PI);
                ctx.fillStyle = '#35271c';
                ctx.fill();
                ctx.strokeStyle = ctx.fillStyle = colors.both;
                ctx.lineWidth = 1.5;
                ctx.stroke();
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.font = 'bold ' + radius * 1.18 * split + 'px sans-serif';
                ctx.fillText('₿', w * .47, mid + group * split * h * .19);
            }
        }
        ctx.globalAlpha = 1;
    }

    function tick(now) {
        const dt = last ? Math.min(.08, (now - last) / 1000) : 0;
        time += dt;
        const target = method === 'separate' ? 1 : 0;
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
            split = method === 'separate' ? 1 : 0;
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
        buttons.forEach(button => button.onclick = () => {
            buttons.forEach(b => b.setAttribute('aria-pressed', b === button));
            change(button.value || button.textContent);
        });
    }

    const joinedStory = get('flow-story').textContent;
    bind('scale', value => { deposits = Number(value); update(); });
    bind('unit', value => { unit = value; update(); });
    bind('method', value => {
        method = value;
        const joined = method === 'joined';
        set('flow-count', joined ? '1 transaction' : '3 transactions');
        set('flow-story', joined ? joinedStory :
            'Each deposit creates a coin for the exchange. It spends both coins in a third transaction to pay the withdrawal.');
        if (!running || !visible) split = joined ? 0 : 1;
        draw();
    });
    mix.onchange = piggyback.onchange = update;
    document.querySelectorAll('.controls, .measure, .map, .one-tx, .route-label label, .flow-controls, .funds').forEach(el => el.hidden = false);
    update();
    new ResizeObserver(drawMaps).observe(maps[0]);
    schedule();
})();
