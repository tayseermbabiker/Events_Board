// Build one static page per UAE event + /uae/sitemap.xml from public/events.json.
// Runs in the scrape workflow right after export-events.js; output is committed with events.json.
//   node scripts/build-pages.js
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SITE = 'https://conferix.com/uae';
const PUBLIC = path.join(__dirname, '..', 'public');
const MANIFEST = path.join(PUBLIC, '.generated-pages.json');
// Per-page fingerprint + last-changed date (real <lastmod>) and an archive of past events,
// so their pages stay live after the event (out of the sitemap).
const STATE = path.join(PUBLIC, '.pages-state.json');
const ARCHIVE_DAYS = 365;
const TODAY = new Date().toISOString().slice(0, 10);
const YEAR_NOW = new Date().getFullYear();

const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const slugify = s => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/g, '');
const eventSlug = ev => {
  const year = String(ev.start_date || '').slice(0, 4);
  const name = String(ev.title || '').replace(/\b(19|20)\d{2}\b/g, ' ').replace(/\s+/g, ' ').trim();
  return [slugify(name), year].filter(Boolean).join('-');
};

function day(d) {
  const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
}
const fmt = (d, o) => d.toLocaleDateString('en-US', { timeZone: 'UTC', ...o });
function dateRange(ev) {
  const s = day(ev.start_date); if (!s) return 'Date TBA';
  const e = day(ev.end_date);
  if (!e || e.getTime() <= s.getTime()) return fmt(s, { month: 'long', day: 'numeric', year: 'numeric' });
  if (s.getUTCFullYear() === e.getUTCFullYear() && s.getUTCMonth() === e.getUTCMonth()) {
    return `${fmt(s, { month: 'long' })} ${s.getUTCDate()}\u2013${e.getUTCDate()}, ${e.getUTCFullYear()}`;
  }
  return `${fmt(s, { month: 'short', day: 'numeric' })} \u2013 ${fmt(e, { month: 'short', day: 'numeric', year: 'numeric' })}`;
}
const where = ev => ev.city ? `${ev.city}, UAE` : 'UAE';
const PILL = {
  'Healthcare': 'health', 'Tech & AI': 'tech', 'Marketing': 'marketing', 'Finance': 'finance', 'Legal': 'legal',
  'Startups': 'startups', 'Energy & Government': 'energy', 'Real Estate & Construction': 'realestate',
  'Hospitality & F&B': 'hospitality', 'General': 'general',
};
const eventUrl = ev => `${SITE}/events/${ev.slug}/`;
const PIN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>';

function jsonLdEvent(ev) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: ev.title,
    startDate: ev.start_date,
    ...(ev.end_date && { endDate: ev.end_date }),
    eventStatus: 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: {
      '@type': 'Place',
      name: ev.venue_name || where(ev),
      address: {
        '@type': 'PostalAddress',
        ...(ev.venue_address && { streetAddress: ev.venue_address }),
        ...(ev.city && { addressLocality: ev.city }),
        addressCountry: 'AE',
      },
    },
    url: eventUrl(ev),
    ...(ev.description && { description: ev.description.slice(0, 300) }),
    ...(ev.image_url && { image: ev.image_url }),
    ...(ev.organizer && { organizer: { '@type': 'Organization', name: ev.organizer } }),
    ...(ev.registration_url && { offers: { '@type': 'Offer', url: ev.registration_url, availability: 'https://schema.org/InStock', ...(ev.is_free && { price: '0', priceCurrency: 'AED' }) } }),
  };
}

function cardDesc(ev) {
  const d = String(ev.description || '').replace(/\s+/g, ' ').trim();
  return d.length < 25 || d.toLowerCase() === String(ev.title || '').toLowerCase() ? '' : d;
}
function card(ev) {
  const d = cardDesc(ev);
  return `
            <a class="cx-card" href="events/${esc(ev.slug)}/">
                <span class="cx-pill cx-pill--${PILL[ev.industry] || 'general'}">${esc(ev.industry || 'General')}</span>
                <h3 class="cx-card-title">${esc(ev.title)}</h3>
                ${d ? `<p class="cx-card-desc">${esc(d)}</p>` : ''}
                <div class="cx-card-foot">
                    <p class="cx-card-date">${esc(dateRange(ev))}</p>
                    <span class="cx-loc">${PIN}${esc(ev.city || 'UAE')}</span>
                    <span class="cx-card-link">View details <span aria-hidden="true">&rarr;</span></span>
                </div>
            </a>`;
}

