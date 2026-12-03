import { gcalUrl } from '../calendar/gcal.ts';
import { FALLBACK_CREST, MATCHES, MONTH_THEMES, VENUES } from '../data/fixtures.ts';
import type { Match } from '../data/types.ts';
import { type Filter, isAway, mapsUrl, matchesFilter, monthKey, nextMatch } from '../domain.ts';
import { galleryHash } from '../gallery/view.ts';
import { teamName } from '../i18n';
import { hasBoxScore } from './boxscore.ts';
import type { ViewContext } from './context.ts';
import { crest } from './crest.ts';
import { capitalize, esc, formatDate, romeToday } from './format.ts';
import { readCollapsed, writeCollapsed } from './storage.ts';

/** The gallery page at a game's album, in the language being read. */
export const albumHref = (album: string, lang: string): string => `/gallery/?lang=${lang}${galleryHash(album)}`;

const nextTag = ({ t }: ViewContext): string => `<span class="tag next">${esc(t.tagNext)}</span>`;

function tags(m: Match, ctx: ViewContext, isNext: boolean): string {
  const { t } = ctx;
  const out: string[] = [];
  if (isNext) out.push(nextTag(ctx));
  if (m.postponed) out.push(`<span class="tag postponed">${esc(t.tagPostponed)}</span>`);
  if (m.sides.includes('b')) out.push(`<span class="tag b">${esc(t.tagB)}</span>`);
  if (m.sides.includes('a')) out.push(`<span class="tag a">${esc(t.tagA)}</span>`);
  out.push(isAway(m) ? `<span class="tag away">${esc(t.tagAway)}</span>` : `<span class="tag home">${esc(t.tagHome)}</span>`);
  if (m.derby) out.push(`<span class="tag derby">${esc(t.tagDerby)}</span>`);
  if (m.result) out.push(`<span class="tag final">${esc(t.tagFinal)}</span>`);
  out.push(`<span class="tag num">${esc(t.gameNo(m.game))}</span>`);
  return out.join('');
}

/** Big final score, with the period scores on one line below. Empty for games not played yet. */
function resultBlock(m: Match, { lang, t }: ViewContext): string {
  const r = m.result;
  if (!r) return '';
  const cls = (mine: number, theirs: number) => (mine > theirs ? 'win' : mine < theirs ? 'lose' : '');
  const periods = r.periods ?? [];
  const line = periods.map(([h, a], i) => `${i >= 4 ? `${t.periodName(i)} ` : ''}${h}:${a}`).join(' · ');
  const spoken = periods.map(([h, a], i) => `${t.periodName(i)} ${h}–${a}`).join(', ');
  return `<div class="result">
      <span class="sr-only">${esc(t.resultAria(teamName(m.home, lang), teamName(m.away, lang), r.home, r.away, spoken))}</span>
      <div class="score" aria-hidden="true"><span class="${cls(r.home, r.away)}">${r.home}</span><span class="colon">:</span><span class="${cls(r.away, r.home)}">${r.away}</span></div>
      ${line ? `<div class="periods" aria-hidden="true">${esc(line)}</div>` : ''}${mediaLinks(m, { lang, t })}
    </div>`;
}

const YOUTUBE_ICON = '<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><rect x="1.5" y="4.5" width="21" height="15" rx="4.5" fill="#ff0033"/><path d="m10 8.8 5.2 3.2-5.2 3.2z" fill="#fff"/></svg>';
const PDF_ICON = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M14 2.5H6.5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8z"/><path d="M14 2.5V8h5.5"/><text x="12" y="17.6" text-anchor="middle" font-size="6.4" font-weight="800" font-family="system-ui,sans-serif" fill="currentColor" stroke="none">PDF</text></svg>';

const STATS_ICON = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17M3.5 14.5h17M9.2 9.5v10M14.8 9.5v10"/></svg>';

const PHOTO_ICON = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="m3.5 17.5 5-5 3.5 3.5 2.5-2.5 5.5 5"/></svg>';

const WARNING_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 21.5 20h-19z" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path class="bang" d="M12 9.6v4.8" fill="none" stroke-width="2.4" stroke-linecap="round"/><circle class="bang" cx="12" cy="17.4" r="1.3"/></svg>';

/** Icons under the score: the game video on YouTube, the statistics and the photo album, each only when known. */
function mediaLinks(m: Match, { lang, t }: ViewContext): string {
  const out: string[] = [];
  if (m.video) {
    const label = esc(t.watchVideo(m.game));
    out.push(`<a class="media-link yt" href="${esc(m.video)}" target="_blank" rel="noopener noreferrer" aria-label="${label}" title="${label}">${YOUTUBE_ICON}</a>`);
  }
  if (m.stats && hasBoxScore(m.game)) {
    const label = esc(t.openBoxScore(m.game));
    out.push(`<button type="button" class="media-link box" data-boxscore="${m.game}" aria-haspopup="dialog" aria-label="${label}" title="${label}">${STATS_ICON}</button>`);
  } else if (m.stats) {
    const label = esc(t.statsPdf(m.game));
    out.push(`<a class="media-link pdf" href="${esc(m.stats)}" download aria-label="${label}" title="${label}">${PDF_ICON}</a>`);
  }
  if (m.album) {
    const label = esc(t.openAlbum(m.game));
    out.push(`<a class="media-link photos" href="${esc(albumHref(m.album, lang))}" aria-label="${label}" title="${label}">${PHOTO_ICON}</a>`);
  }
  return out.length ? `<div class="media">${out.join('')}</div>` : '';
}

