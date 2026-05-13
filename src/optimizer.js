import dayjs from 'dayjs';
import { getExchange } from './exchange.js';
import { CONFIG } from './config.js';

const FIVE_MINUTES_MS = 5 * 60 * 1000;

const MIN_RANGE = 150;
const MAX_RANGE = 600;

const RR_VALUES = [2, 2.5, 3];

const CUTOFF_VALUES = [14, 14.5, 15];

function toCandle(raw) {
  return {
    ts: raw[0],
    date: dayjs(raw[0]).format('YYYY-MM-DD'),
    hour: dayjs(raw[0]).hour(),
    minute: dayjs(raw[0]).minute(),
    close: raw[4],
    high: raw[2],
    low: raw[3]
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

    if (Date.now() - cursor < FIVE_MINUTES_MS) {
      break;
    }

    await new Promise(resolve =>
      setTimeout(resolve, 150)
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

  const rangeCandles =
    dayCandles.filter(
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

  if (
    size < MIN_RANGE ||
    size > MAX_RANGE
  ) {
    return null;
  }

  return {
    high,
    low
  };
}

function runTrade(dayCandles, range, rr, cutoffHour) {

  const afterRange =
    dayCandles.filter(c => {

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

    const decimalHour =
      c.hour + (c.minute / 60);

    if (decimalHour > cutoffHour) {
      return null;
    }

    // LONG ONLY
    if (c.close <= range.high) {
      continue;
    }

    const entry = c.close;

    const stop = range.low;

    const risk = entry - stop;

    const take = entry + risk * rr;

    for (let j = i + 1; j < afterRange.length; j++) {

      const next = afterRange[j];

      if (next.low <= stop) {
        return -1;
      }

      if (next.high >= take) {
        return rr;
      }
    }

    return 0;
  }

  return null;
}

async function run() {

  const exchange =
    await getExchange();

  console.log('Downloading candles...');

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

  for (const rr of RR_VALUES) {

    for (const cutoff of CUTOFF_VALUES) {

      let totalR = 0;

      let wins = 0;

      let losses = 0;

      for (const [date, dayCandles] of days) {

        const range =
          getOpeningRange(dayCandles);

        if (!range) continue;

        const result =
          runTrade(
            dayCandles,
            range,
            rr,
            cutoff
          );

        if (result === null) continue;

        totalR += result;

        if (result > 0) wins++;

        if (result < 0) losses++;
      }

      const totalTrades =
        wins + losses;

      const winrate =
        totalTrades > 0
          ? (wins / totalTrades) * 100
          : 0;

      const expectancy =
        totalTrades > 0
          ? totalR / totalTrades
          : 0;

      results.push({
        rr,
        cutoff,
        trades: totalTrades,
        wins,
        losses,
        totalR: totalR.toFixed(2),
        winrate:
          winrate.toFixed(2) + '%',
        expectancy:
          expectancy.toFixed(3)
      });
    }
  }

  results.sort(
    (a, b) =>
      parseFloat(b.totalR) -
      parseFloat(a.totalR)
  );

  console.table(results);
}

run();