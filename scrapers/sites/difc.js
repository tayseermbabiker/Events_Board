const BaseScraper = require('../base-scraper');
const logger = require('../utils/logger');
const { classifyIndustry } = require('../utils/industry-map');

// DIFC moved from difc.ae to difc.com (301 redirect, Feb 2026)
const PAGE_URL = 'https://www.difc.com/whats-on/events';

// Skip non-professional lifestyle events
const SKIP_PATTERNS = [
  /pop.?up/i, /sculpture/i, /roofline/i,
  /art\s+exhibition/i, /art\s+night/i, /art\s+week/i, /art\s+fair/i,
  /gallery/i, /concert/i, /\bgala\b/i,
  /brunch/i, /dine/i, /dining/i, /dessert/i, /chocolate/i,
  /fashion\s+show/i, /yoga/i, /fitness/i, /run\s+club/i,
  /game\s*night/i, /trivia/i, /karaoke/i, /open\s+mic/i,
  /comedy/i, /paint/i, /movie\s+night/i, /book\s+club/i,
  /marathon/i, /\brun\b/i, /\bmiglia\b/i, /l.?[ée]tape/i, /\bjuniors?\b/i,
  /cycl(ing|e)\b/i, /\bride\b/i,
];

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

function iso(y, m, d) {
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
function monthIdx(name) {
  return name ? MONTHS[name.slice(0, 3).toLowerCase()] : undefined;
}

/**
 * Card date formats seen on difc.com:
 *   "Date : 08 Dec 2026"
 *   "12 - 15 November 2026"
 *   "31 October - 29 November 2026"
 *   "1 November 2026 - 30 April 2027"
 *   "Available till 31 March 2026" / "Open to public until 31 May 2026"
 */
function parseCardDates(text) {
  const t = text.replace(/\s+/g, ' ');

  const range = t.match(/(\d{1,2})(?:\s+([A-Za-z]+))?(?:\s+(\d{4}))?\s*[-–]\s*(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  if (range) {
    const [, sd, smName, sy, ed, emName, ey] = range;
    const em = monthIdx(emName);
    const sm = smName ? monthIdx(smName) : em;
    if (em !== undefined && sm !== undefined) {
      const startYear = sy ? +sy : (sm > em ? +ey - 1 : +ey);
      return { start: iso(startYear, sm, +sd), end: iso(+ey, em, +ed) };
    }
  }

  const single = t.match(/Date\s*:\s*(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/i);
  if (single && monthIdx(single[2]) !== undefined) {
    return { start: iso(+single[3], monthIdx(single[2]), +single[1]), end: null };
  }

  const till = t.match(/(?:Available till|Open to public until)\s+(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/i);
  if (till && monthIdx(till[2]) !== undefined) {
    const now = new Date();
    return { start: iso(now.getFullYear(), now.getMonth(), now.getDate()), end: iso(+till[3], monthIdx(till[2]), +till[1]) };
  }

  return { start: null, end: null };
}

class DifcScraper extends BaseScraper {
  constructor() {
    super('DIFC');
  }

  async scrape() {
    logger.info(this.name, `Fetching: ${PAGE_URL}`);
    const response = await this.page.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });

    // Cards hydrate client-side; on GitHub's runners a fixed 8s wait found nothing
    try {
      await this.page.waitForSelector('.card-wrapper a[href*="/whats-on/events/"]', { state: 'attached', timeout: 30000 });
    } catch {
      const diag = await this.page.evaluate(() => ({
        title: document.title,
        textLen: document.body ? document.body.innerText.length : 0,
        sample: document.body ? document.body.innerText.replace(/\s+/g, ' ').slice(0, 300) : '',
      })).catch(() => ({}));
      logger.warn(this.name, `No event cards after 30s (HTTP ${response ? response.status() : '?'}, title="${diag.title}", text=${diag.textLen} chars): ${diag.sample}`);
      return [];
    }

    // Click "Load More" to get all events
    let loadMoreClicks = 0;
    while (loadMoreClicks < 5) {
      const before = await this.page.$$eval('.card-wrapper', els => els.length);
      const loadMore = await this.page.$('button:has-text("Load More"), button:has-text("Show More"), [class*="load-more"]');
      if (!loadMore) break;
      try {
        await loadMore.click();
        await this.page.waitForTimeout(3000);
        loadMoreClicks++;
        const after = await this.page.$$eval('.card-wrapper', els => els.length);
        if (after <= before) break; // nothing new loaded
        logger.info(this.name, `Clicked Load More (${loadMoreClicks})`);
      } catch { break; }
    }

    // Extract events from card-wrapper elements
    const events = await this.page.evaluate(() => {
      const cards = document.querySelectorAll('.card-wrapper');
      const results = [];
      const seen = new Set();

      for (const card of cards) {
        const link = card.querySelector('a[href*="/whats-on/events/"], a[href*="/events/"]');
        if (!link) continue;

        const href = link.href;
        if (href.endsWith('/events') || href.endsWith('/events/') || href.includes('host-an-event')) continue;

        const slug = href.split('/').filter(Boolean).pop();
        if (seen.has(slug)) continue;
        seen.add(slug);

        const title = link.textContent.trim();
        if (!title || title.length < 3) continue;

        const img = card.querySelector('img');

        results.push({
          title,
          href,
          slug,
          cardText: card.innerText || card.textContent || '',
          img: img?.currentSrc || img?.src || null,
        });
      }

      return results;
    });

    logger.info(this.name, `Got ${events.length} events from card wrappers`);

    // Filter out non-professional lifestyle events
    const professional = events.filter(ev => {
      if (SKIP_PATTERNS.some(p => p.test(ev.title))) {
        logger.info(this.name, `Skipping non-professional: ${ev.title}`);
        return false;
      }
      return true;
    });

    logger.info(this.name, `${professional.length} professional events (${events.length - professional.length} skipped)`);

    const withDates = professional.map(ev => ({ ...ev, ...parseCardDates(ev.cardText) }))
      .filter(ev => {
        if (!ev.start) logger.warn(this.name, `No parseable date for: ${ev.title} - "${ev.cardText.replace(/\s+/g, ' ').slice(0, 80)}"`);
        return !!ev.start;
      });

    return withDates.map(ev => ({
      title: ev.title,
      description: '',
      start_date: ev.start,
      end_date: ev.end,
      venue_name: 'Dubai International Financial Centre',
      venue_address: 'DIFC, Sheikh Zayed Road, Dubai',
      city: 'Dubai',
      organizer: 'DIFC',
      industry: classifyIndustry(ev.title, 'Finance'),
      is_free: false,
      registration_url: ev.href,
      image_url: ev.img,
      source: 'DIFC',
      source_event_id: `difc-${ev.slug}`,
    }));
  }
}

module.exports = DifcScraper;