export function matchCard(m: Match, ctx: ViewContext, isNext = false): string {
  const { lang, t } = ctx;
  const v = VENUES[m.venue];
  const date = (opts: Intl.DateTimeFormatOptions) => formatDate(m.date, opts, t.locale);
  // A postponed game keeps its original date on the card, but there is nothing to add to a calendar yet.
  const note = m.postponed ? `<p class="postponed-note">${esc(t.postponedNote)}</p>` : '';
  // Warning sign where a played game shows its score; the note above already says it in words.
  const mark = m.postponed ? `<div class="postponed-mark" title="${esc(t.postponedNote)}">${WARNING_ICON}</div>` : '';
  const gcal = m.postponed ? '' : `
      <a class="gcal" href="${esc(gcalUrl(m, lang))}" target="_blank" rel="noopener noreferrer">${esc(t.addToGoogle)}</a>`;
  return `<article class="match${m.result ? ' played' : ''}${m.postponed ? ' postponed' : ''}${isNext ? ' next' : ''}" data-game="${m.game}" data-category="${m.sides.join(' ')}">
    <div class="date"><span class="day">${date({ day: '2-digit' })}</span><span class="mon">${date({ month: 'short' })}</span><span class="time">${date({ weekday: 'short' })} · ${m.time}</span></div>
    <div class="details">
      <div class="teams"><span class="team">${crest(m.home, ctx)}${esc(teamName(m.home, lang))}</span><span class="vs">${esc(t.vs)}</span><span class="team">${crest(m.away, ctx)}${esc(teamName(m.away, lang))}</span></div>
      <div class="tags">${tags(m, ctx, isNext)}</div>${note}
      <div class="venue"><span aria-hidden="true">📍</span><a href="${esc(mapsUrl(v))}" target="_blank" rel="noopener noreferrer">${esc(v.name)} · ${esc(v.address)}&nbsp;↗</a></div>${gcal}
    </div>${resultBlock(m, ctx)}${mark}</article>`;
}

const CHEVRON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

const installed = new WeakSet<HTMLElement>();

/**
 * Renders the month blocks. Safe to call again when the language changes.
 * The next game is marked by applyFilter, which must follow.
 */
export function renderMatches(root: HTMLElement, ctx: ViewContext): void {
  const byMonth = new Map<string, Match[]>();
  for (const m of MATCHES) byMonth.set(monthKey(m), [...(byMonth.get(monthKey(m)) ?? []), m]);

  root.innerHTML = [...byMonth].map(([key, games]) => {
    const th = MONTH_THEMES[key];
    const title = capitalize(formatDate(games[0].date, { month: 'long', year: 'numeric' }, ctx.t.locale));
    return `<details class="month" data-key="${key}" data-theme="${th?.theme ?? ''}" open>
      <summary>
        <span class="month-emoji" aria-hidden="true">${th?.emoji ?? '🏀'}</span>
        <span class="month-title"><h2>${esc(title)}</h2><span>${esc(ctx.t.monthTaglines[key] ?? '')}</span></span>
        <span class="month-count"><b class="mc-games"></b><b class="mc-away"></b></span>
        <span class="month-chevron">${CHEVRON}</span>
      </summary>
      <div class="month-body">${games.map((m) => matchCard(m, ctx)).join('')}</div>
    </details>`;
  }).join('');

  if (!installed.has(root)) {
    installed.add(root);
    // Missing crest image: show the Italian flag instead.
    root.addEventListener('error', (e) => {
      const img = e.target;
      if (img instanceof HTMLImageElement && !img.src.endsWith(FALLBACK_CREST)) img.src = FALLBACK_CREST;
    }, true);
  }
  initMonthState(root);
}

function months(root: HTMLElement): HTMLDetailsElement[] {
  return [...root.querySelectorAll<HTMLDetailsElement>('details.month')];
}

function saveMonthState(root: HTMLElement): void {
  writeCollapsed(months(root).filter((d) => !d.open).map((d) => d.dataset.key!));
}

function initMonthState(root: HTMLElement): void {
  const saved = readCollapsed();
  const today = romeToday();
  for (const d of months(root)) {
    const last = MATCHES.filter((m) => monthKey(m) === d.dataset.key).at(-1)!.date;
    // Default: months that are already over start collapsed.
    d.open = saved ? !saved.includes(d.dataset.key!) : last >= today;
    d.addEventListener('toggle', () => saveMonthState(root));
  }
}

export function setAllMonths(root: HTMLElement, open: boolean): void {
  for (const d of months(root)) d.open = open;
  saveMonthState(root);
}

/** Shows the games of the filter and marks the next game among them. */
export function applyFilter(root: HTMLElement, f: Filter, ctx: ViewContext): void {
  const { t } = ctx;
  const next = nextMatch(MATCHES, romeToday(), f)?.game;
  for (const el of root.querySelectorAll<HTMLElement>('.match')) {
    const m = MATCHES.find((x) => x.game === Number(el.dataset.game))!;
    el.hidden = !matchesFilter(m, f);
    const isNext = m.game === next;
    if (el.classList.contains('next') === isNext) continue;
    el.classList.toggle('next', isNext);
    if (isNext) el.querySelector('.tags')!.insertAdjacentHTML('afterbegin', nextTag(ctx));
    else el.querySelector('.tag.next')?.remove();
  }
  for (const d of months(root)) {
    const games = MATCHES.filter((m) => monthKey(m) === d.dataset.key && matchesFilter(m, f));
    const away = games.filter(isAway).length;
    d.hidden = games.length === 0;
    d.querySelector('.mc-games')!.textContent = t.monthGames(games.length);
    const ab = d.querySelector<HTMLElement>('.mc-away')!;
    ab.textContent = t.monthAway(away);
    ab.hidden = away === 0;
  }
}
