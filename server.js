const express = require('express');
const { MongoClient } = require('mongodb');
const { createClient } = require('redis');
const { performance } = require('node:perf_hooks');

async function loadProducts() {
  const response = await fetch('https://dummyjson.com/products?limit=0', {
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw new Error('DummyJSON indisponible');
  const { products, total } = await response.json();
  if (!Array.isArray(products) || products.length !== total ||
      !products.every(p => Number.isSafeInteger(p?.id))) {
    throw new Error('Catalogue incomplet');
  }
  return products;
}

async function createApp(collection, redis, load = loadProducts) {
  const app = express();
  app.disable('etag');
  await collection.createIndex({ id: 1 }, { unique: true });
  const versionKey = 'tp:' + collection.namespace + ':version';

  async function seed(req, res) {
    let products;
    try {
      products = await load();
    } catch {
      return res.status(502).json({ error: 'Impossible de charger le catalogue DummyJSON.' });
    }
    // Un deuxième import conserve les produits déjà présents.
    const result = await collection.bulkWrite(products.map(product => ({
      updateOne: {
        filter: { id: product.id },
        update: { $setOnInsert: product },
        upsert: true
      }
    })));
    // Une nouvelle version rend les anciennes pages inaccessibles jusqu'à leur expiration.
    if (result.upsertedCount) await redis.incr(versionKey);
    res.set('Cache-Control', 'no-store').json({
      received: products.length, inserted: result.upsertedCount,
      existing: result.matchedCount
    });
  }

  app.post('/seed/products', seed);
  app.get('/seed/products', seed);

  app.get('/products', async (req, res) => {
    const start = performance.now();
    res.set('Cache-Control', 'no-store');
    const { limit = '10', skip = '0' } = req.query;
    const valid = v => typeof v === 'string' && /^\d+$/.test(v) && Number(v) <= 2147483647;
    if (!valid(limit) || !valid(skip) || Number(limit) < 1) {
      return res.status(400).json({ error: 'Entiers attendus, limit >= 1 et skip >= 0.' });
    }

    const version = await redis.get(versionKey) || '0';
    const key = versionKey + ':' + version + ':' + req.originalUrl;
    const cached = await redis.get(key);
    let page;
    if (cached !== null) {
      page = JSON.parse(cached);
    } else {
      const [products, total] = await Promise.all([
        collection.find({}, { projection: { _id: 0 } })
          .sort({ id: 1 }).skip(Number(skip)).limit(Number(limit)).toArray(),
        collection.countDocuments()
      ]);
      page = { products, total, limit: Number(limit), skip: Number(skip) };
      await redis.set(key, JSON.stringify(page), { EX: 60 });
    }
    // Mesure propre à chaque requête, même en cas de HIT.
    res.json({ ...page, cache: cached === null ? 'MISS' : 'HIT',
      duration: Number((performance.now() - start).toFixed(3)) });
  });

  app.use((err, req, res, next) => {
    console.error(err.message);
    res.status(500).json({ error: 'Erreur interne du serveur.' });
  });
  return app;
}

async function start() {
  const mongo = new MongoClient(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017');
  const redis = createClient({ url: process.env.REDIS_URL || 'redis://127.0.0.1:6379' });
  redis.on('error', err => console.error('Redis', err.message));
  await Promise.all([mongo.connect(), redis.connect()]);
  const app = await createApp(mongo.db('tp_redis').collection('products'), redis);
  const port = Number(process.env.PORT || 3000);
  app.listen(port, '127.0.0.1', () => console.log('API sur http://127.0.0.1:' + port));
}

if (require.main === module) start().catch(err => {
  console.error(err.message);
  process.exit(1);
});
module.exports = { createApp, loadProducts };
