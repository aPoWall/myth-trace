const CONFIG = {
  source: 'https://api.exchange.coinbase.com/products/',
  pairs: ['BTC-USD', 'ETH-USD'],
  ranges: {
    '24h': { seconds: 86_400, interval: 900, label: '15 minutes' },
    '7d': { seconds: 604_800, interval: 3600, label: '1 hour' },
    '30d': { seconds: 2_592_000, interval: 86_400, label: '1 day' },
  },
  quotePollMs: 20_000,
  maxPollMs: 120_000,
  quoteAgeMs: 90_000,
  requestTimeoutMs: 8000,
  historyRetryMs: 60_000,
  graph: { left: 16, right: 64, top: 24, bottom: 30, ticks: 4, contours: [0.07, 0.13, 0.22, 0.34, 0.49, 0.66] },
};

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const axisPrice = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const dateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});
const tradeTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const timeTick = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' });
const dayTick = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const percent = new Intl.NumberFormat('en-US', {
  style: 'percent', maximumFractionDigits: 2, minimumFractionDigits: 2, signDisplay: 'exceptZero',
});

const get = id => document.getElementById(id);
const pairButtons = [...document.querySelectorAll('[data-pair]')];
const rangeButtons = [...document.querySelectorAll('[data-range]')];
const chart = document.querySelector('.chart');
const canvas = chart.querySelector('canvas');
const ctx = canvas.getContext('2d');
const cursor = get('chart-cursor');
const quotes = new Map();
const history = new Map();
const state = {
  pair: CONFIG.pairs[0], range: '24h', inspectTime: null,
  paused: false, quoteRequest: null, historyRequest: null, timer: null, failures: 0, quoteError: false,
};

const keyOf = () => `${state.pair}/${state.range}`;
const activeHistory = () => history.get(keyOf());
const eligible = () => !state.paused && !document.hidden && navigator.onLine;
const bucket = (now, interval) => Math.floor(now / 1000 / interval) * interval;
const priceText = value => value == null ? '—' : money.format(value);

function setText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

async function exchange(path, signal) {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(CONFIG.requestTimeoutMs)]);
  const response = await fetch(CONFIG.source + path, { signal: requestSignal, cache: 'no-store', credentials: 'omit' });
  if (!response.ok) throw new Error(`Coinbase Exchange HTTP ${response.status}`);
  return response.json();
}

function lastTrade(payload) {
  const price = Number(payload?.price);
  const time = typeof payload?.time === 'string' ? Date.parse(payload.time) : NaN;
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(time)) throw new Error('Invalid trade');
  return { price, time };
}

function candleCloses(payload, start, end, interval) {
  if (!Array.isArray(payload)) throw new Error('Invalid candle history');
  const points = new Map();
  for (const [timestamp, , , , close] of payload) {
    if (!Number.isFinite(timestamp) || !Number.isFinite(close) || close <= 0 || timestamp < start || timestamp >= end) continue;
    points.set(timestamp, { time: (timestamp + interval) * 1000, price: close });
  }
  if (points.size < 2) throw new Error('Incomplete candle history');
  return [...points.values()].sort((first, second) => first.time - second.time);
}

async function refreshQuotes() {
  if (!eligible() || state.quoteRequest) return;
  const controller = new AbortController();
  state.quoteRequest = controller;
  const result = await Promise.allSettled(CONFIG.pairs.map(async pair =>
    lastTrade(await exchange(`${pair}/ticker`, controller.signal))));
  if (state.quoteRequest !== controller) return;
  state.quoteRequest = null;
  let failed = false;
  result.forEach((item, index) => {
    if (item.status === 'fulfilled') {
      const pair = CONFIG.pairs[index];
      if (!quotes.has(pair) || item.value.time >= quotes.get(pair).time) quotes.set(pair, item.value);
    } else {
      failed = true;
    }
  });
  state.quoteError = failed;
  state.failures = failed ? state.failures + 1 : 0;
  renderQuotes();
  schedule();
}

function schedule() {
  if (!eligible()) return;
  const delay = Math.min(CONFIG.maxPollMs, CONFIG.quotePollMs * 2 ** state.failures);
  state.timer = window.setTimeout(sync, delay);
}

async function refreshHistory() {
  if (!eligible() || state.historyRequest) return;
  const key = keyOf();
  const { interval, seconds } = CONFIG.ranges[state.range];
  const entry = history.get(key) || { points: [], requestedEnd: 0, nextTry: 0, error: false };
  const now = Date.now();
  const end = bucket(now, interval);
  if (end === entry.requestedEnd || now < entry.nextTry) return;
  const start = end - seconds - interval;
  const controller = new AbortController();
  state.historyRequest = controller;
  history.set(key, entry);
  try {
    const params = new URLSearchParams({
      granularity: interval,
      start: new Date(start * 1000).toISOString(),
      end: new Date(end * 1000).toISOString(),
    });
    const data = await exchange(`${state.pair}/candles?${params}`, controller.signal);
    if (state.historyRequest !== controller) return;
    entry.points = candleCloses(data, start, end, interval);
    if (entry.points.at(-1).time === end * 1000) {
      entry.requestedEnd = end;
      entry.nextTry = 0;
    } else {
      entry.nextTry = Date.now() + CONFIG.historyRetryMs;
    }
    entry.error = false;
  } catch {
    if (state.historyRequest !== controller) return;
    entry.nextTry = Date.now() + CONFIG.historyRetryMs;
    entry.error = true;
  }
  state.historyRequest = null;
  renderHistory();
}

