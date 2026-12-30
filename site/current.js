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
        lanes.push({ kind, index, hue, grains, weight, wake, path: new Float32Array(2 * (samples + 1)) });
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
        for (let i = 0; i < 6; i++) lane(-1, i, i === 4 ? '#fa935966' : '#45dcca5c', 532 * density, .032, .9);
        for (let i = 0; i < 4; i++) lane(1, i, i === 1 ? '#ffaf6278' : '#55f7db77', 780 * density, .04, 1);
    }

    function resize() {
        const box = canvas.getBoundingClientRect();
        width = box.width;
        height = box.height;
        scale = Math.min(1.75, devicePixelRatio || 1, 1800 / width);
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        glow.width = Math.ceil(width / 7);
        glow.height = Math.ceil(height / 7);
        const narrow = innerWidth <= 720;
        cx = width * (narrow ? .5 : .536);
        cy = height * (narrow ? .51 : .5);
        radius = Math.min(width * (narrow ? .303 : .27), height * .37);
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

    function shape({ kind, index: i, path }) {
        if (!kind) {
            for (let n = 0; n <= samples; n++) orbit(path, n * 2, n / samples * tau, i);
            return;
        }

        const f = i / (kind < 0 ? 5 : 3);
        const bend = .11 * sin(time * .31 + i);
        const end = kind < 0 ? 4.05 + f * .87 : 5.23 + .95 * f;
        orbit(path, 0, end, i + 5);
        orbit(path, 2, end + .02, i + 5);
        const ax = path[0], ay = path[1];
        const bx = ax + kind * (path[2] - ax) * 29, by = ay + kind * (path[3] - ay) * 29;
        const dx = kind * 2.44, dy = kind * (-1.03 + 1.57 * f + bend);
        const ex = kind * 1.12, ey = kind * (-1.05 + 1.61 * f + bend);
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
            path[i * 2] += p.x;
            path[i * 2 + 1] += p.y;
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
        ctx.globalAlpha = .44;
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
        const haze = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 1.55);
        haze.addColorStop(0, '#0f535b08');
        haze.addColorStop(.55, '#0967613b');
        haze.addColorStop(1, '#04645c00');
        ctx.fillStyle = haze;
        ctx.fillRect(0, 0, width, height);
        ctx.lineCap = 'round';
        ctx.globalCompositeOperation = 'lighter';
        const moving = stirring || eddies.length;
        stirring = false;
        for (const band of lanes) {
            shape(band);
            if (moving) carryWake(band, dt);
            filaments(band);
            drawLane(band, dt);
        }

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
        render(dt);
        frameId = requestAnimationFrame(frame);
    }

    function schedule() {
        cancelAnimationFrame(frameId);
        last = 0;
        if (!paused && visible && !document.hidden) frameId = requestAnimationFrame(frame);
        motion.setAttribute('aria-label', paused ? 'Play flow' : 'Pause flow');
        motion.querySelector('use').setAttribute('href', paused ? '#play' : '#pause');
        stirButton.hidden = paused;
        canvas.classList.toggle('still', paused);
    }

    canvas.addEventListener('pointerdown', event => {
        if (paused || !event.isPrimary) return;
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
    new ResizeObserver(resize).observe(canvas);
    new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        schedule();
    }).observe(canvas);
    document.addEventListener('visibilitychange', schedule);
    resize();
    schedule();
})();
