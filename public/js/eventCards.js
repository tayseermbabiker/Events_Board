// Event Card Rendering & Booking Logic

function addIndustryPlaceholder(wrapper, industry) {
  wrapper.style.background = getIndustryGradient(industry);
  const label = document.createElement('span');
  label.className = 'placeholder-industry';
  label.textContent = industry || 'Event';
  wrapper.appendChild(label);
}

// Industry pill: short uppercase label + colour class (matches Conferix social graphics)
const INDUSTRY_PILLS = {
  'Finance':                    { label: 'Finance',      cls: 'finance' },
  'Tech & AI':                  { label: 'Tech & AI',    cls: 'tech' },
  'Energy & Government':        { label: 'Energy & Gov', cls: 'energy' },
  'Healthcare':                 { label: 'Healthcare',   cls: 'health' },
  'Legal':                      { label: 'Legal',        cls: 'legal' },
  'Real Estate & Construction': { label: 'Real Estate',  cls: 'realestate' },
  'Hospitality & F&B':          { label: 'Hospitality',  cls: 'hospitality' },
  'Startups':                   { label: 'Startups',     cls: 'startups' },
  'General':                    { label: 'General',      cls: 'general' },
};

function getIndustryPill(industry) {
  return INDUSTRY_PILLS[industry] || { label: industry || 'Event', cls: 'general' };
}

// "December 14, 2026" or "Dec 14 – 16, 2026" for multi-day events
function formatCardDate(start, end) {
  const s = new Date(start);
  if (isNaN(s)) return '';
  const long = { month: 'long', day: 'numeric', year: 'numeric' };
  if (!end) return s.toLocaleDateString('en-US', long);
  const e = new Date(end);
  if (isNaN(e) || e.toDateString() === s.toDateString() || e < s) {
    return s.toLocaleDateString('en-US', long);
  }
  const sameYear = s.getFullYear() === e.getFullYear();
  const sameMonth = sameYear && s.getMonth() === e.getMonth();
  if (sameMonth) {
    return `${s.toLocaleDateString('en-US', { month: 'short' })} ${s.getDate()} – ${e.getDate()}, ${e.getFullYear()}`;
  }
  const short = { month: 'short', day: 'numeric' };
  return sameYear
    ? `${s.toLocaleDateString('en-US', short)} – ${e.toLocaleDateString('en-US', short)}, ${e.getFullYear()}`
    : `${s.toLocaleDateString('en-US', { ...short, year: 'numeric' })} – ${e.toLocaleDateString('en-US', { ...short, year: 'numeric' })}`;
}

const PIN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>';

// Short card description: one clean line from the organizer's text (clamped to 2 lines by CSS).
// Returns '' when there's nothing useful, so the card simply shows no description.
function cardDescription(event) {
  let d = String(event.description || '').replace(/\s+/g, ' ').trim();
  d = d.replace(/\s*\b0(\.0+)? credits? available\.?/i, '').trim();
  if (d.length < 25 || d.toLowerCase() === String(event.title || '').toLowerCase()) return '';
  return d;
}

function createEventCard(event) {
  const card = document.createElement('article');
  card.className = 'cx-card';
  card.setAttribute('data-event-id', event.id);
  card.setAttribute('tabindex', '0');
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', `${event.title} — view event details`);
  card.onclick = () => openEventModal(event);
  card.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openEventModal(event); }
  };

  const pill = getIndustryPill(event.industry);
  const location = event.city || 'UAE';
  const desc = cardDescription(event);

  card.innerHTML = `
    <span class="cx-pill cx-pill--${pill.cls}">${escapeHtml(pill.label)}</span>
    <h3 class="cx-card-title">${escapeHtml(truncateText(event.title, 90))}</h3>
    ${desc ? `<p class="cx-card-desc">${escapeHtml(desc)}</p>` : ''}
    <div class="cx-card-foot">
      <p class="cx-card-date">${escapeHtml(formatCardDate(event.start_date, event.end_date))}</p>
      <span class="cx-loc">${PIN_SVG}${escapeHtml(location)}</span>
      <span class="cx-card-link">View Event <span aria-hidden="true">&rarr;</span></span>
    </div>
  `;

  return card;
}

