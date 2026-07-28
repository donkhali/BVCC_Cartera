// --- CONFIGURACIÓN E INICIALIZACIÓN DE INDEXEDDB ---
const DB_NAME = 'BVC_Portfolio_DB';
const DB_VERSION = 1;
let db = null;
let currentAutoBCVRate = null;

function initDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (e) => {
      const dbInstance = e.target.result;
      
      if (!dbInstance.objectStoreNames.contains('trades')) {
        const tradeStore = dbInstance.createObjectStore('trades', { keyPath: 'id', autoIncrement: true });
        tradeStore.createIndex('ticker', 'ticker', { unique: false });
      }

      if (!dbInstance.objectStoreNames.contains('market')) {
        dbInstance.createObjectStore('market', { keyPath: 'ticker' });
      }
    };

    request.onsuccess = (e) => {
      db = e.target.result;
      resolve(db);
    };

    request.onerror = (e) => reject(e.target.error);
  });
}

// --- CONSULTA BCV AUTOMÁTICA ---

async function fetchBCVRate() {
  try {
    const res1 = await fetch('https://ve.dolarapi.com/v1/dolares/oficial');
    if (res1.ok) {
      const data1 = await res1.json();
      if (data1 && data1.promedio) return parseFloat(data1.promedio);
    }
  } catch (err) {
    console.warn('Servidor 1 BCV offline, probando alternativa...');
  }

  try {
    const res2 = await fetch('https://pydolarvenezuela-api.vercel.app/api/v1/dollar?page=bcv');
    if (res2.ok) {
      const data2 = await res2.json();
      if (data2 && data2.monitors && data2.monitors.usd) {
        return parseFloat(data2.monitors.usd.price);
      }
    }
  } catch (err) {
    console.warn('Servidor 2 BCV offline');
  }

  return null;
}

async function syncBCVAndAutoUpdatePortfolio() {
  const badge = document.getElementById('bcv-live-badge');
  if (badge) badge.textContent = 'Buscando BCV...';
  
  const rate = await fetchBCVRate();
  
  if (rate) {
    currentAutoBCVRate = rate;
    if (badge) {
      badge.textContent = `BCV Oficial: ${rate.toFixed(2)} Bs./$`;
      badge.style.color = 'var(--success)';
    }

    const marketInput = document.getElementById('market-rate-bcv');
    const tradeInput = document.getElementById('trade-rate-usd');

    if (marketInput) marketInput.value = rate.toFixed(2);
    if (tradeInput) tradeInput.value = rate.toFixed(2);

    await updateAllMarketItemsWithNewRate(rate);
  } else {
    if (badge) {
      badge.textContent = 'BCV Offline (Modo Manual)';
      badge.style.color = 'var(--danger)';
    }
  }
}

async function updateAllMarketItemsWithNewRate(newRate) {
  const marketItems = await getAllMarketData();
  for (const item of marketItems) {
    item.rateBCV = newRate;
    await updateMarketData(item);
  }
}

// --- OPERACIONES DE BASE DE DATOS (IndexedDB) ---

function addTrade(trade) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['trades'], 'readwrite');
    tx.objectStore('trades').add(trade);
    tx.oncomplete = () => resolve();
    tx.onerror = (e) => reject(e.target.error);
  });
}

function getAllTrades() {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['trades'], 'readonly');
    const req = tx.objectStore('trades').getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = (e) => reject(e.target.error);
  });
}

function updateMarketData(marketItem) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['market'], 'readwrite');
    tx.objectStore('market').put(marketItem);
    tx.oncomplete = () => resolve();
    tx.onerror = (e) => reject(e.target.error);
  });
}

function getAllMarketData() {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['market'], 'readonly');
    const req = tx.objectStore('market').getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = (e) => reject(e.target.error);
  });
}

function clearDatabase() {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['trades', 'market'], 'readwrite');
    tx.objectStore('trades').clear();
    tx.objectStore('market').clear();
    tx.oncomplete = () => resolve();
    tx.onerror = (e) => reject(e.target.error);
  });
}

// --- LÓGICA FINANCIERA Y RENDERIZADO COMPLETO ---

