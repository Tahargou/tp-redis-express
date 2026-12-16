const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { MongoClient } = require('mongodb');
const { createClient } = require('redis');
const { createApp, loadProducts } = require('./server');

test('Import, pagination et cache avec MongoDB et Redis', async t => {
  const mongo = new MongoClient(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017',
    { serverSelectionTimeoutMS: 5000 });
  const redis = createClient({
    url: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
    socket: { reconnectStrategy: false }
  });
  const db = mongo.db('test_' + crypto.randomUUID());
  const collection = db.collection('products');
  await Promise.all([mongo.connect(), redis.connect()]);
  t.after(async () => {
    await db.dropDatabase();
    await mongo.close();
    await redis.del('tp:' + collection.namespace + ':version');
    redis.destroy();
  });
  const catalog = process.env.LIVE === '1' ? await loadProducts() :
    [{ id: 3 }, { id: 1 }, { id: 2 }];
  const app = await createApp(collection, redis, async () => catalog);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  async function call(path, method = 'GET', status = 200) {
    const r = await fetch('http://127.0.0.1:' + server.address().port + path, { method });
    assert.equal(r.status, status);
    return r.json();
  }
  const page = '/products?limit=2&skip=0';
  assert.equal((await call(page)).total, 0);
  const first = await call('/seed/products', 'POST');
  assert.equal(first.inserted, catalog.length);
  await collection.updateOne({ id: 1 }, { $set: { title: 'Titre local' } });
  assert.equal((await call('/seed/products')).inserted, 0);
  const miss = await call(page);
  const hit = await call(page);
  assert.equal(miss.cache, 'MISS');
  assert.equal(hit.cache, 'HIT');
  assert.equal(miss.total, catalog.length);
  assert.equal(hit.products[0].title, 'Titre local');
  assert.deepEqual(miss.products.map(p => p.id), [1, 2]);
  assert.deepEqual(miss.products, hit.products);
  for (const r of [miss, hit]) assert.ok(Number.isFinite(r.duration) && r.duration >= 0);
  const next = await call('/products?limit=2&skip=2');
  assert.equal(next.cache, 'MISS');
  assert.equal(next.products[0].id, 3);
  assert.equal((await call('/products?limit=1&skip=0')).products.length, 1);
  await call('/products?skip=-1', 'GET', 400);
  await call('/products?limit=abc', 'GET', 400);
  t.diagnostic(JSON.stringify({ first, miss: miss.duration, hit: hit.duration }));
});