/**
 * Render event cards to the grid
 * @param {Array} events - Array of event objects
 */
function renderEventCards(events) {
  const eventsGrid = document.getElementById('events-grid');

  if (!eventsGrid) {
    console.error('Events grid element not found');
    return;
  }

  // Clear existing cards
  eventsGrid.innerHTML = '';

  if (!events || events.length === 0) {
    showEmptyState();
    return;
  }

  hideEmptyState();

  // Create and append all event cards
  events.forEach(event => {
    const card = createEventCard(event);
    eventsGrid.appendChild(card);
  });

  injectJsonLd(events);
}

/**
 * Handle booking click (track affiliate + open registration)
 * @param {string} eventId - Event ID from Airtable
 * @param {string} registrationUrl - Event registration URL
 */
async function handleBooking(eventId, registrationUrl) {
  try {
    // Get logged in user (if any)
    const user = getLoggedInUser();

    // Track booking click via Netlify Function
    const trackingData = {
      event_id: eventId,
      user_id: user ? user.id : null,
      user_email: user ? user.email : null,
      timestamp: new Date().toISOString()
    };

    // Send tracking request (don't await - fire and forget)
    fetch('.netlify/functions/track-booking', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(trackingData)
    }).catch(err => console.error('Tracking failed:', err));

    // Open registration URL in new tab
    if (registrationUrl) {
      window.open(registrationUrl, '_blank', 'noopener,noreferrer');
    } else {
      console.error('No registration URL provided');
    }

  } catch (error) {
    console.error('Booking error:', error);
    // Still open the link even if tracking fails
    if (registrationUrl) {
      window.open(registrationUrl, '_blank', 'noopener,noreferrer');
    }
  }
}

/**
 * Inject JSON-LD structured data for SEO (schema.org Event)
 */
function injectJsonLd(events) {
  const existing = document.getElementById('json-ld-events');
  if (existing) existing.remove();

  const items = events.slice(0, 50).map((evt, i) => {
    const item = {
      '@type': 'ListItem',
      'position': i + 1,
      'item': {
        '@type': 'Event',
        'name': evt.title,
        'startDate': evt.start_date,
        'eventStatus': 'https://schema.org/EventScheduled',
        'eventAttendanceMode': 'https://schema.org/OfflineEventAttendanceMode',
      }
    };

    const e = item.item;
    if (evt.end_date) e.endDate = evt.end_date;
    if (evt.description) e.description = evt.description.substring(0, 300);
    if (evt.image_url) e.image = evt.image_url;
    if (evt.registration_url) e.url = evt.registration_url;

    if (evt.venue_name || evt.venue_address || evt.city) {
      e.location = { '@type': 'Place', 'name': evt.venue_name || evt.city || 'TBA' };
      if (evt.venue_address || evt.city) {
        e.location.address = { '@type': 'PostalAddress' };
        if (evt.venue_address) e.location.address.streetAddress = evt.venue_address;
        if (evt.city) e.location.address.addressLocality = evt.city;
        e.location.address.addressCountry = 'AE';
      }
    }

    if (evt.organizer) {
      e.organizer = { '@type': 'Organization', 'name': evt.organizer };
    }

    e.offers = {
      '@type': 'Offer',
      'price': evt.is_free ? '0' : '',
      'priceCurrency': 'AED',
      'availability': 'https://schema.org/InStock',
    };
    if (evt.registration_url) e.offers.url = evt.registration_url;

    return item;
  });

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    'itemListElement': items,
  };

  const script = document.createElement('script');
  script.type = 'application/ld+json';
  script.id = 'json-ld-events';
  script.textContent = JSON.stringify(schema);
  document.head.appendChild(script);
}

// Export functions globally
window.createEventCard = createEventCard;
window.renderEventCards = renderEventCards;
window.handleBooking = handleBooking;