async function renderApp() {
  const trades = await getAllTrades();
  const marketDataList = await getAllMarketData();
  
  const marketMap = {};
  marketDataList.forEach(item => {
    marketMap[item.ticker] = item;
  });

  const historyList = document.getElementById('history-list');
  const portfolioList = document.getElementById('portfolio-holdings-list');
  
  if (historyList) historyList.innerHTML = '';
  if (portfolioList) portfolioList.innerHTML = '';

  let totalHistoricalCostUSD = 0;
  let totalCommissionsUSD = 0;
  const portfolioHoldings = {};

  trades.sort((a, b) => new Date(b.date) - new Date(a.date));

  trades.forEach(trade => {
    const grossBs = trade.shares * trade.priceBs;
    const commissionBs = grossBs * ((trade.commissionPercent || 0) / 100);
    
    const commissionUSD = commissionBs / trade.rateUSD;
    const grossUSD = grossBs / trade.rateUSD;
    const historicalTradeUSD = trade.type === 'COMPRA' ? grossUSD + commissionUSD : grossUSD - commissionUSD;

    totalCommissionsUSD += commissionUSD;

    if (historyList) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${trade.date}</td>
        <td style="color: ${trade.type === 'COMPRA' ? 'var(--success)' : 'var(--danger)'}">${trade.type}</td>
        <td><strong>${trade.ticker}</strong></td>
        <td>${trade.shares.toLocaleString()}</td>
        <td>${trade.priceBs.toFixed(2)}</td>
        <td>${trade.rateUSD.toFixed(2)}</td>
        <td style="color: var(--danger); font-weight: 600;">$${commissionUSD.toFixed(2)}</td>
        <td>$${historicalTradeUSD.toFixed(2)}</td>
      `;
      historyList.appendChild(tr);
    }

    if (!portfolioHoldings[trade.ticker]) {
      portfolioHoldings[trade.ticker] = { 
        shares: 0, 
        costUSD: 0, 
        commissionsUSD: 0 
      };
    }

    if (trade.type === 'COMPRA') {
      portfolioHoldings[trade.ticker].shares += trade.shares;
      portfolioHoldings[trade.ticker].costUSD += historicalTradeUSD;
      portfolioHoldings[trade.ticker].commissionsUSD += commissionUSD;
      totalHistoricalCostUSD += historicalTradeUSD;
    } else if (trade.type === 'VENTA') {
      portfolioHoldings[trade.ticker].shares -= trade.shares;
      portfolioHoldings[trade.ticker].costUSD -= historicalTradeUSD;
      portfolioHoldings[trade.ticker].commissionsUSD += commissionUSD;
      totalHistoricalCostUSD -= historicalTradeUSD;
    }
  });

  let currentValueUSD = 0;

  Object.keys(portfolioHoldings).forEach(ticker => {
    const holding = portfolioHoldings[ticker];
    if (holding.shares > 0) {
      const market = marketMap[ticker];
      const avgPurchasePriceUSD = holding.costUSD / holding.shares;
      
      let currentPriceBCV_USD = 0;
      let totalStockValueUSD = 0;

      const activeBCVRate = (market && market.rateBCV) ? market.rateBCV : currentAutoBCVRate;

      if (market && market.priceBs > 0 && activeBCVRate > 0) {
        currentPriceBCV_USD = market.priceBs / activeBCVRate;
        totalStockValueUSD = holding.shares * currentPriceBCV_USD;
      } else {
        currentPriceBCV_USD = avgPurchasePriceUSD;
        totalStockValueUSD = holding.costUSD;
      }

      currentValueUSD += totalStockValueUSD;
      
      const stockPnLUSD = totalStockValueUSD - holding.costUSD;
      const stockPnLPercent = holding.costUSD > 0 ? (stockPnLUSD / holding.costUSD) * 100 : 0;
      
      const stockPnLClass = stockPnLUSD >= 0 ? 'color: var(--success)' : 'color: var(--danger)';
      const sign = stockPnLUSD >= 0 ? '+' : '';

      if (portfolioList) {
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td><strong>${ticker}</strong></td>
          <td>${holding.shares.toLocaleString()}</td>
          <td>$${holding.costUSD.toFixed(2)}</td>
          <td style="color: var(--danger); font-weight: 600;">$${holding.commissionsUSD.toFixed(2)}</td>
          <td>$${avgPurchasePriceUSD.toFixed(4)}</td>
          <td>$${currentPriceBCV_USD.toFixed(4)}</td>
          <td>$${totalStockValueUSD.toFixed(2)}</td>
          <td style="${stockPnLClass}">${sign}$${stockPnLUSD.toFixed(2)}</td>
          <td style="${stockPnLClass}">${sign}${stockPnLPercent.toFixed(2)}%</td>
        `;
        portfolioList.appendChild(tr);
      }
    }
  });

  const netPnLUSD = currentValueUSD - totalHistoricalCostUSD;
  const netPnLPercent = totalHistoricalCostUSD > 0 ? (netPnLUSD / totalHistoricalCostUSD) * 100 : 0;

  const totalValEl = document.getElementById('total-value-usd');
  const totalCostEl = document.getElementById('total-cost-usd');
  const totalCommEl = document.getElementById('total-commissions-usd');
  
  if (totalValEl) totalValEl.textContent = `$${currentValueUSD.toFixed(2)}`;
  if (totalCostEl) totalCostEl.textContent = `$${totalHistoricalCostUSD.toFixed(2)}`;
  if (totalCommEl) totalCommEl.textContent = `$${totalCommissionsUSD.toFixed(2)}`;
  
  const pnlElement = document.getElementById('net-pnl-usd');
  if (pnlElement) {
    const globalSign = netPnLUSD >= 0 ? '+' : '';
    pnlElement.textContent = `${globalSign}$${netPnLUSD.toFixed(2)} (${globalSign}${netPnLPercent.toFixed(2)}%)`;
    pnlElement.className = netPnLUSD >= 0 ? 'value profit' : 'value loss';
  }
}

