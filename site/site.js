(() => {
    const mast = document.querySelector('.mast');
    const links = document.getElementById('links');
    const toggle = document.getElementById('nav-toggle');
    const compact = matchMedia('(max-width: 720px)');

    function menu(open) {
        mast.classList.toggle('compact', compact.matches);
        toggle.hidden = !compact.matches;
        toggle.setAttribute('aria-expanded', String(open));
        toggle.querySelector('use').setAttribute('href', open ? '#close' : '#menu');
        links.hidden = compact.matches && !open;
    }

    toggle.addEventListener('click', () => {
        menu(links.hidden);
        if (!links.hidden) links.querySelector('a').focus({ preventScroll: true });
    });
    compact.addEventListener('change', () => menu(false));
    document.addEventListener('click', event => {
        if (compact.matches && !toggle.contains(event.target) && !links.hidden) menu(false);
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && compact.matches && !links.hidden) {
            menu(false);
            toggle.focus();
        }
    });
    document.addEventListener('focusin', event => {
        if (compact.matches && !links.hidden && !mast.contains(event.target)) menu(false);
    });
    menu(false);

    const list = document.getElementById('view-tabs');
    const tabs = Array.from(list.children);
    const panels = tabs.map(tab => document.querySelector(tab.hash));
    list.setAttribute('role', 'tablist');
    function activate(index, focus) {
        tabs.forEach((tab, i) => {
            tab.setAttribute('aria-selected', String(i === index));
            tab.tabIndex = i === index ? 0 : -1;
            panels[i].hidden = i !== index;
            if (i === index) panels[i].querySelector('img').loading = 'eager';
        });
        if (focus) tabs[index].focus({ preventScroll: true });
    }

    tabs.forEach((tab, i) => {
        const panel = panels[i];
        tab.id = 'show-' + panel.id;
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-controls', panel.id);
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', tab.id);
        panel.tabIndex = 0;
        tab.addEventListener('click', event => {
            event.preventDefault();
            activate(i, true);
        });
        tab.addEventListener('keydown', event => {
            const next = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i + tabs.length - 1) % tabs.length,
                Home: 0, End: tabs.length - 1, ' ': i }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            activate(next, true);
        });
    });
    const fromHash = () => tabs.findIndex(tab => tab.hash === location.hash);
    activate(Math.max(0, fromHash()), false);
    window.addEventListener('hashchange', () => {
        if (fromHash() >= 0) activate(fromHash(), false);
    });

    const dialog = document.getElementById('zoom');
    document.querySelectorAll('[data-zoom]').forEach(button => {
        button.addEventListener('click', event => {
            if (!dialog.showModal || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            const view = dialog.querySelector('img');
            const source = button.querySelector('img');
            view.alt = source.alt;
            view.src = source.src;
            dialog.showModal();
            dialog.scrollTo(0, 0);
        });
    });
    dialog.querySelector('button').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => {
        if (event.target === dialog) dialog.close();
    });

    const feedback = document.getElementById('feedback');
    let flash;
    document.querySelectorAll('[data-copy]').forEach(button => {
        button.hidden = false;
        button.addEventListener('click', async () => {
            const code = button.previousElementSibling;
            const glyph = button.querySelector('use');
            clearTimeout(flash);
            try {
                await navigator.clipboard.writeText(code.textContent);
                glyph.setAttribute('href', '#check');
                feedback.textContent = 'Copied to clipboard';
                setTimeout(() => glyph.setAttribute('href', '#copy'), 2000);
            } catch {
                getSelection().selectAllChildren(code);
                feedback.textContent = 'Text selected. Copy it from your browser menu.';
            }
            flash = setTimeout(() => { feedback.textContent = ''; }, 3100);
        });
    });
})();
