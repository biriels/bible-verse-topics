'use strict';
// Runs the ChatGPT app's tools against the files in app/, without the network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const APP = path.join(__dirname, '..', 'app');

// The server fetches three pinned files from raw.githubusercontent.com and checks their SHA-1.
// Serve the same files from disk, so the tests run offline and still exercise the checksums.
global.fetch = async (url) => {
  const file = path.join(APP, String(url).split('/').pop());
  if (!fs.existsSync(file)) return { ok: false, status: 404 };
  const buf = fs.readFileSync(file);
  return { ok: true, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
};

const { rpc } = require('../app/server/api/mcp');

const call = async (name, args) => {
  const r = await rpc({ id: 1, method: 'tools/call', params: { name, arguments: args } });
  assert.ok(r.result, `${name} returned a JSON-RPC error`);
  return r.result;
};

// The 16 verses the Berean Standard Bible leaves out, and the King James Version has.
const EMPTY_IN_BSB = [
  'Matthew 17:21', 'Matthew 18:11', 'Matthew 23:14', 'Mark 7:16',
  'Mark 9:44', 'Mark 9:46', 'Mark 11:26', 'Mark 15:28',
  'Luke 17:36', 'Luke 23:17', 'John 5:4', 'Acts 8:37',
  'Acts 15:34', 'Acts 24:7', 'Acts 28:29', 'Romans 16:24',
];

test('a verse the BSB leaves out is quoted from the KJV, not returned empty', async () => {
  for (const reference of EMPTY_IN_BSB) {
    const r = await call('get_verse', { reference });
    const text = r.content[0].text;
    assert.ok(!/:\s*$/.test(text), `${reference} still returns an empty quote`);
    assert.ok(r.structuredContent.verses[0].text.trim().length > 0, `${reference} returned no text`);
    assert.match(text, /King James Version/, `${reference} does not say where the text came from`);
    assert.equal(r.structuredContent.translation, 'KJV', `${reference} is not labelled KJV`);
  }
});

test('a verse the BSB has is unchanged and still says BSB', async () => {
  const r = await call('get_verse', { reference: 'John 3:16' });
  assert.equal(r.structuredContent.translation, 'BSB');
  assert.match(r.content[0].text, /^John 3:16 \(BSB\): For God so loved the world/);
  assert.ok(!/King James Version/.test(r.content[0].text));
});

test('a KJV request for the same verse is unaffected', async () => {
  const r = await call('get_verse', { reference: 'Matthew 17:21', translation: 'KJV' });
  assert.equal(r.structuredContent.translation, 'KJV');
  assert.match(r.content[0].text, /^Matthew 17:21 \(KJV\): /);
  assert.ok(r.structuredContent.verses[0].text.trim().length > 0);
});

test('a reference that does not exist is still rejected', async () => {
  const r = await call('get_verse', { reference: 'Hezekiah 3:16' });
  assert.equal(r.structuredContent.kind, 'invalid');
});

test('the first is_it_in_the_bible call answers the same as every call after it', async () => {
  // A fresh module has an empty search index, the state a server is in after a deploy.
  delete require.cache[require.resolve('../app/server/api/mcp')];
  const cold = require('../app/server/api/mcp');
  const ask = async (server) => (await server.rpc({ id: 1, method: 'tools/call', params: { name: 'is_it_in_the_bible', arguments: { saying: 'For God so loved the world' } } })).result;
  const first = await ask(cold);
  const second = await ask(cold);
  assert.equal(first.content[0].text, second.content[0].text, 'the first answer differs from the second');
  assert.match(first.content[0].text, /John 3:16/, 'the first answer is not John 3:16');
});

test('find_verses still answers after the index change', async () => {
  const r = await call('find_verses', { situation: 'anxiety' });
  assert.ok(r.structuredContent.verses.length > 0);
  assert.equal(r.structuredContent.translation, 'BSB');
});