// --- EVENTOS E INICIALIZACIÓN ---

document.addEventListener('DOMContentLoaded', async () => {
  await initDB();

  const tradeDateEl = document.getElementById('trade-date');
  if (tradeDateEl) tradeDateEl.value = new Date().toISOString().split('T')[0];

  await syncBCVAndAutoUpdatePortfolio();
  await renderApp();

  const clearDbBtn = document.getElementById('btn-clear-db');
  if (clearDbBtn) {
    clearDbBtn.addEventListener('click', async () => {
      const confirmReset = confirm("¿Estás seguro de que deseas eliminar todas las operaciones y reiniciar el portafolio a cero?");
      if (confirmReset) {
        await clearDatabase();
        await renderApp();
        alert("Base de datos borrada con éxito.");
      }
    });
  }

  const tradeForm = document.getElementById('trade-form');
  if (tradeForm) {
    tradeForm.addEventListener('submit', async (e) => {
      e.preventDefault();

      const trade = {
        type: document.getElementById('trade-type').value,
        ticker: document.getElementById('trade-ticker').value.trim().toUpperCase(),
        shares: parseInt(document.getElementById('trade-shares').value, 10),
        priceBs: parseFloat(document.getElementById('trade-price-bs').value),
        commissionPercent: parseFloat(document.getElementById('trade-commission').value) || 0,
        rateUSD: parseFloat(document.getElementById('trade-rate-usd').value),
        date: document.getElementById('trade-date').value
      };

      await addTrade(trade);
      e.target.reset();
      document.getElementById('trade-commission').value = '1.0';
      document.getElementById('trade-date').value = new Date().toISOString().split('T')[0];
      if (currentAutoBCVRate) document.getElementById('trade-rate-usd').value = currentAutoBCVRate.toFixed(2);
      await renderApp();
    });
  }

  const marketForm = document.getElementById('market-form');
  if (marketForm) {
    marketForm.addEventListener('submit', async (e) => {
      e.preventDefault();

      const marketItem = {
        ticker: document.getElementById('market-ticker').value.trim().toUpperCase(),
        priceBs: parseFloat(document.getElementById('market-price-bs').value),
        rateBCV: parseFloat(document.getElementById('market-rate-bcv').value) || currentAutoBCVRate
      };

      await updateMarketData(marketItem);
      e.target.reset();
      if (currentAutoBCVRate) document.getElementById('market-rate-bcv').value = currentAutoBCVRate.toFixed(2);
      await renderApp();
      alert(`Precio actualizado para ${marketItem.ticker}`);
    });
  }
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js')
      .then(reg => console.log('Service Worker activo:', reg.scope))
      .catch(err => console.error('Error Service Worker:', err));
  });
}