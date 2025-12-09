import http from 'http';
import { URL } from 'url';

const PORT = process.env.PORT || 3000;
const NVD_BASE = process.env.NVD_BASE || 'https://services.nvd.nist.gov';

const sendCors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
};

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'OPTIONS') {
    sendCors(res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (!requestUrl.pathname.startsWith('/api/nvd')) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
    return;
  }

  const targetPath = requestUrl.pathname.replace('/api/nvd', '');
  const targetUrlObj = new URL(`${NVD_BASE}${targetPath}${requestUrl.search}`);

  if (process.env.NVD_API_KEY && !targetUrlObj.searchParams.has('apiKey')) {
    targetUrlObj.searchParams.set('apiKey', process.env.NVD_API_KEY);
  }

  const targetUrl = targetUrlObj.toString();

  try {
    const nvdResponse = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'cve-projesi-proxy',
        'Accept': 'application/json',
      },
    });

    const body = await nvdResponse.text();
    const contentType = nvdResponse.headers.get('content-type') || 'application/json';

    sendCors(res);
    res.writeHead(nvdResponse.status, { 'Content-Type': contentType });
    res.end(body);
    // eslint-disable-next-line no-console
    console.log(`${req.method} ${requestUrl.pathname}${requestUrl.search} -> ${nvdResponse.status}`);
  } catch (error) {
    sendCors(res);
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'fetch_failed', message: error.message }));
    // eslint-disable-next-line no-console
    console.error('Proxy error', error.message);
  }
});

server.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`NVD proxy listening on ${PORT}, target ${NVD_BASE}`);
});

