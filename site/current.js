(() => {
    'use strict';
    const canvas = document.getElementById('water');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const motion = document.getElementById('motion');
    const stirButton = document.querySelector('.stir');
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    const { sin, cos, exp, PI } = Math;
    const tau = PI * 2;
    const lanes = [];
    const eddies = [];
    const samples = 144;
    const glow = document.createElement('canvas');
    const blur = glow.getContext('2d');
    let width, height, radius, cx, cy, scale, seed, time = 0;
    let paused = reduce.matches, visible = true, frameId = 0, last = 0;
    let pointer, stirring = false;

    const byId = id => document.getElementById(id);
    const rounds = JSON.parse(byId('round-data').textContent);
    const links = rounds.flatMap(r => r.inputs.flatMap((coin, vin) =>
        coin.from ? [{ ...coin, vin, to: r.id }] : []));
    const format = value => value.toLocaleString('en-US');
    const flow = document.querySelector('.tx-sides');
    const picker = document.querySelector('.tx-picker');
    const buttons = [...picker.querySelectorAll('button')];
    const ports = [byId('inputs'), byId('outputs')];
    let round = rounds[1];
    let traced;

    function coinLabel(coin, input, index) {
        const value = input ? coin.value : coin;
        const link = links.find(l => input ? l.to === round.id && l.vin === index :
            l.from === round.id && l.vout === index);
        const label = document.createElement(link ? 'button' : 'span');
        const side = input ? 'Input' : 'Output';
        const title = document.createElement('b');
        title.textContent = format(value);
        label.className = 'port';
        label.style.top = (19 + index * 64 / (portsCount(input) - 1)) + '%';
        const hint = document.createElement('small');
        if (link) {
            const id = input ? link.from : link.to;
            hint.textContent = input ? '← Round ' + id : 'Round ' + id + ' →';
            label.title = 'Follow ' + format(value) + ' sats ' + (input ? 'from' : 'to') + ' round ' + id;
            label.classList.toggle('traced', link === traced);
            label.addEventListener('click', () => {
                selectRound(id, link);
            });
        } else {
            hint.textContent = input ? 'New input' : round.id === 2 && index === 3 ? 'Payment' : 'Unspent';
        }
        const unit = document.createElement('span');
        unit.className = 'sr';
        unit.textContent = ' sats, ' + side + ' ' + index;
        label.append(title, ' ', hint, unit);
        return label;
    }

    function portsCount(input) {
        return (input ? round.inputs : round.outputs).length;
    }

    let trip, queued;
    const hopSeconds = 1.05;

    function startTrip(id) {
        const ghost = flow.cloneNode(true);
        ghost.inert = true;
        ghost.setAttribute('aria-hidden', 'true');
        ghost.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
        flow.after(ghost);
        canvas.parentElement.classList.add('panning');
        const from = Math.min(round.id, id), to = Math.max(round.id, id);
        trip = { ghost, old: lanes.slice(), direction: Math.sign(id - round.id), t: 0,
            spends: links.filter(l => l.from === from && l.to === to) };
    }

    function endTrip() {
        trip.ghost.remove();
        trip = undefined;
        flow.style.removeProperty('transform');
        canvas.parentElement.classList.remove('panning');
        canvas.parentElement.style.removeProperty('--port-ink');
        if (queued) {
            const target = queued;
            queued = undefined;
            selectRound(...target);
        }
    }

    function selectRound(id, link) {
        if (trip) {
            queued = id !== round.id || link !== traced ? [id, link] : undefined;
            return;
        }
        if (width && id === round.id && link === traced) return;
        if (width && id !== round.id && !paused && !reduce.matches && visible && !document.hidden)
            startTrip(id);
        round = rounds[id - 1];
        traced = link;
        ports.forEach((list, side) => list.replaceChildren(...(side ? round.outputs : round.inputs)
            .map((coin, i) => coinLabel(coin, !side, i))));
        buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === id - 1)));
        byId('fee').textContent = format(round.fee) + ' sats fee';
        byId('tx-status').textContent = 'CoinJoin ' + id + ', ' + round.inputs.length + ' inputs, ' +
            round.outputs.length + ' outputs, ' + round.fee + ' sats fee.' +
            (link ? ' Following ' + format(link.value) + ' sats.' : '');
        if (link && width) {
            const toInput = link.to === id;
            ports[toInput ? 0 : 1].children[toInput ? link.vin : link.vout].focus({ preventScroll: true });
        }
        if (width) {
            eddies.length = 0;
            seedFlow();
            render(0);
        }
    }

    function random() {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
    }

    function lane(kind, index, hue, count, scatter, weight) {
        const grains = [];
        for (let i = 0; i < count; i++) {
            const dust = random() < .18;
            const size = (random() - random()) * scatter * (dust ? 4.7 : 1);
            grains.push({
                u: random(), speed: (.76 + .42 * random()) * (kind ? .174 : .072),
                size, phase: tau * random(), tail: (dust ? .09 : .10 + .52 * random() ** 3)
            });
        }
        const wake = Array.from({ length: samples + 1 }, () => ({ x: 0, y: 0, vx: 0, vy: 0 }));
        const offset = kind ? index / (portsCount(kind < 0) - 1) : 0;
        lanes.push({ kind, index, offset, hue, grains, weight, scatter, wake, path: new Float32Array(2 * (samples + 1)) });
    }

    function seedFlow() {
        lanes.length = 0;
        seed = 2279;
        const density = Math.max(.54, Math.min(1.12, radius / 221));
        for (let i = 0; i < 21; i++) {
            const hue = i === 9 || i === 10 ? '#f693508c' :
                i < 4 ? '#4c7dee5a' : i % 4 === 1 ? '#a2ffeb7a' : i % 2 ? '#0bb3ad62' : '#21d6ae6e';
            lane(0, i, hue, 676 * density, i % 3 ? .045 : .108, i % 5 ? .81 : 1.32);
        }
        for (const kind of [-1, 1]) {
            const values = kind === -1 ? round.inputs.map(c => c.value) : round.outputs;
            const max = Math.max(...values);
            values.forEach((v, i) => {
                const marked = traced && (kind < 0 ? traced.to === round.id && traced.vin === i :
                    traced.from === round.id && traced.vout === i);
                const weight = Math.sqrt(v / max);
                const ink = marked ? '#ffb060d9' : kind < 0 ? '#87c9ffa3' : '#64f9c996';
                lane(kind, i, ink, (190 + 510 * weight) * density, .009 + weight * .023, .63 + weight * .52);
            });
        }
    }

    function resize() {
        const box = canvas.getBoundingClientRect();
        if (!box.width || !box.height) return;
        width = box.width;
        height = box.height;
        scale = Math.min(1.75, devicePixelRatio || 1, 1800 / width);
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        glow.width = Math.ceil(width / 7);
        glow.height = Math.ceil(height / 7);
        cx = width / 2;
        cy = height / 2;
        radius = Math.min(width * .244, height * .345);
        seedFlow();
        render(0);
    }

    function orbit(path, s, t, i) {
        const band = i * 2.4 + .25 * time;
        const twist = 2 * t + band + .46 * sin(3 * t + .33 * time);
        const spread = .235 + .078 * sin(t * 3 - time * .24);
        const w = .82 + .052 * sin(t * 2 + time * .2) + .038 * sin(t * 3 + band * .3);
        const distance = w + spread * cos(twist) + .10 * sin(band);
        const x = 1.13 * distance * cos(t);
        const y = .69 * distance * sin(t) + spread * sin(twist) * .9 + .09 * cos(2 * t + time * .28);
        path[s] = x * .844 + y * .536;
        path[s + 1] = y * .844 - x * .536;
    }

    function shape({ kind, index: i, offset: f, path }) {
        if (!kind) {
            for (let n = 0; n <= samples; n++) orbit(path, n * 2, n / samples * tau, i);
            return;
        }

        const bend = .11 * sin(time * .31 + i);
        const end = kind < 0 ? 4.45 - f * 1.57 : 5.95 + 1.37 * f;
        orbit(path, 0, end, i + 5);
        orbit(path, 2, end + .02, i + 5);
        const ax = path[0], ay = path[1];
        const bx = ax + kind * (path[2] - ax) * 29, by = ay + kind * (path[3] - ay) * 29;
        const dx = kind * width * .334 / radius, dy = height * (-.31 + .64 * f) / radius;
        const ex = dx * .75, ey = dy + bend;
        for (let n = 0; n <= samples; n++) {
            const u = n / samples, v = 1 - u;
            const s = 2 * (kind === 1 ? n : samples - n);
            path[s] = v * v * v * ax + 3 * v * v * u * bx + 3 * v * u * u * ex + u * u * u * dx;
            path[s + 1] = v * v * v * ay + 3 * v * v * u * by + 3 * v * u * u * ey + u * u * u * dy
                + .10 * sin(u * 7.6 + i * .8 + .46 * time) * sin(PI * u);
        }
    }

    function impulse(x, y, u, v, spin) {
        if (eddies.length >= 7) eddies.shift();
        eddies.push({ x, y, u, v, spin, strength: 1 });
        stirring = true;
    }

    function stir(event) {
        if (paused || !pointer || event.pointerId !== pointer.id) return;
        const box = canvas.getBoundingClientRect();
        const x = (event.clientX - box.left - cx) / radius;
        const y = (event.clientY - box.top - cy) / radius;
        const u = x - pointer.x, v = y - pointer.y;
        if (u * u + v * v < .00024) return;
        impulse(x, y, Math.tanh(u * 4), Math.tanh(v * 4), Math.sign(u + v) * .21);
        pointer.x = x;
        pointer.y = y;
    }

    function distort(p, x, y, dt) {
        for (const e of eddies) {
            const dx = x + p.x - e.x, dy = y + p.y - e.y;
            const r2 = dx * dx + dy * dy;
            if (r2 > .97) continue;
            const f = dt * e.strength * exp(-r2 * 4.4);
            const swirl = e.spin / (.08 + r2);
            p.vx += f * (e.u - swirl * dy) * 8;
            p.vy += f * (e.v + swirl * dx) * 8;
        }
        p.vx -= (p.vx * 6 + p.x * 11) * dt;
        p.vy -= (p.vy * 6 + p.y * 11) * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (Math.abs(p.x) + Math.abs(p.y) + Math.abs(p.vx) + Math.abs(p.vy) > .0005) stirring = true;
        else p.x = p.y = p.vx = p.vy = 0;
    }

    function carryWake({ path, wake }, dt) {
        for (let i = 0; i <= samples; i++) {
            const p = wake[i];
            distort(p, path[i * 2], path[i * 2 + 1], dt);
            const near = Math.min(1, Math.min(i, samples - i) / 18);
            path[i * 2] += p.x * near;
            path[i * 2 + 1] += p.y * near;
        }
    }

    function filaments({ path, index, hue, kind, scatter }) {
        const strands = kind ? 11 : 8;
        ctx.strokeStyle = hue;
        ctx.beginPath();
        for (let j = 0; j < strands; j++) {
            const offset = (j / (strands - 1) - .5) * scatter * 1.65;
            const phase = j * 2.4 + index + .53 * time;
            for (let n = 0; n <= samples; n++) {
                const u = n / samples;
                const wave = u * tau * 3 + phase;
                const x = path[n * 2] + offset * cos(wave);
                const y = path[n * 2 + 1] + offset * sin(wave + u * tau);
                if (n === 0) ctx.moveTo(cx + radius * x, cy + radius * y);
                else ctx.lineTo(cx + radius * x, cy + radius * y);
            }
        }
        ctx.lineWidth = .68;
        ctx.globalAlpha = .23;
        ctx.stroke();
        ctx.beginPath();
        for (let n = 0; n <= samples; n++)
            ctx.lineTo(cx + radius * path[n * 2], cy + radius * path[n * 2 + 1]);
        ctx.lineWidth = index % 3 === 0 ? 1.25 : .76;
        ctx.globalAlpha = .96;
        ctx.stroke();
        ctx.globalAlpha = 1;
    }

    function drawLane(band, dt) {
        const { path, grains, hue, weight } = band;
        ctx.beginPath();
        for (const p of grains) {
            p.u += dt * p.speed;
            if (p.u >= 1) p.u -= 1;
            const n = p.u * samples, i = (n | 0) * 2;
            const tx = path[i + 2] - path[i], ty = path[i + 3] - path[i + 1];
            const d = n - (n | 0);
            const x = path[i] + tx * d + p.size * cos(p.phase + p.u * tau * 3);
            const y = path[i + 1] + ty * d + p.size * sin(p.phase + p.u * tau * 2);
            const X = cx + radius * x;
            const Y = cy + radius * y;
            ctx.moveTo(X, Y);
            ctx.lineTo(X + tx * radius * p.tail, Y + ty * radius * p.tail);
        }
        ctx.lineWidth = weight;
        ctx.strokeStyle = hue;
        ctx.stroke();
    }

    function paint(bands, x, dt, moving) {
        if (Math.abs(x) >= width) return;
        ctx.save();
        ctx.translate(x, 0);
        const haze = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 1.55);
        haze.addColorStop(0, '#0f535b08');
        haze.addColorStop(.55, '#0967613b');
        haze.addColorStop(1, '#04645c00');
        ctx.fillStyle = haze;
        ctx.fillRect(0, 0, width, height);
        ctx.lineCap = 'round';
        ctx.globalCompositeOperation = 'lighter';
        for (const band of bands) {
            shape(band);
            if (moving) carryWake(band, dt);
            filaments(band);
            drawLane(band, dt);
        }
        ctx.restore();
    }

    function connect(spend, left, progress) {
        const y0 = (.19 + .64 * spend.vout / (rounds[spend.from - 1].outputs.length - 1)) * height;
        const y1 = (.19 + .64 * spend.vin / (rounds[spend.to - 1].inputs.length - 1)) * height;
        const x = t => left + (.834 + .372 * t) * width;
        const y = t => y0 + (y1 - y0) * t * t * (3 - 2 * t);
        const focus = !traced || traced === spend;
        ctx.strokeStyle = focus ? '#ffb566' : '#7cc6bd';
        ctx.globalAlpha = .68;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (let i = 0; i <= 42; i++) ctx.lineTo(x(i / 42), y(i / 42));
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = focus ? '#ffe4ba' : '#90f7ee';
        for (let n = 0; n < 36; n++) {
            const u = (n / 36 + progress * .87) % 1;
            const wave = 7 * sin(u * PI) * sin(13 * u + n * 2.4 + time * 6);
            ctx.fillRect(x(u), y(u) + wave - 1, n % 5 ? 2 : 5, 1.8);
        }
        const distance = Math.abs(x(.5) / width - .5);
        if (distance >= .27) return;
        ctx.globalAlpha = Math.min(1, (.27 - distance) * 12);
        const label = format(spend.value) + ' sats';
        ctx.font = '650 ' + Math.max(11, Math.min(15, width / 44)) + 'px Manrope, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(label, x(.5), Math.min(y0, y1) - 14);
        ctx.globalAlpha = 1;
    }

    function pan(dt, moving) {
        const { ghost, old, direction, spends, t } = trip;
        const c = cos(t * PI);
        const progress = .5 - c * (.29 + .21 * c * c);
        const out = -direction * progress * width * 1.04;
        const into = out + direction * width * 1.04;
        flow.style.transform = 'translateX(' + into + 'px)';
        ghost.style.transform = 'translateX(' + out + 'px)';
        canvas.parentElement.style.setProperty('--port-ink', Math.max(0, 1 - 4.5 * Math.min(progress, 1 - progress)));
        paint(old, out, dt, false);
        paint(lanes, into, dt, moving);
        ctx.globalCompositeOperation = 'lighter';
        for (const spend of spends) connect(spend, Math.min(out, into), direction * t + 1);
    }

    function render(dt) {
        time += dt;
        for (let i = eddies.length - 1; i >= 0; i--) {
            const e = eddies[i];
            e.strength *= exp(-4.3 * dt);
            e.x += e.u * dt * .38;
            e.y += e.v * dt * .38;
            if (e.strength < .02) eddies.splice(i, 1);
        }

        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.globalCompositeOperation = 'source-over';
        ctx.clearRect(0, 0, width + 1, height + 1);
        const moving = stirring || eddies.length;
        stirring = false;
        if (trip) pan(dt, moving);
        else paint(lanes, 0, dt, moving);

        blur.clearRect(0, 0, glow.width, glow.height);
        blur.drawImage(canvas, 0, 0, glow.width, glow.height);
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = .67;
        ctx.drawImage(glow, 0, 0, width, height);
        ctx.globalAlpha = 1;
    }

    function frame(now) {
        const dt = last ? Math.min((now - last) / 1000, .045) : 0;
        last = now;
        if (trip) {
            trip.t += dt * (queued ? 3.2 : 1) / hopSeconds;
            if (trip.t >= 1) endTrip();
        }
        render(dt);
        frameId = requestAnimationFrame(frame);
    }

    function schedule() {
        cancelAnimationFrame(frameId);
        last = 0;
        if (!paused && visible && !document.hidden) frameId = requestAnimationFrame(frame);
        else if (trip) {
            endTrip();
            render(0);
        }
        motion.setAttribute('aria-label', paused ? 'Play flow' : 'Pause flow');
        motion.querySelector('use').setAttribute('href', paused ? '#play' : '#pause');
        stirButton.hidden = paused;
        canvas.classList.toggle('still', paused);
        document.dispatchEvent(new CustomEvent('flowmotion', { detail: !paused }));
    }

    canvas.addEventListener('pointerdown', event => {
        if (paused || trip || !event.isPrimary) return;
        const box = canvas.getBoundingClientRect();
        pointer = { id: event.pointerId, x: (event.clientX - box.left - cx) / radius, y: (event.clientY - box.top - cy) / radius };
        canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', stir);
    canvas.addEventListener('lostpointercapture', () => { pointer = null; });
    stirButton.addEventListener('click', () => {
        if (paused) return;
        const x = .5 * cos(time), y = -.4 * sin(time);
        impulse(x, y, -.2, .28, .9);
        impulse(-x, -y, .2, -.28, .75);
    });
    motion.hidden = false;
    motion.addEventListener('click', () => {
        paused = !paused;
        schedule();
    });
    reduce.addEventListener('change', () => {
        paused = reduce.matches;
        schedule();
    });
    flow.hidden = picker.hidden = false;
    selectRound(2, links.find(l => l.from === 2 && l.vout === 0));
    buttons.forEach((button, i) => button.addEventListener('click', () => selectRound(i + 1)));
    picker.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const pos = buttons.indexOf(event.target);
        const target = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
            Math.min(buttons.length - 1, Math.max(0, pos + (event.key === 'ArrowLeft' ? -1 : 1)));
        buttons[target].focus({ preventScroll: true });
        buttons[target].click();
    });
    new ResizeObserver(resize).observe(canvas);
    new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        schedule();
    }).observe(canvas);
    document.addEventListener('visibilitychange', schedule);
    resize();
    schedule();
})();
