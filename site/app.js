const root = document.documentElement;

function save(key, value) {
	try {
		localStorage.setItem(key, value);
	} catch {
		/* private browsing: lasts for this visit */
	}
}

// One permission request, shown in several places: an answer in any of them is
// the answer in all of them. style.css shows each `data-when` for its state.
let tests;
function answer(state, from) {
	clearTimeout(tests);
	root.dataset.request = state;
	if (state === 'running') tests = setTimeout(() => answer('allowed', from), 1600);
	const next = [...from.querySelectorAll('[data-when~="' + state + '"]')].find(
		(el) => el.hasAttribute('tabindex') || el.matches('.approval')
	);
	const target = next?.matches('.approval') ? next.querySelector('button') : next;
	// The button just pressed is hidden now: keep the keyboard's place.
	if (from.contains(document.activeElement) || document.activeElement === document.body)
		target?.focus({ preventScroll: true });
}
for (const button of document.querySelectorAll('[data-decide]')) {
	const from = button.closest('.chat, .phone');
	button.addEventListener('click', () => answer(button.dataset.decide, from));
}

for (const button of document.querySelectorAll('[data-view-to]')) {
	button.addEventListener('click', () => {
		const demo = button.closest('[data-view]');
		demo.dataset.view = button.dataset.viewTo;
		for (const b of demo.querySelectorAll('[data-view-to]'))
			b.setAttribute('aria-pressed', String(b === button));
	});
}

const accents = [...document.querySelectorAll('[data-accent-to]')];
function showAccent() {
	for (const b of accents)
		b.setAttribute('aria-pressed', String(b.dataset.accentTo === root.dataset.accent));
}
for (const button of accents) {
	button.addEventListener('click', () => {
		root.dataset.accent = button.dataset.accentTo;
		save('accent', root.dataset.accent);
		showAccent();
	});
}
showAccent();

const toggle = document.querySelector('[data-theme-toggle]');
function showTheme() {
	const light = root.dataset.theme === 'light';
	toggle.querySelector('span').textContent = light ? 'Light' : 'Dark';
	toggle.setAttribute('aria-label', light ? 'Switch to dark theme' : 'Switch to light theme');
	document.querySelector('meta[name="theme-color"]').content = light ? '#e8ebef' : '#0a0c10';
}
toggle.addEventListener('click', () => {
	root.dataset.theme = root.dataset.theme === 'light' ? 'dark' : 'light';
	save('theme', root.dataset.theme);
	showTheme();
});
showTheme();

// The tree marks the section being read, as the app marks the open session.
const links = new Map(
	[...document.querySelectorAll('.sidebar nav a')].map((a) => [a.hash.slice(1), a])
);
const list = document.querySelector('.sidebar nav ul');
function current(id) {
	for (const [key, a] of links) {
		if (key === id) a.setAttribute('aria-current', 'true');
		else a.removeAttribute('aria-current');
	}
	// On a phone the tree is a strip of tabs that scrolls sideways.
	const a = links.get(id);
	if (list.scrollWidth > list.clientWidth) list.scrollTo({ left: a.offsetLeft - 16 });
}
const seen = new IntersectionObserver(
	(entries) => {
		for (const e of entries) if (e.isIntersecting) current(e.target.id);
	},
	{ rootMargin: '-35% 0px -64% 0px' }
);
for (const section of document.querySelectorAll('main > section')) seen.observe(section);

const ua = navigator.userAgent;
const os = /Android/.test(ua)
	? 'android'
	: /iPhone|iPad/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1) // iPads say Mac
		? null
		: /Mac/.test(ua)
			? 'mac'
			: /Windows/.test(ua)
				? 'windows'
				: null;
const mine = os && document.querySelector('[data-os="' + os + '"]');
if (mine) {
	mine.classList.add('mine');
	document.querySelector('[data-download]').textContent =
		'Download for ' + mine.querySelector('b').textContent;
}
