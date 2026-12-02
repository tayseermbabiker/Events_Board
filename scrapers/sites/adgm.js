const BaseScraper = require('../base-scraper');
const logger = require('../utils/logger');

const EVENTS_URL = 'https://www.adgm.com/events';

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

// ADGM lists flagship events by acronym; expand so people searching the full name find them
const ACRONYMS = {
  ADFW: 'Abu Dhabi Finance Week',
};

function pad(n) { return String(n).padStart(2, '0'); }

function expandTitle(title) {
  const m = title.match(/^([A-Z]{3,6})\b(.*)$/);
  if (m && ACRONYMS[m[1]]) return `${ACRONYMS[m[1]]} (${m[1]})${m[2]}`.trim();
  return title;
}

function stripTracking(href) {
  try {
    const u = new URL(href);
    [...u.searchParams.keys()].filter(k => /^utm_/i.test(k)).forEach(k => u.searchParams.delete(k));
    return u.toString();
  } catch { return href; }
}

/**
 * ADGM renders events as <adgm-event-card> web components:
 *   <adgm-event-card date-month="Dec" date-day="07-10" location="..." href="...">ADFW 2026</adgm-event-card>
 * The year only appears in the card's rendered text ("07 - 10 Dec, 2026"), so read it from there
 * and fall back to inferring it from the month.
 */
class AdgmScraper extends BaseScraper {
  constructor() {
    super('ADGM');
  }

  async scrape() {
    logger.info(this.name, `Fetching: ${EVENTS_URL}`);
    await this.page.goto(EVENTS_URL, { waitUntil: 'domcontentloaded' });

    try {
      await this.page.waitForSelector('adgm-event-card', { state: 'attached', timeout: 30000 });
    } catch {
      logger.warn(this.name, 'No <adgm-event-card> elements rendered — page structure may have changed');
      return [];
    }
    await this.page.waitForTimeout(1500);

    const cards = await this.page.evaluate(() =>
      [...document.querySelectorAll('adgm-event-card')].map(c => ({
        title: (c.textContent || '').replace(/\s+/g, ' ').trim(),
        month: c.getAttribute('date-month') || '',
        day: c.getAttribute('date-day') || '',
        location: c.getAttribute('location') || '',
        href: c.getAttribute('href') || '',
        image: c.getAttribute('image') || c.getAttribute('src') ||
          (c.shadowRoot && c.shadowRoot.querySelector('img') ? c.shadowRoot.querySelector('img').src : '') || '',
        rendered: ((c.shadowRoot ? c.shadowRoot.textContent : '') + ' ' + (c.innerText || '')).replace(/\s+/g, ' '),
      }))
    );

    logger.info(this.name, `Found ${cards.length} event cards`);

    const now = new Date();
    const events = [];

    for (const card of cards) {
      if (!card.title) continue;

      const monthIdx = MONTHS[card.month.slice(0, 3).toLowerCase()];
      const days = card.day.split(/\s*-\s*/).map(d => parseInt(d, 10)).filter(n => !isNaN(n));
      if (monthIdx === undefined || days.length === 0) {
        logger.warn(this.name, `Unparseable date for "${card.title}": day="${card.day}" month="${card.month}"`);
        continue;
      }

      const yearMatch = card.rendered.match(/\b(20\d{2})\b/) || card.title.match(/\b(20\d{2})\b/);
      let year = yearMatch ? parseInt(yearMatch[1], 10) : now.getFullYear();
      if (!yearMatch && monthIdx < now.getMonth() - 1) year += 1; // listing only shows upcoming events

      const startDay = days[0];
      const endDay = days[days.length - 1];
      // Ranges like "28-02" roll into the next month
      const endMonth = endDay < startDay ? monthIdx + 1 : monthIdx;
      const endDate = new Date(Date.UTC(year, endMonth, endDay));

      const start_date = `${year}-${pad(monthIdx + 1)}-${pad(startDay)}`;
      const end_date = days.length > 1
        ? `${endDate.getUTCFullYear()}-${pad(endDate.getUTCMonth() + 1)}-${pad(endDate.getUTCDate())}`
        : null;

      const title = expandTitle(card.title);
      const slug = card.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const venue = card.location.split(',')[0].trim() || 'ADGM';

      events.push({
        title,
        description: '',
        start_date,
        end_date,
        venue_name: venue,
        venue_address: card.location || null,
        city: 'Abu Dhabi',
        organizer: 'ADGM',
        industry: 'Finance',
        is_free: false,
        registration_url: card.href ? stripTracking(card.href) : EVENTS_URL,
        image_url: card.image || null,
        source: 'ADGM',
        source_event_id: `adgm-${slug}-${start_date}`,
      });
    }

    logger.info(this.name, `Parsed ${events.length} events`);
    return events;
  }
}

module.exports = AdgmScraper;
