'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Script } = require('node:vm');
const { registerSidebar } = require('../desktop/sidebar');

const id = '12345678-0000-4000-8000-111111111111';
function fixture() {
  const pages = new Map(), routes = new Map(), calls = [];
  class Reply {
    constructor(body, options) { Object.assign(this, options, { body }); }
  }
  const history = {
    list() { calls.push('list'); return { sessions: [{ id }] }; },
    read(ids) { calls.push(ids); return { results: ids.map(id => ({ id, rows: [] })) }; },
  };
  const controller = {
    details(conversationId) { calls.push(['snapshot', conversationId]); return { conversationId, groups: [] }; },
  };
  registerSidebar({
    page: (url, action) => pages.set(url, action),
    api(url, action, method) { assert.equal(method, 'POST'); routes.set(url, action); },
  }, Reply, { history, controller });
  return { pages, calls, history, snapshot: routes.get('/api/snapshot'), report: routes.get('/api/history') };
}

test('the sidebar serves a self-contained interface and defers history until requested', async () => {
  const { pages, calls, snapshot, report } = fixture();
  const html = pages.get('/')().body;
  assert.match(html, /\/preload\.js/);
  assert.match(html, /\/details\.js/);
  assert.doesNotMatch(html, /(href|src)="https?:/);
  assert.match(pages.get('/style.css')().body, /calendar/);
  const script = pages.get('/details.js')();
  assert.equal(script.headers['Cache-Control'], 'no-store');
  assert.doesNotThrow(() => new Script(script.body));
  assert.deepEqual(calls, []);
  const response = await snapshot({ conversationId: id });
  assert.equal(response.status, 200);
  assert.equal(response.headers['Cache-Control'], 'no-store');
  assert.equal(JSON.parse(response.body).conversationId, id);
  assert.deepEqual(calls, [['snapshot', id]]);
  assert.equal(JSON.parse((await report()).body).sessions.length, 1);
  assert.equal(JSON.parse((await report({ ids: [id, id] })).body).results.length, 1);
  assert.deepEqual(calls.slice(1), ['list', [id]]);
});

test('invalid identifiers and oversized requests never reach the stores', async () => {
  const { calls, snapshot, report } = fixture();
  for (const conversationId of ['', '../data', [id], 1, {}]) {
    assert.equal((await snapshot({ conversationId })).status, 400);
  }
  for (const ids of [null, [], id, [id, 'unknown'], [1], Array(7).fill(id)]) {
    assert.equal((await report({ ids })).status, 400);
  }
  assert.deepEqual(calls, []);
  assert.equal((await report({ ids: Array(6).fill(id) })).status, 200);
  assert.deepEqual(calls, [[id]]);
});

test('a failed read returns a generic message and allows retry', async () => {
  const { history, report } = fixture();
  const original = history.list;
  history.list = async () => { throw Error('file path details'); };
  const failed = await report({});
  assert.equal(failed.status, 503);
  assert.equal(JSON.parse(failed.body).error, 'Usage unavailable');
  history.list = original;
  assert.equal((await report({})).status, 200);
});
