import React, { useState, useEffect } from 'react';
import { Search, Download, RefreshCw, AlertCircle, Calendar, ExternalLink, CheckCircle, ChevronLeft, ChevronRight, FileJson, Upload, Save, Clock, Filter, Bell, X, FileSpreadsheet, AlertTriangle, Loader } from 'lucide-react';

const API_BASE = import.meta.env.VITE_API_BASE || '/api/nvd';
const POLL_INTERVAL_MIN = Number(import.meta.env.VITE_POLL_INTERVAL_MIN || 60); // canlı izleme intervali (dakika)
const FULL_SYNC_INTERVAL_DAYS = Number(import.meta.env.VITE_FULL_SYNC_DAYS || 30); // otomatik tam senkron aralığı (gün)
const PAGE_DELAY_MS = Number(import.meta.env.VITE_PAGE_DELAY_MS || 1200); // sayfa geçişleri arası bekleme
const RATE_LIMIT_COOLDOWN_MS = Number(import.meta.env.VITE_RATE_LIMIT_COOLDOWN_MS || 5 * 60 * 1000); // 429 sonrası bekleme

// --- YEREL VERİTABANI SERVİSİ (IndexedDB) ---
const DB_NAME = 'CVE_Master_DB_V3'; // Versiyon V3
const STORE_NAME = 'years_store';
const DB_VERSION = 1;

const dbService = {
  open: () => {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        }
      };
      request.onsuccess = (e) => resolve(e.target.result);
      request.onerror = (e) => reject(e.target.error);
    });
  },
  saveYear: async (key, data) => {
    const db = await dbService.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put({ key: key, data: data, lastSync: new Date() });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(false);
    });
  },
  getYear: async (key) => {
    const db = await dbService.open();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
  }
};

