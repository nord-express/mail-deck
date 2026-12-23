/*
 * Watches Gmail's feeds from the offscreen document, so new mail shows within seconds: Chrome
 * rings an alarm twice a minute at most and stops an idle worker, while this document stays and
 * its timers run. The worker (core/live.js) says which feeds and how often; it is woken only
 * when one of them has changed, with what the feed said, and shows it without asking Gmail again.
 */
const pulse = {
  // a watch is on: the document has to stay (index.js)
  on: false
};
{
  const TIMEOUT = 9000;
  // a feed Gmail refuses (a rate limit, an outage) is asked again after twice the wait, up to this
  const REFUSED = 5 * 60 * 1000;
  // the same for a network that is down; coming back online asks at once
  const LOST = 30 * 1000;

  let feeds = [];
  let every = 0; // ms
  let timer;
  // a round that a newer watch took over from tells nothing
  let turn = 0;
  // href -> {told, at: what the worker was last told and when Gmail made it; wait, next: a pause}
  let known = new Map();

  const place = href => /\/u\/\d+\//.exec(href)?.[0];

  // {text}, {gone}: the account is not at its place any more, {refused} or {lost}
  const ask = async href => {
    try {
      const r = await fetch(href + '?rand=' + Math.round(Math.random() * 10000000), {
        credentials: 'include',
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT)
      });
      if (r.status === 401 || (r.url && (new URL(r.url).host !== new URL(href).host || place(r.url) !== place(href)))) {
        return {gone: true};
      }
      const text = r.ok ? await r.text() : '';
      return /<feed[\s>]/.test(text) ? {text} : {refused: true};
    }
    catch (e) {
      return {lost: true};
    }
  };

  const beat = async () => {
    const mine = turn;
    const now = Date.now();
    const due = feeds.filter(href => !(known.get(href)?.next > now));
    const answers = await Promise.all(due.map(ask));
    if (mine !== turn) {
      return;
    }
    const changed = {};
    const news = new Map();
    let gone = false;
    for (const [i, href] of due.entries()) {
      const o = known.get(href) || {};
      known.set(href, o);
      const {text, gone: left, refused} = answers[i];
      if (text === undefined && !left) {
        o.wait = Math.min(refused ? REFUSED : LOST, Math.max(o.wait || 0, every) * 2);
        o.next = Date.now() + o.wait;
        continue;
      }
      o.wait = o.next = 0;
      if (left) {
        // not asked again until the worker gives another list
        feeds = feeds.filter(f => f !== href);
        gone = true;
        continue;
      }
      // the feed's own time, the first one, says when Gmail made this copy of it: it differs
      // between Google's servers with the same mail in all of them
      const at = Date.parse((/<modified>([^<]*)/.exec(text) || [])[1]) || 0;
      const told = text.replace(/<modified>[^<]*<\/modified>/, '');
      // a copy older than the one told is a server that has not caught up
      if (told !== o.told && !(at < o.at)) {
        changed[href] = text;
        news.set(o, {told, at});
      }
    }
    if (gone) {
      chrome.runtime.sendMessage({method: 'feed-gone'}).catch(() => {});
    }
    if (news.size) {
      // what the worker did not take (a check took over, it was stopped) is told again next time
      const taken = await chrome.runtime.sendMessage({method: 'feed-changed', feeds: changed}).catch(() => false);
      if (taken === true) {
        news.forEach((v, o) => Object.assign(o, v));
      }
    }
    if (mine === turn && pulse.on) {
      timer = setTimeout(beat, every);
    }
  };
  const start = () => {
    clearTimeout(timer);
    turn += 1;
    if (pulse.on) {
      beat();
    }
  };

  // seconds between two looks; no feeds: the watch ends. The same watch again changes nothing.
  let asked = '';
  pulse.watch = (list = [], seconds = 5) => {
    const key = JSON.stringify([list, seconds]);
    if (key === asked) {
      return;
    }
    asked = key;
    feeds = [...list];
    every = seconds * 1000;
    known = new Map([...known].filter(([href]) => feeds.includes(href)));
    pulse.on = feeds.length > 0;
    start();
  };

  addEventListener('online', () => {
    known.forEach(o => o.next = 0);
    start();
  });
}
