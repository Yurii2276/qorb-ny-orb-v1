import ccxt from 'ccxt';

export async function getExchange() {
  const exchange = new ccxt.okx({
    enableRateLimit: true
  });

  await exchange.loadMarkets();

  return exchange;
}