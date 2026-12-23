/* global checkEmails, offscreen, repeater, log */

/*
 * New Gmail mail at once: the offscreen document looks at the feeds of the accounts the last
 * check found every few seconds (core/offscreen/pulse.js) and hands over the ones that changed.
 * The regular check (core/repeater.js) stays: it finds the accounts and asks the other services.
 */
{
  const EVERY = 5; // seconds, while the user is at the computer
  const AWAY = 30; // seconds, with nobody at it or the screen locked

  const sync = async () => {
    const prefs = await chrome.storage.local.get({
      'instant': true,
      'idle-detection': 5 // minutes
    });
    const objs = prefs.instant === false ? [] : await checkEmails.getCached();
    const feeds = [...new Set((objs || []).filter(o => o.href && !o.xml.service).map(o => o.href))].sort();
    if (feeds.length === 0) {
      // nothing to watch: no document is made to be told so
      const open = await chrome.runtime.getContexts({contextTypes: ['OFFSCREEN_DOCUMENT']});
      return open.length ? offscreen.command({cmd: 'watch', feeds}) : undefined;
    }
    const state = await chrome.idle.queryState(prefs['idle-detection'] * 60);
    return offscreen.command({cmd: 'watch', feeds, every: state === 'active' ? EVERY : AWAY});
  };
  // one after the other, so the last one asked for is the one that stands
  let queue = Promise.resolve();
  self.Live = {
    sync: () => queue = queue.then(sync).catch(e => log('[live]', e?.message || e))
  };

  chrome.idle.onStateChanged.addListener(() => self.Live.sync());
  chrome.storage.onChanged.addListener((ps, area) => {
    if (area === 'local' && ps.instant) {
      self.Live.sync();
    }
  });
  chrome.runtime.onMessage.addListener((request, sender, response) => {
    if (request.method === 'feed-changed') {
      checkEmails.changed(request.feeds).then(response, () => response(false));
      return true;
    }
    if (request.method === 'feed-gone') {
      repeater.reset('feed.gone');
    }
  });
}