function page({ ev, archived, related }) {
  const yr = String(ev.start_date).slice(0, 4);
  const baseName = ev.title.replace(/\b(19|20)\d{2}\b/g, '').replace(/\s+/g, ' ').replace(/[\s|:\-–(]+$/, '').trim();
  const city = ev.city || 'UAE';
  const title = `${baseName} ${yr} \u2014 ${city}: Dates, Venue & Registration`;
  const description = archived
    ? `${baseName} ${yr} took place ${dateRange(ev)} in ${where(ev)}. See dates, venue and organizer, plus upcoming ${ev.industry || 'professional'} events in the UAE on Conferix.`
    : `${baseName} ${yr} takes place ${dateRange(ev)} in ${where(ev)}${ev.venue_name ? ` at ${ev.venue_name}` : ''}. Dates, venue, organizer and registration link.`;
  const index = (ev.description && ev.description.length >= 40) || !!ev.venue_name;
  const facts = [
    ['Dates', dateRange(ev)],
    ['Location', [ev.venue_name, where(ev)].filter(Boolean).join(' \u00b7 ')],
    ev.organizer ? ['Organizer', ev.organizer] : null,
    ['Category', ev.industry || 'General'],
  ].filter(Boolean);

  return `<!DOCTYPE html>
<html lang="en">
<head>
    <base href="/uae/">
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(description)}">
    <meta name="robots" content="${index ? 'index, follow' : 'noindex, follow'}">
    <link rel="canonical" href="${esc(eventUrl(ev))}">
    <meta property="og:type" content="website">
    <meta property="og:title" content="${esc(title)}">
    <meta property="og:description" content="${esc(description)}">
    <meta property="og:url" content="${esc(eventUrl(ev))}">
    ${ev.image_url ? `<meta property="og:image" content="${esc(ev.image_url)}">` : ''}
    <meta property="og:site_name" content="Conferix">
    <meta name="theme-color" content="#0A1628">
    <link rel="icon" type="image/x-icon" href="favicon.ico">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=DM+Serif+Display&family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
    <link rel="stylesheet" href="css/reset.css">
    <link rel="stylesheet" href="css/theme.css">
    <link rel="stylesheet" href="css/redesign.css">
    <style>
        body.cx-page .cx-seo { max-width: 1120px; margin: -56px auto 0; padding: 0 24px; position: relative; z-index: 5; }
        .cx-detail { background: #fff; border-radius: 18px; padding: 30px; box-shadow: 0 10px 30px rgba(11,20,38,.06); }
        .cx-facts { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 0 0 22px; }
        .cx-fact { border: 1px solid #DCE3EC; border-radius: 12px; padding: 12px 14px; }
        .cx-fact dt { font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #1F3A5F; margin: 0 0 3px; }
        .cx-fact dd { margin: 0; font-size: 15px; color: #0B1426; }
        .cx-desc { font-size: 16px; line-height: 1.7; color: #3B4556; margin: 0 0 22px; white-space: pre-line; }
        .cx-register { display: inline-block; padding: 15px 28px; border-radius: 12px; background: #0B1426; color: #fff; font-weight: 700; font-size: 17px; text-decoration: none; }
        .cx-register-note { font-size: 13px; color: #5B6576; margin: 10px 0 0; }
        .cx-listed { margin: 20px 0 0; font-size: 14px; color: #5B6576; }
        .cx-listed a { color: #0F5A43; font-weight: 600; }
        .cx-ended { background: #FFF4E5; color: #8A4B00; border-radius: 10px; padding: 12px 16px; font-weight: 600; margin: 0 0 18px; }
        .cx-related { margin-top: 40px; }
        .cx-related h2 { font-size: 13px; font-weight: 800; letter-spacing: .14em; text-transform: uppercase; color: #0F5A43; margin: 0 0 14px; }
        a.cx-card { text-decoration: none; color: inherit; }
        @media (max-width: 640px) { body.cx-page .cx-seo { padding: 0 16px; margin-top: -50px; } .cx-facts { grid-template-columns: 1fr; } .cx-detail { padding: 22px 18px; } }
    </style>
    <script type="application/ld+json">${JSON.stringify(jsonLdEvent(ev)).replace(/</g, '\\u003c')}</script>
</head>
<body class="cx-page">
    <header class="cx-hero cx-hero--compact">
        <div class="cx-nav-shell">
            <nav class="cx-nav" aria-label="Main">
                <a href="https://conferix.com/" class="cx-logo" aria-label="Conferix home"><span class="cx-logo-c">C</span>onferix <span class="cx-logo-region">UAE</span></a>
                <button class="cx-nav-toggle" type="button" aria-label="Toggle menu" aria-expanded="false">&#9776;</button>
                <div class="cx-nav-menu">
                    <ul class="cx-nav-links">
                        <li><a href="/uae/" class="active">UAE</a></li>
                        <li><a href="/usa/">USA</a></li>
                        <li><a href="/sudan/">Impact</a></li>
                        <li><a href="faq.html">FAQ</a></li>
                    </ul>
                    <a href="/uae/#newsletter" class="cx-btn cx-btn-grad cx-btn-sm">Get Alerts</a>
                </div>
            </nav>
        </div>
        <div class="cx-hero-copy">
            <a href="./" class="cx-back">&larr; All UAE events</a>
            <h1 class="cx-hero-title cx-hero-title--sm">${esc(ev.title)}</h1>
            <p class="cx-hero-sub">${esc(dateRange(ev))} \u00b7 ${esc(where(ev))}</p>
        </div>
    </header>
    <main class="cx-seo">
        <article class="cx-detail">
            ${archived ? `<p class="cx-ended">This event has ended. Browse upcoming UAE events below.</p>` : ''}
            <dl class="cx-facts">${facts.map(([k, v]) => `<div class="cx-fact"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
            ${ev.description ? `<p class="cx-desc">${esc(ev.description)}</p>` : ''}
            ${!archived && ev.registration_url ? `<a class="cx-register" href="${esc(ev.registration_url)}" target="_blank" rel="noopener nofollow">Register on the official site &rarr;</a>
            <p class="cx-register-note">Registration is handled by ${esc(ev.organizer || 'the organizer')}.</p>` : ''}
            <p class="cx-listed">Listed in: <a href="./">All UAE events</a> \u00b7 <a href="faq.html">UAE events FAQ</a></p>
        </article>
        ${related.length ? `<section class="cx-related"><h2>${archived ? 'Upcoming' : 'More'} ${esc(ev.industry || '')} events in the UAE</h2><div class="cx-grid">${related.map(card).join('')}</div></section>` : ''}
    </main>
    <footer class="cx-footer">
        <div class="cx-footer-links">
            <a href="/uae/submit.html">+ Create Your Event &mdash; It's Free</a>
            <a href="faq.html">FAQ</a>
            <a href="https://conferix.com/about.html">About</a>
            <a href="https://conferix.com/privacy.html">Privacy</a>
            <a href="https://conferix.com/terms.html">Terms</a>
        </div>
        <p>&copy; ${YEAR_NOW} Conferix. All rights reserved. Curated weekly for UAE business professionals.</p>
    </footer>
    <script>
        (function () {
            var t = document.querySelector('.cx-nav-toggle'), m = document.querySelector('.cx-nav-menu');
            if (t && m) t.addEventListener('click', function () { var o = m.classList.toggle('open'); t.setAttribute('aria-expanded', o ? 'true' : 'false'); });
        })();
    </script>
</body>
</html>
`;
}

const hashOf = v => crypto.createHash('sha1').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex').slice(0, 16);

function main() {
  const data = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'events.json'), 'utf8'));
  const seen = new Set();
  const junk = v => !v || /\n/.test(v) || v.trim().length < 4;
  const events = (data.events || [])
    .filter(e => e && e.title && e.start_date)
    .filter(e => !/^(breadcrumbs?|navigation|menu|home|events?)$/i.test(e.title.trim()))
    .map(e => {
      const ev = { ...e, start_date: String(e.start_date).slice(0, 10), end_date: e.end_date ? String(e.end_date).slice(0, 10) : null };
      if (junk(ev.venue_name)) ev.venue_name = null;
      if (junk(ev.venue_address)) ev.venue_address = null;
      ev.slug = eventSlug(ev);
      if (seen.has(ev.slug)) ev.slug = `${ev.slug}-${ev.start_date.slice(5, 10)}`;
      seen.add(ev.slug);
      return ev;
    })
    .filter(ev => (ev.end_date || ev.start_date) >= TODAY)
    .sort((a, b) => a.start_date.localeCompare(b.start_date));

  const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { events: {}, pages: {} };
  state.pages = state.pages || {};
  const keep = ['id', 'slug', 'title', 'description', 'start_date', 'end_date', 'venue_name', 'venue_address', 'city', 'organizer', 'industry', 'registration_url', 'image_url', 'is_free'];
  const slim = ev => Object.fromEntries(keep.filter(k => ev[k] != null).map(k => [k, ev[k]]));
  for (const ev of events) {
    const h = hashOf(slim(ev));
    const prev = state.events[ev.slug];
    ev.lastmod = prev && prev.hash === h ? prev.lastmod : TODAY;
    state.events[ev.slug] = { hash: h, lastmod: ev.lastmod, data: slim(ev) };
  }
  const current = new Set(events.map(e => e.slug));
  const cutoff = new Date(Date.now() - ARCHIVE_DAYS * 864e5).toISOString().slice(0, 10);
  const archived = [];
  for (const [slug, st] of Object.entries(state.events)) {
    if (current.has(slug)) continue;
    const end = st.data.end_date || st.data.start_date;
    if (end >= TODAY || end < cutoff) { delete state.events[slug]; continue; }
    archived.push({ ...st.data, slug });
  }

  if (fs.existsSync(MANIFEST)) {
    for (const rel of JSON.parse(fs.readFileSync(MANIFEST, 'utf8')).files || []) {
      const full = path.join(PUBLIC, rel);
      if (fs.existsSync(full)) fs.unlinkSync(full);
      let dir = path.dirname(full);
      while (dir.startsWith(PUBLIC) && dir !== PUBLIC && fs.existsSync(dir) && fs.readdirSync(dir).length === 0) { fs.rmdirSync(dir); dir = path.dirname(dir); }
    }
  }

  const written = [];
  const write = (rel, content) => {
    const full = path.join(PUBLIC, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    written.push(rel);
  };

  // static pages: lastmod = when their content last changed
  const staticLastmod = (url, file) => {
    const h = hashOf(fs.readFileSync(path.join(PUBLIC, file), 'utf8'));
    const prev = state.pages[url];
    const lastmod = prev && prev.hash === h ? prev.lastmod : TODAY;
    state.pages[url] = { hash: h, lastmod };
    return lastmod;
  };
  const sitemap = [
    { loc: `${SITE}/`, lastmod: TODAY }, // listing changes with every scrape
    { loc: `${SITE}/faq.html`, lastmod: staticLastmod(`${SITE}/faq.html`, 'faq.html') },
  ];

  let indexed = 0;
  for (const ev of events) {
    const related = events.filter(x => x.slug !== ev.slug && x.industry === ev.industry).slice(0, 3);
    write(`events/${ev.slug}/index.html`, page({ ev, archived: false, related }));
    if ((ev.description && ev.description.length >= 40) || ev.venue_name) { sitemap.push({ loc: eventUrl(ev), lastmod: ev.lastmod }); indexed++; }
  }
  for (const ev of archived) {
    const related = events.filter(x => x.industry === ev.industry).slice(0, 3);
    write(`events/${ev.slug}/index.html`, page({ ev, archived: true, related: related.length ? related : events.slice(0, 3) }));
  }

  write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemap.map(u => `  <url><loc>${esc(u.loc)}</loc><lastmod>${u.lastmod}</lastmod></url>`).join('\n')}
</urlset>
`);
  fs.writeFileSync(STATE, JSON.stringify(state, null, 1));
  fs.writeFileSync(MANIFEST, JSON.stringify({ generated: new Date().toISOString(), files: written }, null, 1));
  console.log(`UAE: ${events.length} upcoming event pages (${indexed} in sitemap), ${archived.length} archived, sitemap with ${sitemap.length} URLs`);
}

main();