function sync() {
  clearTimeout(state.timer);
  renderQuotes();
  renderHistory();
  refreshQuotes();
  refreshHistory();
}

function stop() {
  clearTimeout(state.timer);
  state.quoteRequest?.abort();
  state.historyRequest?.abort();
  state.quoteRequest = null;
  state.historyRequest = null;
}

function renderQuotes() {
  const quote = quotes.get(state.pair);
  for (const button of pairButtons) {
    setText(button.querySelector('strong'), priceText(quotes.get(button.dataset.pair)?.price));
  }
  setText(get('spot-market'), state.pair.replace('-', ' / '));
  setText(get('spot-price'), priceText(quote?.price));
  const time = get('spot-time').querySelector('time');
  if (quote) time.dateTime = new Date(quote.time).toISOString();
  else time.removeAttribute('datetime');
  setText(time, quote ? `${tradeTime.format(quote.time)} UTC` : '');

  const status = get('feed-status');
  const stale = [...quotes.values()].some(item => Date.now() - item.time > CONFIG.quoteAgeMs);
  let mode = 'live';
  let message = 'Live · every 20 s';
  if (!navigator.onLine) {
    mode = 'error';
    message = 'Offline · showing available data';
  } else if (state.paused) {
    mode = 'paused';
    message = 'Paused · refresh stopped';
  } else if (state.quoteError) {
    mode = 'error';
    message = quotes.size ? 'Feed unavailable · showing last received prices' : 'Feed unavailable · retrying';
  } else if (stale) {
    mode = 'error';
    message = 'Delayed · check last trade time';
  } else if (quotes.size < CONFIG.pairs.length) {
    mode = 'loading';
    message = 'Connecting…';
  }
  status.dataset.state = mode;
  setText(status, message);
  setText(get('feed-toggle'), state.paused ? 'Resume updates' : 'Pause updates');
}

function renderHistory() {
  const { interval, label } = CONFIG.ranges[state.range];
  const entry = activeHistory();
  const points = entry?.points || [];
  const upToDate = points.at(-1)?.time / 1000 >= bucket(Date.now(), interval) - interval;
  const message = get('chart-message');
  const hasData = points.length > 0;
  const text = hasData
    ? (entry.error || !upToDate ? 'History delayed · showing available closes' : '')
    : (entry?.error || !navigator.onLine ? 'History unavailable'
      : state.paused ? 'Updates paused · resume to load history' : 'Loading history…');

  message.hidden = !text;
  message.dataset.kind = hasData ? 'notice' : 'empty';
  setText(message, text);
  setText(get('chart-period'), `Close · ${label}`);
  setText(get('range-label'), `${state.range.toUpperCase()} close history`);
  if (hasData) {
    const change = points.at(-1).price / points[0].price - 1;
    const values = points.map(point => point.price);
    setText(get('history-change'), percent.format(change));
    setText(get('history-bounds'), `${priceText(Math.min(...values))} / ${priceText(Math.max(...values))}`);
  } else {
    setText(get('history-change'), '—');
    setText(get('history-bounds'), '—');
  }
  cursor.disabled = !hasData;
  cursor.max = Math.max(0, points.length - 1);
  canvas.classList.toggle('inspectable', hasData);
  renderCursor();
}

function renderCursor() {
  const points = activeHistory()?.points || [];
  const index = state.inspectTime === null ? points.length - 1 : nearest(points, state.inspectTime);
  const point = points[index];
  if (point) {
    const reading = `${dateTime.format(point.time)} UTC · ${priceText(point.price)}`;
    cursor.value = index;
    cursor.setAttribute('aria-valuetext', reading);
    setText(get('chart-reading'), reading);
  } else {
    cursor.removeAttribute('aria-valuetext');
    setText(get('chart-reading'), '—');
  }
  draw(points, index);
}

function nearest(points, time) {
  let index = 0;
  while (index < points.length - 1 && time > (points[index].time + points[index + 1].time) / 2) index++;
  return index;
}

function plotBox() {
  const margin = CONFIG.graph;
  return { left: margin.left, right: chart.clientWidth - margin.right, top: margin.top, bottom: chart.clientHeight - margin.bottom };
}

function trace(ridge, offset = 0) {
  ctx.beginPath();
  ridge.forEach(([x, y], index) => {
    if (index === 0) ctx.moveTo(x, y + offset);
    else ctx.lineTo(x, y + offset);
  });
}

