import dayjs from 'dayjs';
import { getExchange } from './exchange.js';
import { CONFIG } from './config.js';

const FIVE_MINUTES_MS = 5 * 60 * 1000;

const MIN_RANGE = 150;
const MAX_RANGE = 600;

const MAX_BREAKOUT_HOUR = 15;

function toCandle(raw) {
  return {
    ts: raw[0],
    time: dayjs(raw[0]).format('YYYY-MM-DD HH:mm'),
    date: dayjs(raw[0]).format('YYYY-MM-DD'),
    hour: dayjs(raw[0]).hour(),
    minute: dayjs(raw[0]).minute(),
    open: raw[1],
    high: raw[2],
    low: raw[3],
    close: raw[4],
    volume: raw[5]
  };
}

async function fetchCandles(exchange, symbol, timeframe, days = 60) {

  const since =
    Date.now() - days * 24 * 60 * 60 * 1000;

  const all = [];

  let cursor = since;

  while (true) {

    const batch = await exchange.fetchOHLCV(
      symbol,
      timeframe,
      cursor,
      300
    );

    if (!batch || batch.length === 0) break;

    all.push(...batch);

    const lastTs = batch[batch.length - 1][0];

    cursor = lastTs + FIVE_MINUTES_MS;

    console.log('Loaded candles:', all.length);

    if (Date.now() - cursor < FIVE_MINUTES_MS) {
      break;
    }

    await new Promise(resolve =>
      setTimeout(resolve, 250)
    );
  }

  return all;
}

function groupByDate(candles) {

  const days = new Map();

  for (const c of candles) {

    if (!days.has(c.date)) {
      days.set(c.date, []);
    }

    days.get(c.date).push(c);
  }

  return [...days.entries()];
}

function getOpeningRange(dayCandles) {

  const rangeCandles = dayCandles.filter(
    c =>
      c.hour === CONFIG.nySessionHourUTC &&
      c.minute < 30
  );

  if (rangeCandles.length < 6) {
    return null;
  }

  const high =
    Math.max(...rangeCandles.map(c => c.high));

  const low =
    Math.min(...rangeCandles.map(c => c.low));

  const size = high - low;

  // range filter
  if (
    size < MIN_RANGE ||
    size > MAX_RANGE
  ) {
    return null;
  }

  return {
    high,
    low,
    size
  };
}

function findLONGTrade(dayCandles, range) {

  const afterRange = dayCandles.filter(c => {

    const d = dayjs(c.ts);

    return (
      d.hour() > CONFIG.nySessionHourUTC ||
      (
        d.hour() === CONFIG.nySessionHourUTC &&
        d.minute() >= 30
      )
    );
  });

  for (let i = 0; i < afterRange.length; i++) {

    const c = afterRange[i];

    // time filter
    if (c.hour > MAX_BREAKOUT_HOUR) {
      return null;
    }

    // LONG ONLY
    if (c.close <= range.high) {
      continue;
    }

    const entry = c.close;

    const stop = range.low;

    const risk = entry - stop;

    const take =
      entry + risk * CONFIG.riskReward;

    let result = 'OPEN';

    for (let j = i + 1; j < afterRange.length; j++) {

      const next = afterRange[j];

      if (next.low <= stop) {
        result = 'LOSS';
        break;
      }

      if (next.high >= take) {
        result = 'WIN';
        break;
      }
    }

    return {
      direction: 'LONG',
      result,
      entry,
      stop,
      take,
      risk,
      r:
        result === 'WIN'
          ? CONFIG.riskReward
          : result === 'LOSS'
            ? -1
            : 0,
      breakoutTime: c.time,
      rangeSize: range.size
    };
  }

  return null;
}

function summarize(trades) {

  const closed =
    trades.filter(
      t =>
        t.result === 'WIN' ||
        t.result === 'LOSS'
    );

  const wins =
    closed.filter(
      t => t.result === 'WIN'
    ).length;

  const losses =
    closed.filter(
      t => t.result === 'LOSS'
    ).length;

  const open =
    trades.filter(
      t => t.result === 'OPEN'
    ).length;

  const totalR =
    closed.reduce(
      (sum, t) => sum + t.r,
      0
    );

  const winrate =
    closed.length > 0
      ? (wins / closed.length) * 100
      : 0;

  const expectancy =
    closed.length > 0
      ? totalR / closed.length
      : 0;

  console.log('');
  console.log('======================');
  console.log('Closed Trades:', closed.length);
  console.log('Wins:', wins);
  console.log('Losses:', losses);
  console.log('Open:', open);
  console.log(
    'Winrate:',
    winrate.toFixed(2) + '%'
  );
  console.log(
    'Total R:',
    totalR.toFixed(2)
  );
  console.log(
    'Expectancy:',
    expectancy.toFixed(3)
  );
  console.log('======================');
}

async function run() {

  const exchange =
    await getExchange();

  console.log(
    'Downloading candles...'
  );

  const rawCandles =
    await fetchCandles(
      exchange,
      CONFIG.symbol,
      CONFIG.timeframe,
      60
    );

  const candles =
    rawCandles.map(toCandle);

  const days =
    groupByDate(candles);

  const results = [];

  for (const [date, dayCandles] of days) {

    const range =
      getOpeningRange(dayCandles);

    if (!range) continue;

    const trade =
      findLONGTrade(
        dayCandles,
        range
      );

    if (!trade) continue;

    results.push({
      date,
      result: trade.result,
      r: trade.r,
      entry: trade.entry,
      stop: trade.stop,
      take: trade.take,
      risk: trade.risk,
      rangeSize: trade.rangeSize,
      breakoutTime: trade.breakoutTime
    });
  }

  console.table(results);

  summarize(results);
}

run();