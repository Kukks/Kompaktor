(() => {
    'use strict';
    const tau = 2 * Math.PI;
    const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
    const lerp = (a, b, t) => a + t * (b - a);
    const palettes = {
        wallet: ['#8889ff', '#6fb8ff', '#49bddf', '#2be8ed', '#66ffb4', '#95a5c5'],
        rounds: ['#8274f5', '#ac8dff', '#c4afff', '#519bff', '#41e6fb', '#87ffdf'],
        activity: ['#46e9ad', '#20d5e0', '#7fe5ff', '#499aff', '#faad66', '#ffdd91'],
        cut: ['#1dd4df', '#75f8e6', '#6ee6ff', '#e3b2ff', '#fa8e8f', '#ffc489']
    };

    class VelocityField {
        constructor(w, h) {
            this.w = w;
            this.h = h;
            for (const k of ['u', 'v', 'oldU', 'oldV', 'div', 'p', 'goalU', 'goalV'])
                this[k] = new Float32Array(w * h);
            this.touch = null;
        }

        sample(a, x, y) {
            const w = this.w;
            x = clamp(x, 0, w - 1.001);
            y = clamp(y, 0, this.h - 1.001);
            const i = x | 0, j = y | 0, k = j * w + i;
            return lerp(lerp(a[k], a[k + 1], x - i), lerp(a[k + w], a[k + w + 1], x - i), y - j);
        }

        drive(t, power) {
            const { w, h, goalU: u, goalV: v } = this;
            for (let x = 0; x < w; x++) {
                const f = x / w;
                const wave = Math.sin(f * 9.2 - t * .8) * .55 + Math.cos(f * 16.3 + t * .43) * .24;
                for (let y = 0; y < h; y++) {
                    const k = x + w * y;
                    const d = y / h - .5;
                    const speed = (.099 + .037 * power) * w;
                    u[k] = speed * (1.22 - 1.48 * d * d);
                    v[k] = h * (.073 * wave - d * .07);
                }
            }

            // Counter-rotating jets give each inlet a moving shear layer.
            for (let j = 0; j < 8; j++) {
                const cx = w * ((j + .55) / 8 + .034 * Math.sin(t * .29 + j * 2.4));
                const cy = h * (.5 + .21 * Math.sin(j * 3.8 + t * .38));
                const r = h * (.19 + .038 * Math.cos(t * .63 + j));
                const force = (j % 2 ? 1 : -1) * (1.6 + power * 1.7);
                for (let y = 0; y < h; y++) {
                    for (let x = Math.max(0, Math.floor(cx - r * 2.5)); x < Math.min(w, cx + r * 2.5); x++) {
                        const dx = x - cx, dy = y - cy;
                        const f = force * Math.exp(-(dx * dx + dy * dy) / (r * r));
                        u[y * w + x] -= dy * f;
                        v[y * w + x] += dx * f;
                    }
                }
            }
        }

        step(dt, time, power) {
            this.drive(time, power);
            const { w, h, u, v, oldU, oldV, goalU, goalV, div, p } = this;
            oldU.set(u);
            oldV.set(v);
            const drag = 1 - Math.exp(-dt * 3.1);
            const point = this.touch;
            for (let y = 1; y < h - 1; y++) {
                for (let x = 1; x < w - 1; x++) {
                    const i = y * w + x, sx = x - dt * oldU[i], sy = y - dt * oldV[i];
                    u[i] = lerp(this.sample(oldU, sx, sy), goalU[i], drag);
                    v[i] = lerp(this.sample(oldV, sx, sy), goalV[i], drag);
                    if (point) {
                        const dx = x - point.x, dy = y - point.y;
                        const a = dt * point.life * Math.exp(-(dx * dx + dy * dy) / 44);
                        u[i] += (point.u - 33 * dy) * a;
                        v[i] += (point.v + 33 * dx) * a;
                    }
                }
            }
            if (point && (point.life -= dt * 1.75) <= 0) this.touch = null;
            for (let y = 0; y < h; y++) {
                u[y * w] = goalU[y * w];
                u[y * w + w - 1] = u[y * w + w - 2];
            }

            // Project the advected flow onto a divergence-free velocity field.
            for (let y = 1; y < h - 1; y++) {
                for (let i = y * w + 1; i < (y + 1) * w - 1; i++)
                    div[i] = .5 * (u[i + 1] - u[i - 1] + v[i + w] - v[i - w]);
            }
            p.fill(0);
            for (let j = 0; j < 10; j++) {
                for (let y = 1; y < h - 1; y++) {
                    for (let i = y * w + 1; i < (y + 1) * w - 1; i++)
                        p[i] = .25 * (p[i + 1] + p[i - 1] + p[i + w] + p[i - w] - div[i]);
                }
            }
            for (let y = 1; y < h - 1; y++) {
                for (let i = y * w + 1; i < (y + 1) * w - 1; i++) {
                    u[i] -= .5 * (p[i + 1] - p[i - 1]);
                    v[i] -= .5 * (p[i + w] - p[i - w]);
                }
            }
        }
    }

    class FlowScene {
        constructor(canvas, decorative = false) {
            this.canvas = canvas;
            this.ctx = canvas.getContext('2d', { alpha: false });
            this.field = new VelocityField(decorative ? 78 : 130, 44);
            this.frame = this.frame.bind(this);
            this.mode = 'wallet';
            this.time = 0;
            this.motion = matchMedia('(prefers-reduced-motion: reduce)');
            this.paused = this.motion.matches || localStorage.getItem('flow-motion') === 'off';
            this.level = 0;
            this.power = 0;
            this.heat = 0;
            this.raf = 0;
            this.clock = 0;
            this.color = palettes.wallet;
            this.glow = document.createElement('canvas');
            this.mist = document.createElement('canvas');
            this.particles = document.createElement('canvas');
            this.field.drive(0, 0);
            this.field.u.set(this.field.goalU);
            this.field.v.set(this.field.goalV);
            for (let i = 0; i < 6; i++) this.field.step(.025, 0, 0);
            new ResizeObserver(() => this.resize()).observe(canvas);
            new IntersectionObserver(([entry]) => {
                this.visible = entry.isIntersecting;
                this.schedule();
            }).observe(canvas);
            document.addEventListener('visibilitychange', () => this.schedule());
            this.motion.addEventListener('change', () => this.pause(this.motion.matches || localStorage.getItem('flow-motion') === 'off'));
            if (!decorative) {
                canvas.addEventListener('pointermove', e => this.stir(e));
                canvas.addEventListener('pointerdown', e => this.stir(e));
            }
        }

        resize() {
            const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
            if (w < 2 || h < 2 || w === this.w && h === this.h) return;
            this.w = w;
            this.h = h;
            this.ratio = Math.min(devicePixelRatio || 1, 2, 2000 / w);
            for (const c of [this.canvas, this.particles]) {
                c.width = Math.round(w * this.ratio);
                c.height = Math.round(h * this.ratio);
            }
            this.glow.width = Math.ceil(w / 5);
            this.glow.height = Math.ceil(h / 5);
            this.mist.width = Math.ceil(w / 19);
            this.mist.height = Math.ceil(h / 19);
            this.count = Math.round(clamp(w * h / 20, 6000, 24500));
            this.budget = this.count;
            this.seed();
            this.draw(0);
            this.schedule();
        }

        seed() {
            const pts = new Float32Array(this.count * 6);
            let seed = 19373;
            const rand = () => (seed = Math.imul(48271, seed) >>> 0) / 4294967296;
            for (let i = 0; i < pts.length; i += 6) {
                pts[i] = rand();
                pts[i + 1] = .5 + (rand() - .5) * .83;
                pts[i + 2] = rand();
                pts[i + 3] = rand();
                pts[i + 4] = rand() * 2 - 1;
                pts[i + 5] = rand();
            }
            this.pts = pts;
        }

        update(data) {
            const was = this.data;
            this.data = data;
            this.mode = data.mode;
            this.color = palettes[this.mode];
            this.level = data.power;
            if (was && was.key !== data.key) this.heat = 1;
            if (this.paused) this.power = data.power;
            if (this.w && (!was || was.key !== data.key || was.mode !== data.mode)) this.draw(0);
            this.schedule();
        }

        pause(value) {
            this.paused = value;
            this.canvas.dispatchEvent(new CustomEvent('motion', { detail: value }));
            this.schedule();
        }

        schedule() {
            if (this.raf) cancelAnimationFrame(this.raf);
            this.raf = 0;
            this.clock = 0;
            if (this.visible && this.w && !this.paused && !document.hidden)
                this.raf = requestAnimationFrame(this.frame);
        }

        frame(now) {
            if (!this.visible || this.paused || document.hidden) return;
            this.raf = requestAnimationFrame(this.frame);
            const elapsed = this.clock ? now - this.clock : 16;
            if (elapsed < 14) return;
            this.clock = now;
            const dt = Math.min(elapsed / 1000, .05);
            const start = performance.now();
            this.time += dt;
            this.heat = Math.max(0, this.heat - dt * .34);
            this.power += (this.level - this.power) * Math.min(1, dt * 2);
            this.field.step(dt, this.time, this.power + this.heat * .35);
            this.draw(dt);
            const cost = performance.now() - start;
            if (cost > 20) this.budget = Math.max(3600, this.budget - 450);
            if (cost < 10) this.budget = Math.min(this.count, this.budget + 90);
        }

        stir(e) {
            if (this.paused || !e.isPrimary) return;
            const rect = this.canvas.getBoundingClientRect();
            const x = (e.clientX - rect.left) / rect.width;
            const y = (e.clientY - rect.top) / rect.height;
            this.field.touch = {
                x: x * this.field.w, y: y * this.field.h, life: 1,
                u: clamp(e.movementX * 5, -140, 140), v: clamp(e.movementY * 6, -145, 145)
            };
        }

        project(s, y, lane, spread, radial) {
            const t = this.time, w = this.w, h = this.h;
            const x = (s - .5) * w / h;
            const r = Math.abs(s - .5) * 2;
            const twist = 5.3 * s + t * .19 + lane * 1.48;
            const lean = Math.sin(s * 7.6 - t * .16 + .3);
            const split = this.mode === 'cut' ? Math.min(1, this.data.share) : 0;
            const fold = .84 - .36 * Math.sin(s * 7.4 + t * .2);
            const bin = s * 79;
            const height = this.mode === 'activity'
                ? lerp(this.profile[bin | 0], this.profile[Math.min(79, (bin | 0) + 1)], bin % 1) : 1;
            const band = .38 * lane * Math.cos(twist) + .19 * Math.sin(twist * 1.7 + lane * 2);
            const shift = Math.sin(s * 10 - t * .45 + lane * 4);
            const curve = (.15 * lean + .043 * shift) * (.44 + .55 * r);
            const dye = band * (.29 + .48 * r) + (y - .5) * spread * fold;
            const bypass = this.mode === 'cut' && radial < split;
            const dy = bypass ? dye * .18 - .342 + .024 * Math.sin(s * 14 - t) : curve + dye * height;
            const rr = x * x + dy * dy + .00001;
            const strength = this.mode === 'cut' ? 1.6 : 1.93;
            const rotation = bypass ? 0 : (strength + this.power * .45 + .22 * Math.sin(t * .41)) * Math.exp(-rr * 6.1);
            const scale = bypass ? 1 : Math.sqrt(1 + this.radius * this.radius / rr);
            const a = Math.cos(rotation), b = Math.sin(rotation);
            this.px = w * .5 + (a * x - b * dy) * h * scale;
            this.py = h * .5 + (b * x + a * dy) * h * scale;
            if (this.ports) {
                const end = clamp((r - .16) / .84, 0, 1);
                const weight = end * end * (3 - 2 * end);
                const count = this.ports[s < .5 ? 0 : 1];
                const index = Math.floor((this.strand + .5) * count / 12);
                this.px = lerp(this.px, w * (.065 + .87 * s), weight);
                this.py = lerp(this.py, this.portY(index, count) + (y - .5) * h * .031, weight);
            }
            this.depth = .5 + .5 * Math.sin(twist + lane);
        }

        draw(dt) {
            const { w, h, field, ctx, pts: p, particles, glow, mist, ratio, color } = this;
            this.radius = clamp((w < 510 ? 43 : 54) / h, .13, .205);
            const t = this.time;
            const pulse = this.heat;
            const speed = (.51 + this.power * .57 + .13 * pulse) * dt;
            const g = particles.getContext('2d');
            g.setTransform(ratio, 0, 0, ratio, 0, 0);
            g.globalCompositeOperation = 'source-over';
            const decay = dt ? 1 - Math.exp(-dt * 19) : 1;
            g.globalCompositeOperation = 'destination-out';
            g.fillStyle = '#000';
            g.globalAlpha = decay;
            g.fillRect(0, 0, w, h);
            g.globalCompositeOperation = 'lighter';
            const count = this.budget, bright = clamp(this.count / count, 1, 2.4);
            const channels = this.data?.lanes;
            const density = this.data?.empty ? .29 : 1;
            const share = this.mode === 'cut' ? this.data.share : 0;
            if (this.mode === 'activity') this.profile = this.data.profile;
            const rows = 12;
            const tx = this.data?.transaction;
            this.ports = tx && [Math.min(12, tx.inputs), Math.min(12, tx.outputs)];
            let ribbon;
            if (this.ports) {
                ribbon = g.createLinearGradient(0, 0, w, 0);
                ribbon.addColorStop(0, tx.inputs ? '#ba9bff' : '#ba9bff00');
                ribbon.addColorStop(.31, tx.inputs ? '#9880ff' : '#9880ff00');
                ribbon.addColorStop(.50, '#5eb9ff');
                ribbon.addColorStop(.69, tx.outputs ? '#59eee0' : '#59eee000');
                ribbon.addColorStop(1, tx.outputs ? '#86ffde' : '#86ffde00');
            }
            g.lineWidth = .7;
            if (share > 0) {
                g.strokeStyle = color[5];
                g.globalAlpha = decay * (.38 + share * .45);
                g.beginPath();
                for (let n = 0; n <= 94; n++) {
                    this.project(n / 94, .5, 0, 0, 0);
                    g.lineTo(this.px, this.py);
                }
                g.stroke();
            }
            for (let j = 0; j < rows; j++) {
                const lane = 2 * j / (rows - 1) - 1;
                this.strand = j;
                g.strokeStyle = ribbon || color[channels?.[j] ?? j >> 1];
                for (let k = -2; k <= 2; k++) {
                    g.beginPath();
                    g.globalAlpha = (k ? .14 : .36) * density * decay;
                    for (let n = 0; n <= 94; n++) {
                        const s = n / 94;
                        const swirl = field.sample(field.v, s * field.w, (.5 + lane * .28 + k * .023) * field.h);
                        const y = .5 + k * .074 + .16 * Math.sin(s * 14 + j + k * .46 - t * .8);
                        this.project(s, y + swirl / field.h * .24, lane + .128 * swirl / field.h, .102, 1);
                        g.lineTo(this.px, this.py);
                    }
                    g.stroke();
                }
            }
            for (let j = 0; j < rows; j++) {
                const lane = (j / (rows - 1) - .5) * 2;
                const ink = channels?.[j] ?? Math.floor(j / 2);
                this.strand = j;
                const shade = ribbon || color[ink];
                g.fillStyle = shade;
                const base = decay * clamp((.24 + .18 * (j % 3) + this.power * .095) * bright * density, .12, .92);
                let passing = false;
                const thread = .017 + .017 * (j % 4) + .008 * Math.cos(t * .32 + j);
                for (let i = j * 6; i < count * 6; i += rows * 6) {
                    let s = p[i], y = p[i + 1];
                    const speedAt = field.sample(field.u, s * field.w, y * field.h);
                    s += speed * (speedAt / field.w) * (.64 + p[i + 2] * .64);
                    y += speed * field.sample(field.v, s * field.w, y * field.h) / field.h;
                    if (s > 1 || s < 0 || y < -.1 || y > 1.1) {
                        s = s > 1 ? s - 1 : .001;
                        y = .085 + .83 * p[i + 5];
                    }
                    p[i] = s;
                    p[i + 1] = y;
                    const fuzzy = p[i + 3] < .15;
                    const spread = fuzzy ? .73 : thread + p[i + 2] * p[i + 2] * .26;
                    const swirl = field.sample(field.v, s * field.w, (.5 + lane * .28) * field.h) / field.h;
                    this.project(s, y, lane + .128 * swirl, spread, p[i + 4] * .5 + .5);
                    if (share > 0 && passing !== (p[i + 4] * .5 + .5 < share)) {
                        passing = !passing;
                        g.fillStyle = passing ? color[j % 2 + 4] : shade;
                    }
                    const x = this.px, yy = this.py;
                    if (x < 0 || x > w || yy < 0 || yy > h) continue;
                    const fade = Math.min(1, x / (w * .084), (w - x) / (w * .084), yy / (h * .17), (h - yy) / (h * .17));
                    const glint = p[i + 3] > .977;
                    const size = glint ? 1.25 + .8 * p[i + 2] : .52 + .72 * p[i + 3];
                    const emission = base * (.62 + this.depth * .66) * (fuzzy ? .51 : 1);
                    g.globalAlpha = Math.min(1, (glint ? .48 * Math.sqrt(decay) : emission) * fade);
                    g.fillRect(x, yy, size, size);
                }
            }

            g.globalAlpha = 1;
            const small = glow.getContext('2d'), blur = mist.getContext('2d');
            small.clearRect(0, 0, glow.width, glow.height);
            small.drawImage(particles, 0, 0, glow.width, glow.height);
            blur.clearRect(0, 0, mist.width, mist.height);
            blur.drawImage(glow, 0, 0, mist.width, mist.height);
            ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
            ctx.globalCompositeOperation = 'source-over';
            ctx.fillStyle = '#080d16';
            ctx.fillRect(0, 0, w, h);
            ctx.fillStyle = '#1f2c3b';
            for (let y = h / 2 % 23; y < h; y += 23)
                for (let x = w / 2 % 23; x < w; x += 23) ctx.fillRect(x, y, 1, 1);
            ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = .78;
            ctx.drawImage(mist, 0, 0, w, h);
            ctx.drawImage(glow, 0, 0, w, h);
            ctx.globalAlpha = 1;
            ctx.drawImage(particles, 0, 0, w, h);
            ctx.globalCompositeOperation = 'source-over';
            this.orbit(ctx, t);
            this.drawCore(ctx);
            if (tx) this.drawPorts(ctx, tx);
        }

        portY(index, count) {
            return this.h * (count < 2 ? .5 : .22 + .59 * index / (count - 1));
        }

        drawPorts(ctx, tx) {
            ctx.save();
            ctx.font = '600 ' + (this.w < 480 ? 12 : 14) + 'px system-ui, sans-serif';
            ctx.lineWidth = 1.4;
            this.ports.forEach((count, side) => {
                const x = this.w * (side ? .935 : .065);
                const n = side ? tx.outputs : tx.inputs;
                const ink = side ? '#83fce2' : '#cbb4ff';
                ctx.fillStyle = ink;
                ctx.textAlign = side ? 'right' : 'left';
                ctx.fillText(n.toLocaleString() + (side ? ' output' : ' input') + (n === 1 ? '' : 's'), x, this.h * .116);
                const size = clamp(this.h * .21 / Math.max(1, count), 2.8, 5);
                for (let i = 0; i < count; i++) {
                    const y = this.portY(i, count);
                    ctx.strokeStyle = ink;
                    ctx.fillStyle = '#090e18';
                    ctx.beginPath();
                    ctx.arc(x, y, size + 2, 0, tau);
                    ctx.fill();
                    ctx.stroke();
                    ctx.fillStyle = ink;
                    ctx.beginPath();
                    ctx.arc(x, y, size * .5, 0, tau);
                    ctx.fill();
                    const dx = x + (side ? -1 : 1) * (size + 10);
                    ctx.beginPath();
                    ctx.moveTo(dx - 2.5, y - 3);
                    ctx.lineTo(dx + 1, y);
                    ctx.lineTo(dx - 2.5, y + 3);
                    ctx.stroke();
                }
            });
            ctx.restore();
        }

        orbit(ctx, t) {
            const r = this.radius * this.h;
            const speed = .46 + .8 * this.power;
            for (let i = 0; i < 9; i++) {
                const a = t * speed * (i % 3 + .24) + i * 2.1;
                const rr = r + 2 + i * .94;
                ctx.lineWidth = i % 2 ? .4 : .8;
                ctx.strokeStyle = this.color[this.data?.lanes?.[i] ?? i % 6] + (i % 2 ? '58' : '9b');
                ctx.beginPath();
                ctx.arc(this.w / 2, this.h / 2, rr, a, a + .6 + .4 * (i % 5));
                ctx.stroke();
            }
        }

        drawCore(ctx) {
            const cx = this.w * .5, cy = this.h * .5, r = this.radius * this.h;
            ctx.fillStyle = '#090e18';
            ctx.strokeStyle = '#bddaff39';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, tau);
            ctx.fill();
            ctx.stroke();
            ctx.strokeStyle = '#d1fff1a0';
            ctx.beginPath();
            for (let i = 0; i < 60; i++) {
                const a = i / 60 * tau, c = Math.cos(a), s = Math.sin(a);
                const len = i % 5 ? 2 : 5;
                ctx.moveTo(cx + (r - 3) * c, cy + (r - 3) * s);
                ctx.lineTo(cx + (r - 3 - len) * c, cy + (r - 3 - len) * s);
            }
            ctx.stroke();
        }
    }

    window.FlowScene = FlowScene;
})();