function draw(points, selected) {
  if (!ctx) return;
  const width = chart.clientWidth;
  const height = chart.clientHeight;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(width * scale)) canvas.width = Math.round(width * scale);
  if (canvas.height !== Math.round(height * scale)) canvas.height = Math.round(height * scale);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const { left, right, top, bottom } = plotBox();
  const h = bottom - top;
  const w = right - left;
  const values = points.map(point => point.price);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = Math.max(high - low, high * .0002);
  const floor = low - span * .12;
  const ceiling = high + span * .12;
  const first = points[0]?.time;
  const last = points.at(-1)?.time;
  const ticks = CONFIG.graph.ticks;
  ctx.font = '10px Menlo, monospace';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 1;

  for (let tick = 0; tick <= ticks; tick++) {
    const fraction = tick / ticks;
    const x = left + fraction * w;
    const y = top + fraction * h;
    ctx.beginPath();
    ctx.strokeStyle = '#283440';
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    if (!points.length) continue;
    ctx.fillStyle = '#a4b1bd';
    ctx.textAlign = 'left';
    ctx.fillText(axisPrice.format(ceiling - fraction * (ceiling - floor)), right + 8, y);
    if (width < 490 && tick % 2 !== 0) continue;
    ctx.textAlign = tick === 0 ? 'left' : tick === ticks ? 'right' : 'center';
    const formatter = state.range === '24h' ? timeTick : dayTick;
    ctx.fillText(formatter.format(first + fraction * (last - first)), x, bottom + 15);
  }

  if (!points.length) return;
  const ridge = points.map(point => [
    left + ((point.time - first) / (last - first)) * w,
    top + (1 - (point.price - floor) / (ceiling - floor)) * h,
  ]);
  trace(ridge);
  ctx.lineTo(right, bottom);
  ctx.lineTo(left, bottom);
  ctx.closePath();
  ctx.save();
  ctx.clip();
  const fill = ctx.createLinearGradient(0, top, 0, bottom);
  fill.addColorStop(0, '#9cc2da70');
  fill.addColorStop(.52, '#48677b70');
  fill.addColorStop(1, '#16233040');
  ctx.fillStyle = fill;
  ctx.fillRect(left, top, w, h);
  ctx.strokeStyle = '#a1c8e02b';
  for (const step of CONFIG.graph.contours) {
    trace(ridge, step * h);
    ctx.stroke();
  }
  ctx.restore();

  trace(ridge);
  ctx.strokeStyle = '#bfd6e8';
  ctx.lineWidth = 1.65;
  ctx.lineJoin = 'round';
  ctx.stroke();

  const [x, y] = ridge[selected];
  ctx.beginPath();
  ctx.strokeStyle = '#96bed6a0';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 5]);
  ctx.moveTo(x, top);
  ctx.lineTo(x, bottom);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(x, y, 4, 0, Math.PI * 2);
  ctx.fillStyle = '#eff8ff';
  ctx.fill();
}

function changeSelection(key, value) {
  if (state[key] === value) return;
  state.historyRequest?.abort();
  state.historyRequest = null;
  state[key] = value;
  state.inspectTime = null;
  for (const button of pairButtons) button.setAttribute('aria-pressed', button.dataset.pair === state.pair);
  for (const button of rangeButtons) button.setAttribute('aria-pressed', button.dataset.range === state.range);
  renderQuotes();
  renderHistory();
  refreshHistory();
}

function inspectPointer(event) {
  const points = activeHistory()?.points || [];
  if (!points.length) return;
  const { left, right } = plotBox();
  const offset = event.clientX - canvas.getBoundingClientRect().left;
  const fraction = Math.max(0, Math.min(1, (offset - left) / (right - left)));
  const time = points[0].time + fraction * (points.at(-1).time - points[0].time);
  const point = points[nearest(points, time)];
  if (state.inspectTime === point.time) return;
  state.inspectTime = point.time;
  renderCursor();
}

for (const button of pairButtons) button.addEventListener('click', () => changeSelection('pair', button.dataset.pair));
for (const button of rangeButtons) button.addEventListener('click', () => changeSelection('range', button.dataset.range));
cursor.addEventListener('input', () => {
  state.inspectTime = activeHistory().points[Number(cursor.value)].time;
  renderCursor();
});
canvas.addEventListener('pointermove', event => {
  if (event.pointerType === 'mouse') inspectPointer(event);
});
canvas.addEventListener('pointerdown', inspectPointer);
get('feed-toggle').addEventListener('click', () => {
  state.paused = !state.paused;
  if (state.paused) stop();
  sync();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stop();
  else sync();
});
window.addEventListener('online', sync);
window.addEventListener('offline', () => { stop(); sync(); });
window.addEventListener('pagehide', stop);
window.addEventListener('pageshow', event => { if (event.persisted) sync(); });
new ResizeObserver(renderCursor).observe(chart);
sync();
