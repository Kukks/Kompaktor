(() => {
    'use strict';
    const get = id => document.getElementById(id);
    const panel = get('flowPanel'), theatre = get('flowTheatre');
    const scene = new FlowScene(get('flowCanvas'));
    const welcome = new FlowScene(get('setupCanvas'), true);
    const number = n => n == null ? '—' : n.toLocaleString();
    const sats = n => n == null ? '—' : number(n) + (n === 1 ? ' sat' : ' sats');
    const total = (items, key) => items.reduce((sum, item) => sum + item[key], 0);
    const scale = n => Math.min(1, Math.log2(Math.max(0, n) + 1) / 8);
    const phaseName = s => s.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
    const set = (id, value) => {
        if (get(id).textContent !== value) get(id).textContent = value;
    };
    const icon = (button, name, label) => {
        button.setAttribute('aria-label', label);
        button.title = label;
        button.querySelector('use').setAttribute('href', '#i-' + name);
    };
    const legend = {
        wallet: [['#8bb2ff', '1'], ['#4edfed', '2–9'], ['#7df6ba', '10+']],
        rounds: [['#bda3ff', 'Inputs'], ['#6df1ec', 'Outputs']],
        activity: [['#72d8ff', 'Volume per hour']],
        cut: [['#6cf1ea', 'Interactive'], ['#ffb878', 'Matched']]
    };
    const guides = {
        wallet: ['Coins and anonymity sets',
            'Each coin contributes to the current in proportion to its value. Blue, cyan and mint indicate its raw anonymity set. Gray marks coins awaiting a score.',
            'Use the arrows to inspect each coin. The wallet estimates its raw anonymity set from participation in past CoinJoins, using the input count when participant counts are unavailable. This is not a count of independent people or a guarantee of privacy.'],
        rounds: ['Follow a CoinJoin',
            'Bitcoin inputs enter on the left. New outputs leave on the right. Each dot stands for a coin, grouped into at most 12 streams per side. The current shows the whole transaction without pairing senders and recipients.',
            'Use the arrows to review up to 50 wallet rounds. A connection means your wallet recorded the same coin as an output in one round and an input in another. The amount is the value of those coins.',
            'Round numbers are local to this wallet. The largest set counts outputs with the same value. Your active round or a live coordinator round appears first.'],
        activity: ['Activity and throughput',
            'Each bar covers one hour, ending with the past 60 minutes. Slide across the bars to inspect that hour. The height of the current follows hourly output volume.',
            'Volume includes every output in completed CoinJoins this wallet joined. Throughput is the volume in the most recent hour. Other wallet transfers are listed under Transactions.'],
        cut: ['Cut-through',
            'For each completed round, we compare interactive payments this wallet received and sent. The smaller total is the estimated amount passed through in that round. The orange stream shows the matched share of the larger all-time total.',
            'No payments are matched across rounds. This estimate cannot trace individual funds. Consolidation counts the decrease in wallet coins only in rounds with more wallet inputs than outputs.']
    };
    let view = 'wallet', selected, snapshot, active, coordinator, delayed, loading, checking;
    let hour = 23, roundNumber;

    function motion(scene, button) {
        const update = () => icon(button, scene.paused ? 'play' : 'pause',
            scene.paused ? 'Play animation' : 'Pause animation');
        scene.canvas.addEventListener('motion', update);
        button.onclick = () => {
            const paused = !scene.paused;
            localStorage.setItem('flow-motion', paused ? 'off' : 'on');
            welcome.pause(paused);
            scene.pause(paused);
        };
        update();
    }
    motion(scene, get('flowMotion'));
    motion(welcome, get('setupMotion'));

    function coins(data) {
        const list = data.coins;
        const i = Math.max(0, list.findIndex(c => c.id === selected));
        const coin = list[i];
        selected = coin?.id;
        const amount = total(list, 'amountSat');
        const mixed = total(list.filter(c => c.isCoinJoinOutput), 'amountSat');
        const share = amount ? mixed / amount : 0;
        const lanes = [];
        let current = 0, edge = list[0]?.amountSat ?? 0;
        for (let j = 0; j < 12 && list.length; j++) {
            while (edge < amount * (j + .5) / 12 && current < list.length - 1)
                edge += list[++current].amountSat;
            const score = list[current].rawAnonSet;
            lanes.push(score == null ? 5 : score >= 10 ? 4 : score >= 2 ? 2 + j % 2 : j % 2);
        }
        const state = coin && [coin.isCoinJoinOutput ? 'Mixed' : 'Unmixed',
            coin.pending && 'Pending', coin.isFrozen && 'Frozen'].filter(Boolean).join(' · ');
        return {
            value: number(coin?.rawAnonSet), unit: 'Anon set', lanes: lanes.length ? lanes : undefined,
            focus: coin ? 'Coin ' + number(i + 1) + ' of ' + number(list.length) + '  ·  ' + state : 'No unspent coins',
            readings: [['Coin value', sats(coin?.amountSat)], ['CoinJoins for coin', number(coin?.coinJoinCount)],
                ['Balance mixed', amount ? (share * 100).toLocaleString(undefined, {maximumFractionDigits: 1}) + '%' : '—'],
                ['Frozen coins', number(list.filter(c => c.isFrozen).length)]],
            power: .32 * scale(list.length) + .28 * scale(coin?.rawAnonSet || 0) + .2 * share + (active?.activeRoundPhase ? .2 : 0),
            key: [selected, amount, mixed, coin?.rawAnonSet, active?.activeRoundPhase, ...lanes], empty: !list.length
        };
    }

    function mixing(data) {
        const own = active?.running && active.activeRoundPhase && active.activeRoundFlow;
        const local = coordinator?.rounds?.find(r => r.inputCount);
        const current = own || local?.flow;
        const history = data.history || [];
        const picked = history.find(r => r.number === roundNumber);
        const live = !picked && current;
        const previous = !live && (picked || data.latest);
        const phase = own ? active.activeRoundPhase : local?.status;
        const inputs = live?.inputCount ?? previous?.totalInputCount;
        const outputs = live?.outputCount ?? previous?.totalOutputCount;
        const value = live?.maxAnonSet ?? previous?.maxAnonSet;
        const volume = live?.outputVolumeSats ?? previous?.volumeSats;
        const focus = live ? (own ? 'Your round' : 'Local coordinator') + ' · ' + phaseName(phase) : previous ?
            (previous.number ? 'Round ' + number(previous.number) : 'Last wallet round') + ' · ' + formatDate(previous.createdAt) :
            'No round yet';
        const signatures = live ? live.signatureCount ?? local?.signatureCount : 0;
        const n = previous?.number;
        const links = (data.connections || []).filter(l => l.from === n || l.to === n);
        return {
            value: n ? '#' + number(n) : live ? '₿' : '—', unit: 'CoinJoin', focus,
            transaction: previous || live ? { inputs: inputs || 0, outputs: outputs || 0 } : null,
            links, n, current: !!current, live: !!live,
            readings: [['Largest set', number(value)], [live ? 'Signatures' : 'Your inputs', number(live ? signatures : previous?.ourInputCount)],
                [live ? 'Input volume' : 'Your outputs', live ? sats(live.inputVolumeSats) : number(previous?.ourOutputCount)],
                ['Output volume', sats(volume)]],
            power: .55 * scale((inputs || 0) + (outputs || 0)) + .3 * scale(signatures || 0) + (live ? .15 : 0),
            key: [n, phase, inputs, outputs, volume, signatures, previous?.createdAt], empty: !live && !previous
        };
    }

    let slide;

    function stopSlide() {
        if (!slide) return;
        slide.enter.cancel();
        slide.exit.cancel();
        slide.outgoing.remove();
        slide = undefined;
    }

    function visitRound(n, direction) {
        stopSlide();
        const screen = scene.canvas.closest('.flow-screen');
        const move = screen && screen.animate && scene.visible && !scene.paused && !scene.motion.matches;
        const outgoing = move && screen.cloneNode(true);
        if (outgoing) {
            outgoing.inert = true;
            outgoing.setAttribute('aria-hidden', 'true');
            outgoing.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
            outgoing.querySelector('canvas').getContext('2d').drawImage(scene.canvas, 0, 0);
            screen.after(outgoing);
        }
        roundNumber = n;
        render();
        if (!outgoing) return;
        const options = { duration: 720, easing: 'cubic-bezier(.44,0,.18,1)' };
        const shifted = d => ({ transform: 'translateX(' + d * 100 + '%)', opacity: .4 });
        const rest = { transform: 'translateX(0)', opacity: 1 };
        const enter = screen.animate([shifted(direction), rest], options);
        const exit = outgoing.animate([rest, shifted(-direction)], { ...options, fill: 'forwards' });
        slide = { outgoing, enter, exit };
        exit.onfinish = () => { if (slide?.exit === exit) stopSlide(); };
    }

    scene.canvas.addEventListener('motion', stopSlide);

    function showLinks(visual) {
        const list = get('flowLinks');
        list.hidden = view !== 'rounds' || !visual.links || visual.live ||
            (!visual.links.length && !visual.current);
        if (list.hidden) return;
        const key = JSON.stringify([visual.n, visual.links, visual.current]);
        if (key === list.dataset.links) return;
        list.dataset.links = key;
        list.replaceChildren();
        const jump = (n, label, amount) => {
            const button = document.createElement('button');
            button.textContent = label;
            if (amount) {
                const span = document.createElement('span');
                span.textContent = amount;
                button.append(span);
            }
            button.onclick = () => {
                visitRound(n, n == null || n > visual.n ? 1 : -1);
                get('flowFocus').focus({ preventScroll: true });
            };
            list.append(button);
        };
        for (const l of visual.links) {
            const incoming = l.to === visual.n;
            jump(incoming ? l.from : l.to,
                incoming ? '← From round ' + number(l.from) : 'Into round ' + number(l.to) + ' →',
                number(l.coins) + (l.coins === 1 ? ' coin' : ' coins') + ' · ' + sats(l.sats));
        }
        if (visual.current) jump(undefined, 'Live round');
    }

    function activity(data) {
        const h = data.hours[hour];
        const max = Math.max(1, ...data.hours.map(x => x.volumeSats));
        const levels = data.hours.map(x => Math.sqrt(x.volumeSats / max));
        const profile = Array.from({length: 80}, (_, j) => {
            const p = j * 23 / 79, i = Math.floor(p);
            return .45 + .9 * (levels[i] + (levels[Math.min(i + 1, 23)] - levels[i]) * (p - i));
        });
        const focus = hour === 23 ? 'Last 60 min' : (23 - hour) + '–' + (24 - hour) + ' hours ago';
        get('flowHour').setAttribute('aria-valuetext', focus + ', ' + sats(h.volumeSats) + ', ' + h.rounds + ' rounds');
        const bars = get('hourBars');
        levels.forEach((v, i) => {
            const bar = bars.children[i] || bars.appendChild(document.createElement('i'));
            bar.style.height = Math.max(4, v * 100) + '%';
            bar.classList.toggle('picked', i === hour);
        });
        return {
            value: number(h.rounds), unit: h.rounds === 1 ? 'Round' : 'Rounds', profile, focus,
            readings: [['Selected hour', sats(h.volumeSats)], ['Throughput', number(data.hours[23].volumeSats) + ' sat/h'],
                ['24h volume', sats(total(data.hours, 'volumeSats'))], ['24h rounds', number(total(data.hours, 'rounds'))]],
            power: .42 * levels[hour] + .58 * scale(data.hours[23].rounds),
            key: [hour, ...levels, h.volumeSats], empty: !total(data.hours, 'rounds')
        };
    }

    function cut(data) {
        const share = data.matchedSats / Math.max(data.inboundSats, data.outboundSats, 1);
        return {
            value: number(data.matchedRounds), unit: 'Matched',
            focus: 'Same-round payments · All time',
            readings: [['Received', sats(data.inboundSats)], ['Sent', sats(data.outboundSats)],
                ['Passed through · est.', sats(data.matchedSats)], ['Matched rounds', number(data.matchedRounds) + ' of ' + number(data.completedRounds)]],
            lanes: Array.from({length: 12}, (_, i) => i % 3), share, power: .65 * share + .35 * scale(data.matchedRounds),
            key: [data.inboundSats, data.outboundSats, data.matchedSats],
            empty: !data.inboundSats && !data.outboundSats
        };
    }

    function render() {
        const ready = !!snapshot && !requiresElectrum;
        const visual = ready ? ({wallet: coins, rounds: mixing, activity, cut})[view](snapshot) : {
            empty: true, power: 0, key: ['offline'], value: '—', unit: 'No data',
            focus: requiresElectrum ? 'Waiting for Electrum setup' : 'Flow unavailable · Refresh to retry'
        };
        set('flowValue', visual.value);
        set('flowUnit', visual.unit);
        set('flowFocus', visual.focus);
        get('flowValue').classList.toggle('compact', visual.value.length > 3);
        const previous = get('flowPrevious'), next = get('flowNext');
        const rounds = view === 'rounds';
        const count = ready && rounds ? (snapshot.history?.length || 0) + Number(visual.current) : 0;
        previous.hidden = next.hidden = !ready || (view === 'wallet' ? snapshot.coins.length : count) < 2;
        previous.setAttribute('aria-label', rounds ? 'Previous round' : 'Previous coin');
        next.setAttribute('aria-label', rounds ? 'Next round' : 'Next coin');
        showLinks(visual);
        get('flowTimeline').hidden = !ready || view !== 'activity';
        const separate = get('flowConsolidation');
        separate.hidden = !ready || view !== 'cut';
        if (!separate.hidden) {
            const n = snapshot.consolidatedCoins, rounds = snapshot.consolidationRounds;
            set('flowConsolidation', 'Consolidation  ·  ' + number(n) + (n === 1 ? ' fewer coin' : ' fewer coins') +
                ' across ' + number(rounds) + (rounds === 1 ? ' round' : ' rounds'));
        }
        const strip = get('flowReadings');
        strip.hidden = !ready;
        if (ready) visual.readings.forEach(([label, amount], i) => {
            const row = strip.children[i];
            row.firstElementChild.textContent = label;
            row.lastElementChild.textContent = amount;
        });

        const key = [view, ...visual.key].join('|');
        if (key !== scene.data?.key) scene.update({ ...visual, mode: view, key });
    }

    function choose(mode) {
        stopSlide();
        if (mode === 'rounds') roundNumber = undefined;
        view = mode;
        for (const b of panel.querySelectorAll('[data-view]'))
            b.setAttribute('aria-pressed', b.dataset.view === mode);
        get('flowLegend').replaceChildren(...legend[mode].map(([color, label]) => {
            const item = document.createElement('span');
            item.style.setProperty('--swatch', color);
            item.textContent = label;
            return item;
        }));
        panel.dataset.mode = mode;
        if (snapshot !== undefined) render();
    }

    function step(direction) {
        if (view === 'rounds' && snapshot) {
            const list = (snapshot.history || []).map(r => r.number);
            if (scene.data.current) list.unshift(undefined);
            if (!list.length) return;
            const i = Math.max(0, list.indexOf(roundNumber));
            visitRound(list[(i - direction + list.length) % list.length], direction);
            return;
        }
        const list = snapshot?.coins;
        if (!list?.length) return;
        const i = list.findIndex(c => c.id === selected);
        selected = list[(i + direction + list.length) % list.length].id;
        render();
    }

    panel.querySelectorAll('[data-view]').forEach(b => b.onclick = () => choose(b.dataset.view));
    panel.addEventListener('keydown', e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' || e.target.tagName === 'INPUT') return;
        e.preventDefault();
        const d = e.key === 'ArrowLeft' ? -1 : 1;
        if (e.target.dataset.view) {
            const buttons = [...panel.querySelectorAll('[data-view]')];
            const next = buttons[(buttons.indexOf(e.target) + d + buttons.length) % buttons.length];
            next.focus();
            next.click();
        } else if (view === 'wallet' || view === 'rounds') step(d);
    });
    get('flowPrevious').onclick = () => step(-1);
    get('flowNext').onclick = () => step(1);
    get('flowHour').oninput = e => {
        hour = e.target.valueAsNumber;
        render();
    };
    get('flowExplain').onclick = () => {
        const [title, ...help] = guides[view];
        set('flowTitle', title);
        get('flowGuide').replaceChildren(...help.map(text => {
            const p = document.createElement('p');
            p.textContent = text;
            return p;
        }));
        get('flowHelp').showModal();
    };
    const expand = get('flowExpand');
    const home = panel.parentElement;
    expand.onclick = () => {
        if (theatre.open) return theatre.close();
        theatre.append(panel);
        icon(expand, 'close', 'Close visualization');
        theatre.showModal();
        expand.focus();
    };
    theatre.onclose = () => {
        home.append(panel);
        icon(expand, 'expand', 'Expand visualization');
        expand.focus({ preventScroll: true });
    };
    choose(view);

    function rounds() {
        if (checking) return checking;
        checking = fetchJson('/api/coordinator/stats').then(data => {
            coordinator = data;
            if (view === 'rounds' && snapshot) render();
        }).finally(() => checking = null);
        return checking;
    }

    function refresh() {
        clearTimeout(delayed);
        if (loading) {
            loading.then(schedule);
            return loading;
        }
        loading = Promise.all([fetchJson('/api/dashboard/flow'), rounds()]).then(([data]) => {
            snapshot = data?.hours?.length === 24 && Array.isArray(data.coins) ? data : null;
            render();
        }).finally(() => loading = null);
        return loading;
    }

    function schedule() {
        clearTimeout(delayed);
        delayed = setTimeout(() => {
            if (activeTab === 'overview' && !document.hidden) refresh();
        }, 350);
    }

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && snapshot !== undefined) schedule();
    });
    setInterval(() => {
        if (snapshot !== undefined && view === 'activity') schedule();
    }, 60000);
    window.walletFlow = {
        refresh, schedule, rounds,
        mixing(data) {
            active = data;
            if (snapshot) render();
        }
    };
})();
