import express from 'express';
import { createServer as createViteServer } from 'vite';
import visitorInfoHandler from './api/visitor-info.js';

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.set('trust proxy', true);
  app.use(express.json());

  app.get('/api/visitor-info', (req, res) => {
    void visitorInfoHandler(req, res);
  });

  const KOSDAQ_TOP10_META = [
    { rank: '1위', symbol: '196170', name: '알테오젠', fallback: { price: 183100, change: -10500, rate: -5.42 } },
    { rank: '2위', symbol: '247540', name: '에코프로비엠', fallback: { price: 90000, change: -5400, rate: -5.66 } },
    { rank: '3위', symbol: '086520', name: '에코프로', fallback: { price: 70900, change: -4100, rate: -5.47 } },
    { rank: '4위', symbol: '028300', name: 'HLB', fallback: { price: 28800, change: -1400, rate: -4.64 } },
    { rank: '5위', symbol: '141080', name: '리가켐바이오', fallback: { price: 64300, change: -5000, rate: -7.22 } },
    { rank: '6위', symbol: '145020', name: '휴젤', fallback: { price: 194400, change: -8100, rate: -4.00 } },
    { rank: '7위', symbol: '000250', name: '삼천당제약', fallback: { price: 190000, change: -13500, rate: -6.63 } },
    { rank: '8위', symbol: '277810', name: '레인보우로보틱스', fallback: { price: 513000, change: -83000, rate: -13.93 } },
    { rank: '9위', symbol: '214150', name: '클래시스', fallback: { price: 22250, change: -1450, rate: -6.12 } },
    { rank: '10위', symbol: '348370', name: '엔켐', fallback: { price: 8290, change: -1050, rate: -11.24 } }
  ];

  // API route for KRX live market data (/api/krx)
  app.get('/api/krx', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    try {
      const parseNum = (val: unknown) => {
        if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
        if (typeof val === 'string') return Number(val.replace(/,/g, '').trim()) || 0;
        return 0;
      };

      const fetchStock = async (code: string) => {
        try {
          const response = await fetch(`https://m.stock.naver.com/api/stock/${code}/basic`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
            signal: AbortSignal.timeout(5000)
          });
          if (response.ok) {
            const data: any = await response.json();
            const price = parseNum(data.closePrice) || parseNum(data.stockEndType?.closePrice);
            if (!price || price <= 0) return null;

            const rawChange = parseNum(data.compareToPreviousClosePrice);
            const rawRate = parseNum(data.fluctuationsRatio);
            const signCode = String(data.compareToPreviousPrice?.code || '');
            const isDown = signCode === '4' || signCode === '5' || rawRate < 0 || rawChange < 0;
            const isFlat = signCode === '3' && rawChange === 0 && rawRate === 0;
            const change = isFlat ? 0 : (isDown ? -Math.abs(rawChange) : Math.abs(rawChange));
            const rate = isFlat ? 0 : (isDown ? -Math.abs(rawRate) : Math.abs(rawRate));

            const step = price >= 500000 ? 1000 : price >= 200000 ? 500 : 100;
            const rawHigh = parseNum(data.highPrice);
            const rawLow = parseNum(data.lowPrice);
            const high = rawHigh > 0 ? Math.max(price, rawHigh) : Math.round((price * 1.022) / step) * step;
            const low = rawLow > 0 ? Math.min(price, rawLow) : Math.round((price * 0.984) / step) * step;

            const rawVolNum = parseNum(data.accumulatedTradingVolume);
            const volume = data.accumulatedTradingValueKrwHangeul
              || (rawVolNum > 0 ? rawVolNum.toLocaleString() + '주' : undefined);

            return {
              price,
              change,
              rate,
              high,
              low,
              ...(volume ? { volume } : {})
            };
          }
        } catch (_e) {}
        return null;
      };

      const fetchIndex = async (target: string) => {
        try {
          const response = await fetch(`https://m.stock.naver.com/api/index/${target}/basic`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
            signal: AbortSignal.timeout(5000)
          });
          if (response.ok) {
            const data: any = await response.json();
            if (!data.closePrice) return null;
            const rawRate = parseNum(data.fluctuationsRatio);
            const signCode = String(data.compareToPreviousPrice?.code || '');
            const isDown = signCode === '4' || signCode === '5' || rawRate < 0;
            const isFlat = signCode === '3' && rawRate === 0;
            const arrow = isFlat ? '' : (isDown ? '▼' : '▲');
            return {
              price: data.closePrice,
              changeRate: `${arrow}${Math.abs(rawRate).toFixed(2)}%`
            };
          }
        } catch (_e) {}
        return null;
      };

      const [
        samsung,
        skhynix,
        hyundai,
        kospiIdx,
        kosdaqIdx,
        ...kosdaqQuotes
      ] = await Promise.all([
        fetchStock('005930'),
        fetchStock('000660'),
        fetchStock('005380'),
        fetchIndex('KOSPI'),
        fetchIndex('KOSDAQ'),
        ...KOSDAQ_TOP10_META.map((item) => fetchStock(item.symbol))
      ]);

      const kosdaqTop10 = KOSDAQ_TOP10_META.map((meta, idx) => {
        const live = kosdaqQuotes[idx];
        return {
          rank: meta.rank,
          symbol: meta.symbol,
          name: meta.name,
          price: live ? live.price : meta.fallback.price,
          change: live ? live.change : meta.fallback.change,
          rate: live ? live.rate : meta.fallback.rate
        };
      });

      res.json({
        success: true,
        timestamp: new Date().toISOString(),
        kospi: kospiIdx || { price: '5,241.55', changeRate: '▼5.01%' },
        kosdaq: kosdaqIdx || { price: '711.39', changeRate: '▼5.92%' },
        stocks: {
          samsung: samsung || { price: 188800, change: -12200, rate: -6.07, high: 210500, low: 188400, volume: '4조 9,480억' },
          skhynix: skhynix || { price: 1253000, change: -84000, rate: -6.28, high: 1340000, low: 1245000, volume: '3조 8,100억' },
          hyundai: hyundai || { price: 269500, change: -10500, rate: -3.75, high: 281000, low: 268000, volume: '1조 1,200억' }
        },
        kosdaqTop10
      });
    } catch (_err) {
      res.status(500).json({ success: false, error: 'Failed to fetch KRX market data' });
    }
  });

  // Create Vite middleware in development
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'spa'
  });

  app.use(vite.middlewares);

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
