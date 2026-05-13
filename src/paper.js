import fs from 'fs';
import dayjs from 'dayjs';
import { getExchange } from './exchange.js';
import { CONFIG } from './config.js';

const MIN_RANGE = 150;
const MAX_RANGE = 600;
const RR = 3;
const CUTOFF_HOUR = 14;
const CHECK_INTERVAL_MS = 60 * 1000;

const TRADE_LOG = 'logs/paper-trades.csv';

let state = {
  currentDate: null,
  range: null,
  trade: null,
  doneForDay: false
};

function ensureLogFile() {
  if (!fs.existsSync('logs')) {
    fs.mkdirSync('logs');
  }

  if (!fs.existsSync(TRADE_LOG)) {
    fs.writeFileSync(
      TRADE_LOG,
      'date,time,event,direction,entry,stop,take,result,price\n'
    );
  }
}

function logTrade(row) {
  const line = [
    row.date,
    row.time,
    row.event,
    row.direction ?? '',
    row.entry ?? '',
    row.stop ?? '',
    row.take ?? '',
    row.result ?? '',
    row.price ?? ''
  ].join(',') + '\n';

  fs.appendFileSync(TRADE_LOG, line);
}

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

function resetIfNewDay(today) {
  if (state.currentDate !== today) {
    state = {
      currentDate: today,
      range: null,
      trade: null,
      doneForDay: false
    };

    console.log('');
    console.log('==============================');
    console.log('New trading day:', today);
    console.log('==============================');
  }
}

function buildOpeningRange(candles, today) {
  const rangeCandles = candles.filter(c =>
    c.date === today &&
    c.hour === CONFIG.nySessionHourUTC &&
    c.minute < 30
  );

  if (rangeCandles.length < 6) {
    return null;
  }

  const high = Math.max(...rangeCandles.map(c => c.high));
  const low = Math.min(...rangeCandles.map(c => c.low));
  const size = high - low;

  if (size < MIN_RANGE || size > MAX_RANGE) {
    return {
      valid: false,
      high,
      low,
      size,
      reason: 'RANGE_FILTER'
    };
  }

  return {
    valid: true,
    high,
    low,
    size
  };
}

function findLatestClosedCandle(candles) {
  if (candles.length < 2) return null;

  return candles[candles.length - 2];
}

async function tick(exchange) {
  const raw = await exchange.fetchOHLCV(
    CONFIG.symbol,
    CONFIG.timeframe,
    undefined,
    300
  );

  const candles = raw.map(toCandle);
  const last = findLatestClosedCandle(candles);

  if (!last) {
    console.log('No closed candle yet.');
    return;
  }

  const today = last.date;

  resetIfNewDay(today);

  console.log(
    `[${dayjs().format('YYYY-MM-DD HH:mm:ss')}] Last closed: ${last.time} close=${last.close}`
  );

  if (!state.range) {
    const range = buildOpeningRange(candles, today);

    if (!range) {
      console.log('Waiting for opening range...');
      return;
    }

    state.range = range;

    if (!range.valid) {
      console.log(
        `Opening range invalid. Size=${range.size.toFixed(2)} Reason=${range.reason}`
      );

      state.doneForDay = true;
      return;
    }

    console.log(
      `Opening range ready. High=${range.high}, Low=${range.low}, Size=${range.size.toFixed(2)}`
    );
  }

  if (state.doneForDay) {
    console.log('Done for day.');
    return;
  }

  const decimalHour = last.hour + last.minute / 60;

  if (!state.trade && decimalHour > CUTOFF_HOUR) {
    console.log('Cutoff passed. No trade today.');
    state.doneForDay = true;
    return;
  }

  if (!state.trade) {
    if (last.close > state.range.high) {
      const entry = last.close;
      const stop = state.range.low;
      const risk = entry - stop;
      const take = entry + risk * RR;

      state.trade = {
        direction: 'LONG',
        entry,
        stop,
        take,
        openedAt: last.time
      };

      console.log('');
      console.log('PAPER LONG OPENED');
      console.log('Entry:', entry);
      console.log('Stop:', stop);
      console.log('Take:', take);
      console.log('');

      logTrade({
        date: today,
        time: last.time,
        event: 'OPEN',
        direction: 'LONG',
        entry,
        stop,
        take,
        price: last.close
      });

      return;
    }

    console.log('No LONG breakout yet.');
    return;
  }

  if (state.trade) {
    const trade = state.trade;

    if (last.low <= trade.stop) {
      console.log('');
      console.log('PAPER LONG CLOSED: LOSS');
      console.log('Price touched stop:', trade.stop);
      console.log('');

      logTrade({
        date: today,
        time: last.time,
        event: 'CLOSE',
        direction: 'LONG',
        entry: trade.entry,
        stop: trade.stop,
        take: trade.take,
        result: 'LOSS',
        price: trade.stop
      });

      state.doneForDay = true;
      return;
    }

    if (last.high >= trade.take) {
      console.log('');
      console.log('PAPER LONG CLOSED: WIN');
      console.log('Price touched take:', trade.take);
      console.log('');

      logTrade({
        date: today,
        time: last.time,
        event: 'CLOSE',
        direction: 'LONG',
        entry: trade.entry,
        stop: trade.stop,
        take: trade.take,
        result: 'WIN',
        price: trade.take
      });

      state.doneForDay = true;
      return;
    }

    console.log(
      `Trade open. Entry=${trade.entry} Stop=${trade.stop} Take=${trade.take}`
    );
  }
}

async function run() {
  ensureLogFile();

  const exchange = await getExchange();

  console.log('QORB NY ORB v1.5 paper bot started');
  console.log('Symbol:', CONFIG.symbol);
  console.log('Timeframe:', CONFIG.timeframe);
  console.log('Mode: PAPER ONLY');
  console.log('LONG ONLY | RR=3 | Cutoff=14:00 UTC');

  await tick(exchange);

  setInterval(async () => {
    try {
      await tick(exchange);
    } catch (err) {
      console.error('Tick error:', err.message);
    }
  }, CHECK_INTERVAL_MS);
}

run();