import type { InvestigationLinks } from './types.js';

/**
 * Encode query for URL
 */
function encodeQuery(query: string): string {
  return encodeURIComponent(query);
}

/**
 * Clean title for search (remove special characters that break searches)
 */
function cleanTitle(title: string): string {
  return title
    .replace(/[""]/g, '"') // Normalize quotes
    .replace(/['']/g, "'") // Normalize apostrophes
    .replace(/[^\w\s'"?!-]/g, '') // Remove special chars except basics
    .trim();
}

/**
 * Build investigation links for an alert
 * These are URL-encoded search queries - no fetching/scraping
 */
export function buildInvestigationLinks(
  title: string,
  slug: string,
  polymarketUrl: string
): InvestigationLinks {
  const cleanedTitle = cleanTitle(title);
  const encodedTitle = encodeQuery(cleanedTitle);
  const breakingQuery = encodeQuery(`${cleanedTitle} breaking`);

  return {
    // Polymarket link (already have it)
    polymarket: polymarketUrl,

    // Google News search
    googleNews: `https://news.google.com/search?q=${encodedTitle}&hl=en-US&gl=US&ceid=US:en`,

    // X (Twitter) search - include "breaking" for recency
    xSearch: `https://x.com/search?q=${breakingQuery}&src=typed_query&f=live`,

    // Web search (Google)
    webSearch: `https://www.google.com/search?q=${encodedTitle}&tbm=nws`,
  };
}

/**
 * Format investigation links as clickable text for Telegram
 */
export function formatInvestigationLinksHtml(links: InvestigationLinks): string {
  return [
    `🔗 <a href="${escapeUrl(links.polymarket)}">Polymarket</a>`,
    `📰 <a href="${escapeUrl(links.googleNews)}">News</a>`,
    `🐦 <a href="${escapeUrl(links.xSearch)}">X/Twitter</a>`,
    `🔍 <a href="${escapeUrl(links.webSearch)}">Web</a>`,
  ].join(' | ');
}

/**
 * Escape URL for HTML attribute
 */
function escapeUrl(url: string): string {
  return url.replace(/"/g, '%22').replace(/</g, '%3C').replace(/>/g, '%3E');
}

