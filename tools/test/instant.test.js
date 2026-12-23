// New mail showing at once: the extension in a real Chrome against a fake Gmail on this
// computer. How long a mail takes from Gmail's feed to the number on the toolbar icon, with the
// background worker awake and with it stopped, as Chrome stops it after 30 seconds; and that the
// setting turns the watch off. First the watch itself (core/offscreen/pulse.js) alone.
// CHROME_EXT names a browser that loads an unpacked extension (see panel-open.test.js).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const https = require('https');
const {spawn, execFileSync} = require('child_process');

const EXT = path.join(__dirname, '../../extension');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const test = async (name, fn) => {
  try {
    const note = await fn();
    console.log('ok ' + name + (note ? ' - ' + note : ''));
  }
  catch (e) {
    failed += 1;
    console.log('not ok ' + name + ' - ' + e.message);
  }
};

const feed = (n, mail, at = Date.now()) => {
  const iso = t => new Date(t).toISOString().replace(/\.\d+/, '');
  return `<?xml version="1.0" encoding="UTF-8"?><feed version="0.3" xmlns="http://purl.org/atom/ns#"><title>Gmail - Inbox for user${n}@gmail.com</title><tagline>New messages in your Gmail Inbox</tagline><fullcount>${mail.length}</fullcount><link rel="alternate" href="https://mail.google.com/mail/u/${n}" type="text/html"/><modified>${iso(at)}</modified>` +
    mail.map(m => `<entry><title>${m.id}</title><summary>s</summary><link rel="alternate" href="https://mail.google.com/mail?account_id=user${n}@gmail.com&amp;message_id=${m.id}&amp;view=conv&amp;extsrc=atom" type="text/html"/><modified>${iso(m.at)}</modified><issued>${iso(m.at)}</issued><id>tag:gmail.google.com,2004:${m.id}</id><author><name>A</name><email>a@x.com</email></author></entry>`).join('') + '</feed>';
};

// core/offscreen/pulse.js with a Gmail that answers as told: answer(href) -> {status, url, text}
const watch = answer => {
  const out = {asked: [], sent: [], take: true, online: null};
  const ctx = {URL, Date, Promise, Map, Math, JSON, Object, AbortSignal, setTimeout, clearTimeout,
    addEventListener: (name, fn) => out[name] = fn,
    fetch: async href => {
      out.asked.push(href.split('?')[0]);
      const r = answer(href.split('?')[0]);
      return {status: 200, url: href, ...r, ok: (r.status || 200) === 200, text: async () => r.text};
    },
    chrome: {runtime: {sendMessage: async m => (out.sent.push(JSON.parse(JSON.stringify(m))), out.take)}}};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(EXT + '/core/offscreen/pulse.js', 'utf8'), ctx);
  out.pulse = vm.runInContext('pulse', ctx);
  return out;
};
const at = n => `https://mail.google.com/mail/u/${n}/feed/atom`;

const units = async () => {
  const t0 = Date.now();
  await test('only a feed that changed is told, and a newer copy of the same mail is no change', async () => {
    const mail = {0: [], 1: []};
    let made = t0;
    const w = watch(href => ({text: feed(/u\/(\d)/.exec(href)[1], mail[/u\/(\d)/.exec(href)[1]], made += 1000)}));
    w.pulse.watch([at(0), at(1)], 0.05);
    await sleep(180);
    assert.strictEqual(w.sent.length, 1, 'the first look tells all');
    mail[1].push({id: 'a', at: t0});
    await sleep(120);
    assert.strictEqual(w.sent.length, 2);
    assert.deepStrictEqual(Object.keys(w.sent[1].feeds), [at(1)]);
    w.pulse.watch([]);
    const n = w.asked.length;
    await sleep(120);
    assert.strictEqual(w.asked.length, n, 'no feeds: the watch ends');
    assert.strictEqual(w.pulse.on, false);
  });
  await test('a server behind the others does not take a new mail back', async () => {
    let r = {text: feed(0, [], t0)};
    const w = watch(() => r);
    w.pulse.watch([at(0)], 0.03);
    await sleep(60);
    r = {text: feed(0, [{id: 'a', at: t0}], t0 + 5000)};
    await sleep(80);
    r = {text: feed(0, [], t0)};
    await sleep(80);
    assert.strictEqual(w.sent.length, 2);
    w.pulse.watch([]);
  });
  await test('what the worker did not take is told again', async () => {
    const w = watch(() => ({text: feed(0, [], t0)}));
    w.take = false;
    w.pulse.watch([at(0)], 0.03);
    await sleep(100);
    assert.ok(w.sent.length > 1);
    w.take = true;
    await sleep(60);
    const n = w.sent.length;
    await sleep(100);
    assert.strictEqual(w.sent.length, n);
    w.pulse.watch([]);
  });
  await test('a feed Gmail refuses is asked less and less; the others as before; online asks at once', async () => {
    const w = watch(href => href === at(0) ? {status: 429} : {text: feed(1, [], t0)});
    w.pulse.watch([at(0), at(1)], 0.03);
    await sleep(500);
    const count = n => w.asked.filter(h => h === at(n)).length;
    assert.ok(count(0) <= 5, 'refused asked ' + count(0));
    assert.ok(count(1) >= 8, 'the other asked ' + count(1));
    const n = count(0);
    w.online();
    await sleep(10);
    assert.strictEqual(count(0), n + 1);
    w.pulse.watch([]);
  });
  await test('an account gone from its place asks for a check, once', async () => {
    const w = watch(href => href === at(1) ? {url: at(0), text: feed(0, [], t0)} : {text: feed(0, [], t0)});
    w.pulse.watch([at(0), at(1)], 0.03);
    await sleep(150);
    assert.strictEqual(w.sent.filter(m => m.method === 'feed-gone').length, 1);
    assert.strictEqual(w.asked.filter(h => h === at(1)).length, 1);
    w.pulse.watch([]);
  });
};

