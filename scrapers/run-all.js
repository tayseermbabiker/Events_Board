const path = require('path');
const fs = require('fs');
const config = require('./config');
const logger = require('./utils/logger');
const pLimit = require('p-limit');

// Import all scrapers
const EventbriteScraper = require('./sites/eventbrite');
const DifcScraper = require('./sites/difc');
const AdgmScraper = require('./sites/adgm');
const MeetupScraper = require('./sites/meetup');
const DwtcScraper = require('./sites/dwtc');
const AdnecScraper = require('./sites/adnec');
const TerrapinnScraper = require('./sites/terrapinn');
const InformaScraper = require('./sites/informa');
const DmgScraper = require('./sites/dmg');
const ExpocityScraper = require('./sites/expocity');

const ALL_SCRAPERS = [
  { key: 'eventbrite', source: 'Eventbrite', Cls: EventbriteScraper },
  { key: 'dwtc',       source: 'DWTC',       Cls: DwtcScraper },
  { key: 'adnec',      source: 'ADNEC',      Cls: AdnecScraper },
  { key: 'difc',       source: 'DIFC',       Cls: DifcScraper },
  { key: 'adgm',       source: 'ADGM',       Cls: AdgmScraper },
  { key: 'meetup',     source: 'Meetup',     Cls: MeetupScraper },
  { key: 'terrapinn',  source: 'Terrapinn',  Cls: TerrapinnScraper },
  { key: 'informa',    source: 'Informa',    Cls: InformaScraper },
  { key: 'dmg',        source: 'DMG',        Cls: DmgScraper },
  { key: 'expocity',   source: 'ExpoCity',   Cls: ExpocityScraper },
];

const CONCURRENCY = 4;

async function postBatch(payload) {
  const url = config.webhookUrl;
  logger.info('Runner', `POSTing ${payload.events.length} ${payload.source} events to webhook`);

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`POST failed (${res.status}): ${text}`);
  }

  const json = await res.json();
  logger.info('Runner', `${payload.source} response: ${json.message || JSON.stringify(json.results)}`);
  return json;
}

// Optional: `node scrapers/run-all.js --only difc[,adgm]` runs just those sources (ignores the enabled flag)
const onlyArg = process.argv.find(a => a.startsWith('--only'));
const ONLY = onlyArg
  ? (onlyArg.includes('=') ? onlyArg.split('=')[1] : process.argv[process.argv.indexOf(onlyArg) + 1] || '')
      .split(',').map(x => x.trim().toLowerCase()).filter(Boolean)
  : null;

// Scrape + POST a single source, isolated so a failure can't take down the run
async function runSource({ key, source, Cls }) {
  if (!ONLY && !config.scrapers[key]?.enabled) {
    logger.info('Runner', `Skipping ${key} (disabled)`);
    return { key, status: 'skipped', count: 0 };
  }

  logger.info('Runner', `--- ${key} START ---`);
  try {
    const scraper = new Cls();
    const events = await scraper.run();
    const health = scraper.fatalError
      ? `crashed — ${scraper.fatalError}`
      : (scraper.rawCount === 0 ? 'read 0 items from the page (layout change or blocked?)' : null);

    if (events.length === 0) {
      logger.info('Runner', `${key}: no events scraped`);
      return { key, status: 'empty', count: 0, health };
    }

    await postBatch({ source, events });
    logger.info('Runner', `--- ${key} DONE (${events.length} events) ---`);
    return { key, status: 'ok', count: events.length, health };
  } catch (err) {
    logger.error('Runner', `${key} failed: ${err.message}`);
    return { key, status: 'error', count: 0, error: err.message };
  }
}

async function main() {
  const startTime = Date.now();
  logger.info('Runner', `=== Scrape run started (concurrency=${CONCURRENCY}) ===`);

  const limit = pLimit(CONCURRENCY);

  // Run all sources in parallel (4 at a time). Promise.allSettled means one
  // scraper crashing doesn't kill the others — each result is independent.
  const settled = await Promise.allSettled(
    ALL_SCRAPERS.filter(s => !ONLY || ONLY.includes(s.key)).map(s => limit(() => runSource(s)))
  );

  const summary = {};
  let totalEvents = 0;
  let errorCount = 0;

  for (const r of settled) {
    if (r.status === 'fulfilled') {
      const { key, status, count, error, health } = r.value;
      summary[key] = { status, count, ...(error && { error }), ...(health && { health }) };
      totalEvents += count;
      if (status === 'error') errorCount++;
    } else {
      // Should be unreachable since runSource catches its own errors,
      // but defensive: record the rejection too.
      logger.error('Runner', `Unexpected rejection: ${r.reason}`);
      errorCount++;
    }
  }

  logger.info('Runner', `Total events posted: ${totalEvents}, Source errors: ${errorCount}`);
  writeHealthReport(summary);
  printSummary(summary, startTime);
}

// Write scrape-health.md when any source looks broken, so the workflow can open/update a GitHub issue.
// "Broken" = read 0 items from the page (layout change / blocked), crashed, or failed to save.
// A source that read items but filtered them all out (no professional events right now) is NOT an alert.
function writeHealthReport(summary, extraLines = []) {
  const lines = [];
  for (const [key, val] of Object.entries(summary)) {
    if (val.status === 'skipped') continue;
    if (val.status === 'error') lines.push(`- **${key}**: error — ${val.error}`);
    else if (val.health) lines.push(`- **${key}**: ${val.health}`);
  }
  lines.push(...extraLines);
  const file = path.join(__dirname, '..', 'scrape-health.md');
  if (lines.length === 0) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    return;
  }
  const body = [
    `### Scrape health — ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    '',
    'These sources need attention (the rest of the run completed normally):',
    '',
    ...lines,
  ].join('\n');
  fs.writeFileSync(file, body + '\n');
  logger.warn('Runner', `Health issues found:\n${lines.join('\n')}`);
}

function printSummary(summary, startTime) {
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  logger.info('Runner', '=== Summary ===');
  for (const [key, val] of Object.entries(summary)) {
    const suffix = val.error ? ` — ${val.error}` : '';
    logger.info('Runner', `  ${key}: ${val.status} (${val.count} events)${suffix}`);
  }
  logger.info('Runner', `Total time: ${elapsed}s`);
  logger.info('Runner', '=== Scrape run complete ===');
  logger.close();
}

main().catch(err => {
  logger.error('Runner', `Fatal: ${err.message}`);
  logger.close();
  process.exit(1);
});