const CVETracker = () => {
  const [cveData, setData] = useState([]);
  const [filteredData, setFilteredData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState('');
  const [selectedYear, setSelectedYear] = useState(new Date().getFullYear().toString());
  const [dateType, setDateType] = useState('PUBLISHED'); 
  const [searchTerm, setSearchTerm] = useState('');
  const [dataSource, setDataSource] = useState(''); 
  const [lastUpdate, setLastUpdate] = useState(null);
  const [newCVEs, setNewCVEs] = useState(new Set());
  const [notification, setNotification] = useState(null); 
  const [isChecking, setIsChecking] = useState(false); 
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [liveMonitor, setLiveMonitor] = useState(false); // canli izleme varsayilan kapali
  const [autoFullSyncReady, setAutoFullSyncReady] = useState(false);
  const [filterIdByYear, setFilterIdByYear] = useState(false); // CVE id prefix yıl filtresi

  const currentYear = new Date().getFullYear();
  const years = Array.from({ length: currentYear - 1999 }, (_, i) => (currentYear - i).toString());

  useEffect(() => {
    loadYearData(selectedYear, dateType);
  }, [selectedYear, dateType]);

  useEffect(() => {
    let interval;
    if (liveMonitor && selectedYear === currentYear.toString()) {
      const initialCheck = setTimeout(() => checkForNewUpdates(), 5000);
      interval = setInterval(() => {
        checkForNewUpdates();
      }, POLL_INTERVAL_MIN * 60 * 1000);
      return () => {
        clearTimeout(initialCheck);
        clearInterval(interval);
      };
    }
    return () => clearInterval(interval);
  }, [liveMonitor, selectedYear, dateType]);

  useEffect(() => {
    if (notification) {
      const timer = setTimeout(() => setNotification(null), 5000);
      return () => clearTimeout(timer);
    }
  }, [notification]);

  useEffect(() => {
    if (autoFullSyncReady && !loading && dataSource === 'DB') {
      fetchFullYearData({ isAuto: true });
    }
  }, [autoFullSyncReady, loading, dataSource]);

  const loadYearData = async (year, type) => {
    setLoading(true);
    setDataSource('');
    const dbKey = `${year}_${type}`;
    try {
      const record = await dbService.getYear(dbKey);
      if (record && record.data.length > 0) {
        const sortedData = sortData(record.data, type);
        setData(sortedData);
        setLastUpdate(record.lastSync);
        setDataSource('DB');
        setLoadingStatus('');
        if (record.lastSync) {
          const diffMs = new Date().getTime() - new Date(record.lastSync).getTime();
          const diffDays = diffMs / (1000 * 60 * 60 * 24);
          setAutoFullSyncReady(diffDays >= FULL_SYNC_INTERVAL_DAYS);
        } else {
          setAutoFullSyncReady(true);
        }
      } else {
        setData([]); 
        setLoadingStatus('Veri yok.');
        setAutoFullSyncReady(true);
      }
    } catch (err) { console.error(err); } 
    finally { setLoading(false); }
  };

  const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  const formatDateForNVD = (date) => {
    const offset = date.getTimezoneOffset() * 60000;
    return (new Date(date - offset)).toISOString().slice(0, -1);
  };

  const buildNvdUrl = (queryString) => `${API_BASE}/rest/json/cves/2.0?${queryString}`;

  const fetchJson = async (url) => {
    const res = await fetch(url);
    if (res.status === 429) {
      const retryAfter = res.headers.get('retry-after');
      const retryAfterMs = retryAfter ? Number(retryAfter) * 1000 : RATE_LIMIT_COOLDOWN_MS;
      const err = new Error(`Rate limit (429). ${Math.round(retryAfterMs/1000)} sn sonra tekrar denenecek.`);
      err.status = 429;
      err.retryAfterMs = retryAfterMs;
      throw err;
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`API hata ${res.status}: ${text?.slice(0, 200) || 'cevap yok'}`);
    }
    return res.json();
  };

  const fetchVulnerabilities = async (queryString, resultsPerPage = 2000) => {
    let startIndex = 0;
    let collected = [];
    while (true) {
      const nvdUrl = buildNvdUrl(`${queryString}&startIndex=${startIndex}&resultsPerPage=${resultsPerPage}`);
      let data;
      try {
        data = await fetchJson(nvdUrl);
      } catch (err) {
        if (err.status === 429) {
          setNotification({ message: err.message, type: 'alert' });
          await sleep(err.retryAfterMs || RATE_LIMIT_COOLDOWN_MS);
          continue;
        }
        throw err;
      }
      if (data?.vulnerabilities?.length) {
        collected.push(...data.vulnerabilities);
      }
      const total = data?.totalResults ?? collected.length;
      const pageSize = data?.resultsPerPage ?? data?.vulnerabilities?.length ?? resultsPerPage;
      if (startIndex + pageSize >= total) break;
      startIndex += pageSize;
      await sleep(PAGE_DELAY_MS);
    }
    return collected;
  };

  const detectTechTags = (product, description) => {
    const haystack = `${product || ''} ${description || ''}`.toLowerCase();
    const tags = [];
    const add = (t) => { if (!tags.includes(t)) tags.push(t); };
    if (/(react|next\.js|nextjs)/.test(haystack)) add('React/Next.js');
    if (/\bvue\b/.test(haystack)) add('Vue');
    if (/(angular)/.test(haystack)) add('Angular');
    if (/(node\.js|express)/.test(haystack)) add('Node.js');
    if (/(django|flask)/.test(haystack)) add('Python');
    if (/(rails|ruby on rails)/.test(haystack)) add('Ruby on Rails');
    if (/(spring|spring-boot)/.test(haystack)) add('Java/Spring');
    if (/(kubernetes|k8s)/.test(haystack)) add('Kubernetes');
    if (/(docker)/.test(haystack)) add('Docker');
    if (/(windows)/.test(haystack)) add('Windows');
    if (/(linux|ubuntu|debian|red hat|rhel|centos)/.test(haystack)) add('Linux');
    if (/(chrome|chromium|edge|firefox)/.test(haystack)) add('Browser');
    if (/(wordpress)/.test(haystack)) add('WordPress');
    if (/(jenkins)/.test(haystack)) add('CI/CD');
    return tags;
  };

  const escapeXml = (value) => {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  };

  const formatUtcDate = (dateStr) => {
    if (!dateStr) return '—';
    try {
      return new Date(dateStr).toLocaleDateString('tr-TR', { timeZone: 'UTC' });
    } catch (e) {
      return dateStr;
    }
  };

  const sortData = (data, type) => {
    return data.sort((a, b) => {
        const dateA = type === 'PUBLISHED' ? new Date(a.rawPubDate) : new Date(a.rawModDate);
        const dateB = type === 'PUBLISHED' ? new Date(b.rawPubDate) : new Date(b.rawModDate);
        return dateB - dateA; 
    });
  };

  const fetchFullYearData = async ({ isAuto = false } = {}) => {
    setLoading(true);
    setLoadingStatus(isAuto ? 'Otomatik tam senkron yapılıyor...' : 'Veri aralıkları hesaplanıyor...');
    try {
      const chunks = generateDateChunks(selectedYear);
      let allVulnerabilities = [];
      const paramStart = dateType === 'PUBLISHED' ? 'pubStartDate' : 'lastModStartDate';
      const paramEnd = dateType === 'PUBLISHED' ? 'pubEndDate' : 'lastModEndDate';

      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        setLoadingStatus(`${selectedYear} (${dateType === 'PUBLISHED' ? 'Yayın' : 'Güncelleme'}) | Parça ${i + 1} / ${chunks.length} çekiliyor...`);
        try {
            const fetched = await fetchVulnerabilities(`${paramStart}=${chunk.start}&${paramEnd}=${chunk.end}`, 2000);
            allVulnerabilities.push(...fetched);
        } catch (e) { console.warn("Parça hatası:", e); }
        if (i < chunks.length - 1) await sleep(1500);
      }

      if (allVulnerabilities.length === 0) {
        setNotification({ message: 'Bu kriterlere uygun kayıt bulunamadı.', type: 'warning' });
        setLoading(false);
        return;
      }

      const processedData = processVulnerabilities(allVulnerabilities);
      const dbKey = `${selectedYear}_${dateType}`;
      await dbService.saveYear(dbKey, processedData);
      
      setData(processedData);
      setLastUpdate(new Date());
      setDataSource('DB');
      setNotification({ message: `${processedData.length} Kayıt indirildi.`, type: 'success' });
      localStorage.setItem(`autoFullSync_${selectedYear}_${dateType}`, Date.now().toString());
      setAutoFullSyncReady(false);
    } catch (err) { setNotification({ message: `Hata: ${err.message}`, type: 'alert' }); } 
    finally { setLoading(false); setLoadingStatus(''); }
  };

  const checkForNewUpdates = async (manual = false) => {
    if (isChecking) return;
    setIsChecking(true);
    if(manual) setLoadingStatus('Güncellemeler kontrol ediliyor...');

    try {
        const end = new Date();
        const start = new Date();
        start.setDate(end.getDate() - 2); // Son 48 saat (Daha geniş alalım)
        const paramStart = dateType === 'PUBLISHED' ? 'pubStartDate' : 'lastModStartDate';
        const paramEnd = dateType === 'PUBLISHED' ? 'pubEndDate' : 'lastModEndDate';
        const fetched = await fetchVulnerabilities(`${paramStart}=${formatDateForNVD(start)}&${paramEnd}=${formatDateForNVD(end)}`, 500);
        if (fetched && fetched.length > 0) {
            const fetchedItems = processVulnerabilities(fetched);
            const existingIds = new Set(cveData.map(d => d.id));
            const reallyNewItems = fetchedItems.filter(item => !existingIds.has(item.id));
            
            if (reallyNewItems.length > 0) {
                const newIdSet = new Set(reallyNewItems.map(i => i.id));
                setNewCVEs(prev => new Set([...prev, ...newIdSet]));
                setTimeout(() => {
                     setNewCVEs(prev => {
                         const next = new Set(prev);
                         newIdSet.forEach(id => next.delete(id));
                         return next;
                     });
                }, 30000);
                let updatedList = [...reallyNewItems, ...cveData];
                updatedList = sortData(updatedList, dateType);
                setData(updatedList);
                const dbKey = `${selectedYear}_${dateType}`;
                dbService.saveYear(dbKey, updatedList);
                setLastUpdate(new Date());
                setNotification({ message: `⚠️ Tespit edildi: ${reallyNewItems.length} yeni değişiklik!`, type: 'alert' });
                if(currentPage !== 1) setCurrentPage(1);
            } else { if(manual) setNotification({ message: 'Sistem güncel.', type: 'success' }); }
        }
    } catch (e) { 
      console.error("Auto update hatası", e); 
      if (e.status === 429) {
        setNotification({ message: e.message, type: 'alert' });
        await sleep(e.retryAfterMs || RATE_LIMIT_COOLDOWN_MS);
      } else if(manual) {
        setNotification({ message: e.message, type: 'alert' }); 
      }
    } 
    finally { setIsChecking(false); if(manual) setLoadingStatus(''); }
  };

  const fetchQuickFilter = async (days) => {
    setLoading(true);
    setData([]);
    setFilteredData([]);
    setCurrentPage(1);
    setNotification(null);
    setDataSource('FILTER');
    setLoadingStatus('Hızlı veri çekiliyor...');
    try {
        const end = new Date();
        const start = new Date();
        start.setDate(end.getDate() - days);
        start.setHours(0,0,0,0);
        const paramStart = dateType === 'PUBLISHED' ? 'pubStartDate' : 'lastModStartDate';
        const paramEnd = dateType === 'PUBLISHED' ? 'pubEndDate' : 'lastModEndDate';
        const fetched = await fetchVulnerabilities(`${paramStart}=${formatDateForNVD(start)}&${paramEnd}=${formatDateForNVD(end)}`, 2000);
        if (fetched.length > 0) {
            setData(processVulnerabilities(fetched));
            setLastUpdate(new Date());
        } else { setData([]); }
    } catch (e) { setNotification({ message: `Hata: ${e.message}`, type: 'alert' }); } 
    finally { setLoading(false); setLoadingStatus(''); }
  };

  const formatProductName = (str) => {
      if(!str) return '';
      return str.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  };

  const processVulnerabilities = (vulnerabilities) => {
    const processed = vulnerabilities.map(item => {
        const cve = item.cve;
        let productSet = new Set();
        let status = cve.vulnStatus || 'Unknown'; // NVD Durumu (Analyzed, Awaiting Analysis vs.)

        // 1. CPE Analizi
        try {
          if (cve.configurations?.nodes) {
            cve.configurations.nodes.forEach(node => {
              if (node.cpeMatch) {
                node.cpeMatch.forEach(match => {
                  const parts = match.criteria.split(':');
                  if (parts.length >= 5) {
                      const vendor = parts[3];
                      const product = parts[4];
                      if (vendor && product && vendor !== '*' && product !== '*') {
                          const fmtVendor = formatProductName(vendor);
                          const fmtProduct = formatProductName(product);
                          if (fmtVendor.toLowerCase() === fmtProduct.toLowerCase()) {
                              productSet.add(fmtProduct);
                          } else {
                              productSet.add(`${fmtVendor} ${fmtProduct}`);
                          }
                      }
                  }
                });
              }
            });
          }
        } catch (e) { console.error('CPE Parse hatası', e); }

        // 2. Fallback: Source Identifier
        if (productSet.size === 0 && cve.sourceIdentifier) {
             let sourceName = cve.sourceIdentifier;
             if (sourceName.includes('@')) {
                 const match = sourceName.match(/@([a-zA-Z0-9-]+)\./);
                 if (match && match[1]) sourceName = match[1];
             }
             if (sourceName && sourceName !== 'cve') {
                 // Eğer henüz analiz edilmediyse, kaynak bilgisini ürün gibi göster ama uyar
                 productSet.add(`${formatProductName(sourceName)} (Bildiren)`);
             }
        }

        const products = Array.from(productSet).slice(0, 2);
        // Eğer analiz bekleniyorsa ve ürün bulunamadıysa kullanıcıyı uyar
        let finalProductString = products.length > 0 ? products.join(', ') : 'Belirtilmemiş Ürün';
        if (status === 'Awaiting Analysis' && products.length === 0) {
             finalProductString = 'Analiz Bekleniyor (Ürün Tanımsız)';
        }

        const techTags = detectTechTags(finalProductString, cve.descriptions?.[0]?.value);

        return {
          id: cve.id,
          product: finalProductString,
          status: status, // CVE Durumunu ekledik
          pubDate: formatUtcDate(cve.published),
          rawPubDate: cve.published,
          modDate: formatUtcDate(cve.lastModified),
          rawModDate: cve.lastModified,
          description: cve.descriptions?.[0]?.value || 'Açıklama yok',
          link: `https://nvd.nist.gov/vuln/detail/${cve.id}`,
          severity: cve.metrics?.cvssMetricV31?.[0]?.cvssData?.baseSeverity || 'N/A',
          score: cve.metrics?.cvssMetricV31?.[0]?.cvssData?.baseScore || 'N/A',
          techTags,
        };
    });
    const unique = Array.from(new Map(processed.map(item => [item.id, item])).values());
    return sortData(unique, dateType); 
  };

  const generateDateChunks = (year) => {
    const chunks = [];
    const startDate = new Date(`${year}-01-01T00:00:00.000`);
    const endDate = new Date(`${year}-12-31T23:59:59.999`);
    const now = new Date();
    let currentStart = startDate;
    while (currentStart < endDate) {
      if (year === now.getFullYear().toString() && currentStart > now) break;
      let currentEnd = new Date(currentStart);
      currentEnd.setDate(currentEnd.getDate() + 115);
      if (currentEnd > endDate) currentEnd = endDate;
      if (year === now.getFullYear().toString() && currentEnd > now) currentEnd = now;
      currentStart.setHours(0,0,0,0); currentEnd.setHours(23,59,59,999);
      chunks.push({ start: formatDateForNVD(currentStart), end: formatDateForNVD(currentEnd) });
      currentStart = new Date(currentEnd); currentStart.setDate(currentStart.getDate() + 1); currentStart.setHours(0,0,0,0);
      if (currentEnd >= now && year === now.getFullYear().toString()) break;
    }
    return chunks;
  };

  const saveToJSON = () => {
    if (cveData.length === 0) return;
    const blob = new Blob([JSON.stringify(cveData, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `cve_arsiv_${selectedYear}_${dateType}.json`;
    link.click();
  };

  const exportToExcel = () => {
    if (filteredData.length === 0) return;
    const headers = ['CVE No', 'Yıl', 'Ürün Adı', 'Durum', 'Yayın Tarihi', 'Güncelleme Tarihi', 'Önem Derecesi', 'CVSS Skoru', 'Açıklama', 'Link'];
    const rows = filteredData.map(cve => {
      const year = new Date(cve.rawPubDate).getFullYear();
      return [
        cve.id,
        year,
        cve.product,
        cve.status,
        cve.pubDate,
        cve.modDate,
        cve.severity,
        cve.score,
        cve.description,
        cve.link,
      ];
    });

    const buildCell = (value) => `<Cell><Data ss:Type="String">${escapeXml(value)}</Data></Cell>`;
    const buildRow = (cells) => `<Row>${cells.map(buildCell).join('')}</Row>`;

    const xml = `<?xml version="1.0"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="CVE">
  <Table>
   ${buildRow(headers)}
   ${rows.map(buildRow).join('')}
  </Table>
 </Worksheet>
</Workbook>`;

    const blob = new Blob([xml], { type: 'application/vnd.ms-excel' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `cve_arsiv_${selectedYear}_${dateType}.xls`;
    link.click();
  };

  const handleJsonUpload = (event) => {
    const fileReader = new FileReader();
    if (event.target.files && event.target.files.length > 0) {
        fileReader.readAsText(event.target.files[0], "UTF-8");
        fileReader.onload = e => {
            const loadedData = JSON.parse(e.target.result);
            if (Array.isArray(loadedData)) {
                setData(loadedData);
                const dbKey = `${selectedYear}_${dateType}`;
                dbService.saveYear(dbKey, loadedData);
                setNotification({ message: `${loadedData.length} Kayıt yüklendi.`, type: 'success' });
            }
        };
    }
  };

  const getSeverityColor = (severity) => {
    const colors = {
      'CRITICAL': 'bg-red-100 text-red-800 border-red-300',
      'HIGH': 'bg-orange-100 text-orange-800 border-orange-300',
      'MEDIUM': 'bg-yellow-100 text-yellow-800 border-yellow-300',
      'LOW': 'bg-blue-100 text-blue-800 border-blue-300',
      'N/A': 'bg-gray-100 text-gray-800 border-gray-300'
    };
    return colors[severity] || colors['N/A'];
  };

  // NVD Status Renkleri
  const getStatusColor = (status) => {
     if (status === 'Analyzed') return 'bg-green-500/20 text-green-300 border-green-500/30';
     if (status === 'Awaiting Analysis') return 'bg-orange-500/20 text-orange-300 border-orange-500/30';
     if (status === 'Modified') return 'bg-blue-500/20 text-blue-300 border-blue-500/30';
     return 'bg-gray-500/20 text-gray-300 border-gray-500/30';
  };

  useEffect(() => {
    setCurrentPage(1);
    let list = cveData;
    if (filterIdByYear) {
      list = list.filter(cve => cve.id.toLowerCase().startsWith(`cve-${selectedYear}-`));
    }
    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      list = list.filter(cve => 
        cve.id.toLowerCase().includes(term) ||
        cve.product.toLowerCase().includes(term) ||
        cve.description.toLowerCase().includes(term) ||
        (cve.techTags || []).some(t => t.toLowerCase().includes(term))
      );
    }
    setFilteredData(list);
  }, [searchTerm, cveData, filterIdByYear, selectedYear]);

  const indexOfLastItem = currentPage * itemsPerPage;
  const indexOfFirstItem = indexOfLastItem - itemsPerPage;
  const currentItems = filteredData.slice(indexOfFirstItem, indexOfLastItem);
  const totalPages = Math.ceil(filteredData.length / itemsPerPage);

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 p-6">
      
      {notification && (
        <div className={`fixed bottom-6 right-6 z-50 px-6 py-4 rounded-xl shadow-2xl flex items-center gap-3 animate-bounce-in
            ${notification.type === 'alert' ? 'bg-red-500 text-white' : 'bg-green-500 text-white'}`}>
            {notification.type === 'alert' ? <Bell className="animate-bounce"/> : <CheckCircle/>}
            <div>
                <p className="font-bold">{notification.type === 'alert' ? 'Yeni Tehdit!' : 'Başarılı'}</p>
                <p className="text-sm opacity-90">{notification.message}</p>
            </div>
            <button onClick={() => setNotification(null)} className="ml-2 hover:bg-white/20 p-1 rounded"><X size={16}/></button>
        </div>
      )}

      <div className="max-w-7xl mx-auto">
        <div className="bg-white/10 backdrop-blur-lg rounded-2xl p-8 mb-6 border border-white/20 shadow-2xl">
          <div className="flex flex-col md:flex-row items-center justify-between mb-6 gap-4">
            <div>
              <h1 className="text-4xl font-bold text-white mb-2 flex items-center gap-3">
                <RefreshCw className={`text-purple-400 ${isChecking ? 'animate-spin' : ''}`} size={40} />
                CVE Radar 360°
              </h1>
              <p className="text-purple-200">Canlı izleme ve akıllı arşiv sistemi</p>
            </div>
            
            <div className="text-right">
                <div className="flex items-center justify-end gap-3 mb-2">
                     <span className="text-3xl font-bold text-purple-300">{filteredData.length}</span>
                     <span className="text-white/70">Kayıt</span>
                </div>
                {lastUpdate && (
                  <div className="flex flex-col items-end">
                    <div className="flex items-center gap-2 text-white/60 text-xs">
                        <Clock size={12}/>
                        <span>Son Kontrol: {lastUpdate.toLocaleTimeString('tr-TR')}</span>
                    </div>
                  </div>
                )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-6 pb-6 border-b border-white/10">
            <div className="flex items-center gap-2 mr-4 bg-white/5 px-3 py-1.5 rounded-lg border border-white/10">
                <div className={`w-2 h-2 rounded-full ${liveMonitor ? 'bg-green-400 animate-pulse' : 'bg-gray-400'}`}></div>
                <span className="text-white text-sm font-medium">Canlı: {liveMonitor ? 'AKTİF' : 'PASİF'}</span>
                <label className="switch ml-2 cursor-pointer">
                    <input type="checkbox" checked={liveMonitor} onChange={e => setLiveMonitor(e.target.checked)} className="hidden" />
                    <div className={`w-8 h-4 rounded-full p-0.5 ${liveMonitor ? 'bg-green-500' : 'bg-gray-600'}`}>
                        <div className={`w-3 h-3 bg-white rounded-full transition-all ${liveMonitor ? 'translate-x-4' : ''}`}></div>
                    </div>
                </label>
            </div>

            <div className="flex items-center bg-slate-700/50 rounded-lg p-1 border border-white/10 mr-4">
                 <button onClick={() => setDateType('PUBLISHED')} className={`px-3 py-1 text-xs rounded transition-all ${dateType === 'PUBLISHED' ? 'bg-purple-600 text-white shadow' : 'text-white/60 hover:text-white'}`}>Yayınlanma</button>
                 <button onClick={() => setDateType('MODIFIED')} className={`px-3 py-1 text-xs rounded transition-all ${dateType === 'MODIFIED' ? 'bg-blue-600 text-white shadow' : 'text-white/60 hover:text-white'}`}>Güncelleme</button>
            </div>

            <button onClick={() => fetchQuickFilter(0)} className="px-3 py-1.5 bg-slate-700/50 hover:bg-purple-600 text-white rounded-lg text-sm border border-white/10">Bugün</button>
            <button onClick={() => fetchQuickFilter(7)} className="px-3 py-1.5 bg-slate-700/50 hover:bg-purple-600 text-white rounded-lg text-sm border border-white/10">Bu Hafta</button>
            <button onClick={() => fetchQuickFilter(30)} className="px-3 py-1.5 bg-slate-700/50 hover:bg-purple-600 text-white rounded-lg text-sm border border-white/10">Bu Ay</button>
            
            <button onClick={() => checkForNewUpdates(true)} disabled={isChecking} className="ml-auto flex items-center gap-2 px-4 py-1.5 bg-indigo-500 hover:bg-indigo-600 text-white rounded-lg text-sm shadow-lg font-medium">
                <RefreshCw size={14} className={isChecking ? 'animate-spin' : ''}/>
                {isChecking ? 'Kontrol' : 'Kontrol Et'}
            </button>
          </div>

          <div className="flex flex-col md:flex-row gap-4 items-end justify-between">
            <div className="w-full md:w-64">
              <label className="block text-white/90 text-sm font-medium mb-2">Çalışma Yılı</label>
              <select
                value={selectedYear}
                onChange={(e) => setSelectedYear(e.target.value)}
                className="w-full bg-white/20 border border-white/30 rounded-lg px-4 py-2.5 text-white focus:ring-2 focus:ring-purple-500"
              >
                {years.map(year => <option key={year} value={year} className="bg-slate-800">{year}</option>)}
              </select>
            </div>

            <div className="flex flex-wrap gap-3">
                 <button onClick={fetchFullYearData} disabled={loading} className="flex items-center gap-2 bg-gradient-to-r from-purple-500 to-pink-500 text-white px-6 py-2.5 rounded-lg font-medium hover:from-purple-600 hover:to-pink-600 transition-all shadow-lg disabled:opacity-50">
                    <Download className={loading ? 'animate-bounce' : ''} size={18} />
                    {loading ? loadingStatus : dataSource === 'DB' ? 'Veritabanını Yenile' : 'Verileri İndir'}
                 </button>
                 <button onClick={exportToExcel} disabled={filteredData.length === 0} className="p-2.5 bg-green-600 hover:bg-green-700 text-white rounded-lg shadow-lg" title="Excel Olarak İndir"><FileSpreadsheet size={20}/></button>
                 <button onClick={saveToJSON} disabled={filteredData.length === 0} className="p-2.5 bg-blue-500 hover:bg-blue-600 text-white rounded-lg shadow-lg" title="JSON Kaydet"><Save size={20}/></button>
                 <label className="p-2.5 bg-slate-600 hover:bg-slate-700 text-white rounded-lg cursor-pointer shadow-lg" title="JSON Yükle">
                    <Upload size={20} />
                    <input type='file' accept=".json" onChange={handleJsonUpload} className="hidden" />
                 </label>
                 <label className="flex items-center gap-2 text-white text-sm bg-white/10 px-3 py-2 rounded-lg border border-white/20 cursor-pointer">
                    <input type="checkbox" checked={filterIdByYear} onChange={e => setFilterIdByYear(e.target.checked)} />
                    <span>Yalnızca CVE-{selectedYear}-… ID’ler</span>
                 </label>
            </div>
          </div>
           {loading && (
             <div className="mt-4 w-full bg-white/20 rounded-full h-1 overflow-hidden">
               <div className="bg-purple-400 h-full rounded-full w-full animate-progress-indeterminate"></div>
             </div>
          )}
        </div>

        {cveData.length > 0 && (
            <div className="bg-white/10 backdrop-blur-lg rounded-xl p-4 mb-6 border border-white/20 relative">
                <Search className="absolute left-8 top-7 text-white/50" size={20} />
                <input type="text" placeholder="CVE No, Ürün Adı, Açıklama Ara..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} className="w-full bg-white/20 border border-white/30 rounded-lg pl-12 pr-4 py-3 text-white focus:ring-2 focus:ring-purple-500" />
            </div>
        )}

        {currentItems.length > 0 ? (
          <div className="space-y-3">
            {currentItems.map((cve) => (
              <div key={cve.id} className={`bg-white/10 backdrop-blur-lg rounded-xl p-5 border transition-all shadow-lg hover:shadow-xl group relative overflow-hidden
                    ${newCVEs.has(cve.id) ? 'border-green-400 bg-green-900/20' : 'border-white/20 hover:bg-white/15'}`}>
                
                {newCVEs.has(cve.id) && (
                    <div className="absolute top-0 right-0 bg-green-500 text-white text-[10px] font-bold px-3 py-1 rounded-bl-lg shadow-lg animate-pulse z-10 flex items-center gap-1">
                        <Bell size={10} className="fill-current"/> YENİ TESPİT
                    </div>
                )}

                <div className="flex items-start justify-between mb-3">
                  <div className="flex items-center gap-3 flex-wrap">
                    <h3 className="text-xl font-bold text-white group-hover:text-purple-300 transition-colors">{cve.id}</h3>
                    <span className={`px-3 py-1 rounded-full text-xs font-bold border ${getSeverityColor(cve.severity)}`}>
                      {cve.severity} {cve.score !== 'N/A' && `(${cve.score})`}
                    </span>
                    {/* ANALİZ DURUMU GÖSTERGESİ */}
                    <span className={`px-2 py-0.5 rounded text-[10px] uppercase font-bold border flex items-center gap-1 ${getStatusColor(cve.status)}`}>
                       {cve.status === 'Awaiting Analysis' ? <Loader size={10} className="animate-spin"/> : null}
                       {cve.status === 'Awaiting Analysis' ? 'ANALİZ BEKLİYOR' : cve.status}
                    </span>
                  </div>
                  <a href={cve.link} target="_blank" rel="noopener noreferrer" className="text-white/30 hover:text-white transition-colors">
                    <ExternalLink size={18} />
                  </a>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-3 text-sm">
                  <div>
                      <span className="text-white/40 block text-xs">ÜRÜN</span>
                      <span className={`font-medium ${cve.status === 'Awaiting Analysis' ? 'text-orange-300 italic' : 'text-white'}`}>
                          {cve.product}
                      </span>
                      {cve.techTags && cve.techTags.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {cve.techTags.map(tag => (
                            <span key={tag} className="text-[10px] px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-100 border border-purple-400/30">
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                  </div>
                  <div>
                    <span className="text-white/40 block text-xs flex items-center gap-1">
                        YAYIN <span className={dateType === 'PUBLISHED' ? 'text-purple-400' : 'hidden'}>●</span>
                    </span>
                    <span className={`font-medium ${dateType === 'PUBLISHED' ? 'text-purple-300' : 'text-white'}`}>{cve.pubDate}</span>
                  </div>
                  <div>
                    <span className="text-white/40 block text-xs flex items-center gap-1">
                        GÜNCELLEME <span className={dateType === 'MODIFIED' ? 'text-blue-400' : 'hidden'}>●</span>
                    </span>
                    <span className={`font-medium ${dateType === 'MODIFIED' ? 'text-blue-300' : 'text-white'}`}>{cve.modDate}</span>
                  </div>
                  <div><span className="text-white/40 block text-xs">KAYNAK</span><a href={cve.link} target="_blank" className="text-purple-300 hover:underline">NVD Detayları</a></div>
                </div>
                <p className="text-white/80 text-sm leading-relaxed border-t border-white/10 pt-3 mt-2">{cve.description}</p>
              </div>
            ))}
          </div>
        ) : !loading && (
          <div className="bg-white/5 border border-white/10 rounded-xl p-12 text-center">
            <AlertCircle className="mx-auto mb-4 text-white/20" size={48} />
            <p className="text-white/50">Gösterilecek veri bulunamadı.</p>
          </div>
        )}

        {filteredData.length > 0 && (
          <div className="flex justify-between items-center mt-6 bg-white/10 backdrop-blur-lg rounded-xl p-4 border border-white/20">
             <select value={itemsPerPage} onChange={(e) => { setItemsPerPage(Number(e.target.value)); setCurrentPage(1); }} className="bg-white/20 border-none rounded px-2 py-1 text-white text-sm">
                <option value={10} className="bg-slate-800">10 / Sayfa</option>
                <option value={50} className="bg-slate-800">50 / Sayfa</option>
                <option value={100} className="bg-slate-800">100 / Sayfa</option>
             </select>
              <div className="flex items-center gap-2">
                 <button onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))} disabled={currentPage === 1} className="p-2 text-white disabled:opacity-20 hover:bg-white/10 rounded"><ChevronLeft size={20}/></button>
                 <span className="text-white text-sm">Sayfa {currentPage} / {totalPages}</span>
                 <button onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))} disabled={currentPage === totalPages} className="p-2 text-white disabled:opacity-20 hover:bg-white/10 rounded"><ChevronRight size={20}/></button>
              </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default CVETracker;