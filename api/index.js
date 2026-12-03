'use strict';
// Vercel serverless function: POST /api
const { handle } = require('../server/api');

module.exports = async (req, res) => {
  res.setHeader('cache-control', 'no-store');
  if (req.method !== 'POST') {
    res.status(405).json([{ type: 'error', message: 'Use POST' }]);
    return;
  }
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body || '{}'); } catch { body = {}; }
  }
  try {
    res.status(200).json(await handle(body || {}));
  } catch (e) {
    console.error(e);
    res.status(500).json([{ type: 'error', message: 'The server hit a reef. Please try again.' }]);
  }
};