const find = () => {
  if (process.env.CHROME_EXT) {
    return process.env.CHROME_EXT;
  }
  const roots = [path.join(os.homedir(), 'Library/Caches/ms-playwright'), path.join(os.homedir(), '.cache/ms-playwright')];
  return roots.filter(fs.existsSync).flatMap(root => fs.readdirSync(root).filter(d => /^chromium-\d+$/.test(d))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
    .flatMap(d => [
      path.join(root, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
      path.join(root, d, 'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
      path.join(root, d, 'chrome-linux64/chrome'),
      path.join(root, d, 'chrome-linux/chrome')
    ])).find(fs.existsSync);
};

const real = async CHROME => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-deck-instant-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=mail.google.com',
    '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem')], {stdio: 'ignore'});
  // two accounts; past them Gmail sends to the first one
  const mail = [[], []];
  const made = [Date.now(), Date.now()];
  let asked = 0;
  const server = https.createServer({key: fs.readFileSync(path.join(tmp, 'key.pem')), cert: fs.readFileSync(path.join(tmp, 'cert.pem'))}, (req, res) => {
    const n = Number(/\/u\/(\d+)\/feed\/atom/.exec(req.url)?.[1] ?? NaN);
    if (Number.isNaN(n)) {
      return res.writeHead(404).end();
    }
    if (!mail[n]) {
      return res.writeHead(302, {location: '/mail/u/0/feed/atom'}).end();
    }
    asked += 1;
    res.writeHead(200, {'content-type': 'text/xml'}).end(feed(n, mail[n], made[n]));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const arrive = (n, id) => {
    made[n] = Date.now();
    mail[n].unshift({id, at: Date.now()});
  };
  const chrome = spawn(CHROME, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--use-mock-keychain',
    `--user-data-dir=${path.join(tmp, 'profile')}`, '--remote-debugging-port=0', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`,
    '--ignore-certificate-errors', `--host-resolver-rules=MAP mail.google.com 127.0.0.1:${server.address().port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'about:blank'], {stdio: 'ignore'});
  try {
    let port;
    const targets = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const until = async (what, fn, ms) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
        const r = await Promise.resolve().then(fn).catch(() => null);
        if (r) {
          return r;
        }
      }
      throw Error('waited for ' + what);
    };
    port = await until('Chrome', () => fs.readFileSync(path.join(tmp, 'profile/DevToolsActivePort'), 'utf8').split('\n')[0], 15000);
    const worker = async () => (await targets()).find(t => t.type === 'service_worker' && t.url.endsWith('/worker.js'));
    const id = new URL((await until('the worker', worker, 15000)).url).host;
    // a plain page of the extension reads the badge: a debugger on the worker would keep it awake
    const page = await (await fetch(`http://127.0.0.1:${port}/json/new?chrome-extension://${id}/data/ai/callback.html`, {method: 'PUT'})).json();
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise(r => ws.addEventListener('open', r));
    let n = 0;
    const run = expression => new Promise((resolve, reject) => {
      const mid = ++n;
      const h = ev => {
        const m = JSON.parse(ev.data);
        if (m.id === mid) {
          ws.removeEventListener('message', h);
          m.result?.exceptionDetails ? reject(Error(m.result.exceptionDetails.exception?.description)) : resolve(m.result?.result?.value);
        }
      };
      ws.addEventListener('message', h);
      ws.send(JSON.stringify({id: mid, method: 'Runtime.evaluate', params: {expression, awaitPromise: true, returnByValue: true}}));
    });
    const badge = () => run('chrome.action.getBadgeText({})');
    const shows = async text => {
      const t = Date.now();
      await until('the badge at ' + text, async () => await badge() === text, 20000);
      return Date.now() - t;
    };
    await until('the first check', async () => await run(`chrome.storage.session.get('accounts.count').then(o => o['accounts.count'])`) === 2, 20000);
    await sleep(1500);

    await test('a new mail is on the icon within seconds', async () => {
      arrive(1, 'one');
      const ms = await shows('1');
      assert.ok(ms < 7000, `took ${ms} ms`);
      return ms + ' ms';
    });
    await test('and with the worker stopped by Chrome as well', async () => {
      await until('the worker to stop', async () => !await worker(), 60000);
      arrive(0, 'two');
      const ms = await shows('2');
      assert.ok(ms < 7000, `took ${ms} ms`);
      return ms + ' ms';
    });
    await test('a mail read elsewhere leaves the icon as fast', async () => {
      mail[1].length = 0;
      made[1] = Date.now();
      const ms = await shows('1');
      assert.ok(ms < 7000, `took ${ms} ms`);
      return ms + ' ms';
    });
    await test('turned off in the settings, Gmail is asked no more than the period says', async () => {
      await run('chrome.storage.local.set({instant: false})');
      await sleep(1500);
      const before = asked;
      await sleep(7000);
      assert.strictEqual(asked, before);
    });
  }
  catch (e) {
    failed += 1;
    console.log('not ok the extension in a real Chrome - ' + e.message);
  }
  finally {
    chrome.kill();
    server.closeAllConnections();
    server.close();
    await sleep(500);
    fs.rmSync(tmp, {recursive: true, force: true, maxRetries: 5});
  }
};

(async () => {
  await units();
  const CHROME = find();
  if (CHROME) {
    await real(CHROME);
  }
  else {
    console.log('ok new mail in a real Chrome - skipped: no Chrome that loads an unpacked extension (set CHROME_EXT)');
  }
  process.exit(failed ? 1 : 0);
})();
